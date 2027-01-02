import { useEffect, useRef, useState } from 'react';
import { get } from '../../client/api.ts';
import type { StaffOrderRow } from '../../db/queries/packing.ts';
import { formatRupees } from '../../domain/money.ts';
import type { OrderGroup } from '../../domain/packing.ts';
import { shortDate } from '../../domain/price-history.ts';
import { t } from '../../i18n/index.ts';
import { TextField } from '../ui/fields.tsx';
import './orders.css';

type Group = OrderGroup | 'all';
type Answer = {
  rows: StaffOrderRow[];
  isMore: boolean;
  counts: { group: OrderGroup; count: number }[];
};

/** The address keeps what is shown, so going back from an order finds the same list. */
const read = () => {
  const values = new URLSearchParams(location.search);
  return { group: (values.get('group') ?? 'to_pack') as Group, words: values.get('q') ?? '' };
};
const write = ({ group, words }: { group: Group; words: string }) => {
  const values = new URLSearchParams({ ...(group !== 'to_pack' && { group }), ...(words && { q: words }) });
  return values.size ? `?${values}` : location.pathname;
};

export default function OrderQueue({ byPerson }: { byPerson: boolean }) {
  const [wanted, setWanted] = useState(read);
  const [words, setWords] = useState(wanted.words);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(true);
  /** Only the newest question may answer, because an older one can arrive later. */
  const asked = useRef(0);

  async function load(skip = 0) {
    const mine = ++asked.current;
    setBusy(true);
    setProblem('');
    const values = new URLSearchParams({ group: wanted.group, words: wanted.words, skip: String(skip) });
    const got = await get<Answer>(`/api/admin/orders?${values}`);
    if (mine !== asked.current) return;
    setBusy(false);
    if (got.ok) {
      setAnswer((before) =>
        skip && before ? { ...got.data, rows: [...before.rows, ...got.data.rows] } : got.data,
      );
    } else if (got.status === 401) location.assign('/login?next=/admin/orders');
    else setProblem(got.message);
  }

  useEffect(() => void load(), [wanted]);
  useEffect(() => {
    const back = () => {
      const now = read();
      setWanted(now);
      setWords(now.words);
    };
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, []);

  function show(next: typeof wanted) {
    history.pushState(null, '', write(next));
    setWanted(next);
    setWords(next.words);
  }

  const rows = answer?.rows ?? [];
  return (
    <div className="queue">
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          const clean = words.trim();
          // Someone who looks for one order does not know in which list it is.
          show({ group: clean ? 'all' : 'to_pack', words: clean });
        }}
      >
        <TextField
          type="search"
          label={t(byPerson ? 'orders.find' : 'orders.findNumber')}
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
        <button type="submit" className="button quiet">
          {t('orders.search')}
        </button>
      </form>
      <nav aria-label={t('orders.lists')}>
        {answer?.counts.map(({ group, count }) => (
          <a
            key={group}
            href={write({ group, words: '' })}
            aria-current={wanted.group === group ? 'page' : undefined}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey) return;
              event.preventDefault();
              show({ group, words: '' });
            }}
          >
            {t(`orders.group.${group}`)} <span className="numbers">{count}</span>
          </a>
        ))}
      </nav>
      {problem && (
        <div role="alert">
          <p className="problem">{problem}</p>
          <button type="button" className="button quiet" onClick={() => void load()}>
            {t('admin.retry')}
          </button>
        </div>
      )}
      <p role="status" className={rows.length || problem ? 'only-readers' : 'soft'}>
        {busy
          ? t('orders.loading')
          : !rows.length && !problem
            ? t(wanted.words ? 'orders.notFound' : 'orders.none')
            : ''}
      </p>
      <ul aria-busy={busy}>
        {rows.map((row) => (
          <Row key={row.number} row={row} />
        ))}
      </ul>
      {answer?.isMore && (
        <button
          type="button"
          className="button quiet"
          aria-busy={busy}
          onClick={() => !busy && void load(rows.length)}
        >
          {t('orders.more')}
        </button>
      )}
    </div>
  );
}

function Row({ row }: { row: StaffOrderRow }) {
  const isOpen = row.status === 'confirmed' || row.status === 'packed' || row.status === 'shipped';
  const isLate = isOpen && row.dueAt !== null && Date.now() > row.dueAt;
  return (
    <li>
      <div>
        <a href={`/admin/orders/${row.number}`}>{row.number}</a>
        <p className="soft small">
          {row.count > 1
            ? t('orders.itemsMore', { name: row.firstItem, count: row.count })
            : t('orders.itemsOne', { name: row.firstItem })}
        </p>
      </div>
      <div>
        <p>{row.name}</p>
        <p className="soft small">
          {row.city} {row.pincode}
        </p>
      </div>
      <div>
        <p>
          {row.method === 'cash'
            ? t('orders.cash', { amount: formatRupees(row.totalPaise) })
            : formatRupees(row.totalPaise)}
        </p>
        <p className="soft small">{t('orders.placed', { date: shortDate(row.placedAt) })}</p>
      </div>
      <div>
        <p>{t(`orders.status.${row.status}`)}</p>
        {isOpen && row.dueAt !== null && (
          <p className={isLate ? 'problem small' : 'soft small'}>
            {t(isLate ? 'orders.late' : 'orders.due', { date: shortDate(row.dueAt) })}
          </p>
        )}
      </div>
    </li>
  );
}
