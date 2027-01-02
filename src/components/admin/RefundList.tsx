import { useState } from 'react';
import { post } from '../../client/api.ts';
import { signInAgain } from '../../client/person.ts';
import { formatRupees } from '../../domain/money.ts';
import { shortDate } from '../../domain/price-history.ts';
import { t } from '../../i18n/index.ts';
import type { RefundRow } from '../../db/queries/refunds.ts';
import { UpiPayment } from './UpiPayment.tsx';
import './orders.css';

type Lists = { waiting: RefundRow[]; sent: RefundRow[] };

/** What the store owes, most urgent first, and what it has sent. */
export default function RefundList({ first }: { first: Lists }) {
  const [lists, setLists] = useState(first);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');

  async function send(id: string) {
    if (busy) return;
    setBusy(id);
    setProblem('');
    const answer = await post<Lists>(`/api/admin/refunds/${id}/send`);
    setBusy('');
    if (answer.ok) setLists(answer.data);
    else if (answer.status === 401) signInAgain(true);
    else setProblem(answer.message);
  }

  return (
    <div className="queue refunds">
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <section aria-labelledby="waiting-title">
        <h2 id="waiting-title">{t('refunds.toSend')}</h2>
        {lists.waiting.length ? (
          <ul>
            {lists.waiting.map((row) => (
              <Row key={row.id} row={row}>
                {(row.method === 'online' || row.upi === 'given') && (
                  <p>
                    {t(Date.now() > row.dueAt ? 'refunds.late' : 'refunds.dueAt', {
                      date: shortDate(row.dueAt),
                    })}
                  </p>
                )}
                {row.problem && row.method === 'online' && (
                  <p className="soft small">{t('refunds.problem', { problem: row.problem })}</p>
                )}
                {row.isTrying && <p className="soft small">{t('refunds.trying')}</p>}
                {row.method === 'online' ? (
                  <button
                    type="button"
                    className="button"
                    aria-busy={busy === row.id}
                    onClick={() => void send(row.id)}
                  >
                    {busy === row.id
                      ? t('refunds.sending')
                      : t('refunds.send', { amount: formatRupees(row.amountPaise) })}
                  </button>
                ) : row.upi === 'given' ? (
                  <UpiPayment row={row} update={setLists} />
                ) : (
                  <p className="soft small">
                    {t(row.upi === 'refused' ? 'refunds.upiRefused' : 'refunds.upiNeeded')}
                  </p>
                )}
              </Row>
            ))}
          </ul>
        ) : (
          <p className="soft">{t('refunds.noneToSend')}</p>
        )}
      </section>
      <section aria-labelledby="sent-title">
        <h2 id="sent-title">{t('refunds.sent')}</h2>
        {lists.sent.length ? (
          <ul>
            {lists.sent.map((row) => (
              <Row key={row.id} row={row}>
                <p>{t('refunds.sentAt', { date: shortDate(row.sentAt!) })}</p>
                {row.arrivedAt && (
                  <p className="soft small">{t('refunds.arrived', { date: shortDate(row.arrivedAt) })}</p>
                )}
                {row.bankReference && (
                  <p className="soft small">{t('refunds.reference', { reference: row.bankReference })}</p>
                )}
              </Row>
            ))}
          </ul>
        ) : (
          <p className="soft">{t('refunds.noneSent')}</p>
        )}
      </section>
    </div>
  );
}

function Row({ row, children }: { row: RefundRow; children: React.ReactNode }) {
  const { returnId, number } = row;
  return (
    <li>
      <div>
        <a href={returnId ? `/admin/returns/${returnId}` : `/admin/orders/${number}`}>{number}</a>
        <p className="soft small">{t(`refunds.reason.${row.reason}`)}</p>
      </div>
      <p>{row.name}</p>
      <p className="numbers">{formatRupees(row.amountPaise)}</p>
      <div className="act">{children}</div>
    </li>
  );
}
