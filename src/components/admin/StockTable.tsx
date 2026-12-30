import { useCallback, useEffect, useState } from 'react';
import type { StockRow } from '../../db/queries/catalogue.ts';
import { formatRupees } from '../../domain/money.ts';
import { stockState } from '../../domain/stock.ts';
import { stockText } from '../../domain/stock-text.ts';
import { get } from '../../client/api.ts';
import { t } from '../../i18n/index.ts';
import './stock-table.css';

type State = { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'ready'; rows: StockRow[] };

const stateOf = (row: StockRow) => stockState(row.onHand - row.reserved, row.lowAt);

export default function StockTable() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    const answer = await get<{ items: StockRow[] }>('/api/admin/stock');
    if (answer.ok) setState({ kind: 'ready', rows: answer.data.items });
    else if (answer.status === 401) location.assign('/login?next=/admin');
    else setState({ kind: 'failed', message: answer.message });
  }, []);

  useEffect(() => void load(), [load]);

  if (state.kind === 'loading') return <p role="status">{t('admin.loading')}</p>;
  if (state.kind === 'failed') {
    return (
      <div role="alert">
        <p>
          {t('admin.failed')} {state.message}
        </p>
        <button type="button" className="button quiet" onClick={() => void load()}>
          {t('admin.retry')}
        </button>
      </div>
    );
  }

  const { rows } = state;
  const count = (kind: 'few' | 'sold_out') => rows.filter((row) => stateOf(row).kind === kind).length;
  const onSale = new Set(rows.filter((row) => row.status === 'live').map((row) => row.slug)).size;

  return (
    <>
      <dl className="stock-counts numbers">
        <div>
          <dt>{t('admin.live')}</dt>
          <dd>{onSale}</dd>
        </div>
        <div>
          <dt>{t('admin.low')}</dt>
          <dd>{count('few')}</dd>
        </div>
        <div>
          <dt>{t('admin.out')}</dt>
          <dd>{count('sold_out')}</dd>
        </div>
      </dl>
      <div className="stock-scroll" tabIndex={0} role="region" aria-label={t('admin.title')}>
        <table className="stock-table numbers">
          <thead>
            <tr>
              <th scope="col">{t('admin.product')}</th>
              <th scope="col">{t('admin.colour')}</th>
              <th scope="col">{t('admin.sku')}</th>
              <th scope="col" className="right">
                {t('admin.price')}
              </th>
              <th scope="col" className="right">
                {t('admin.onHand')}
              </th>
              <th scope="col" className="right">
                {t('admin.reserved')}
              </th>
              <th scope="col">{t('admin.state')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row">
                  <a href={`/p/${row.slug}?v=${row.sku}`}>{row.product}</a>
                </th>
                <td>{row.options['colour']}</td>
                <td>{row.sku}</td>
                <td className="right">{formatRupees(row.pricePaise)}</td>
                <td className="right">{row.onHand}</td>
                <td className="right">{row.reserved}</td>
                <td>{row.status === 'live' ? stockText(stateOf(row)) : t(`admin.status.${row.status}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
