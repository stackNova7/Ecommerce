import { useRef, useState } from 'react';
import { post, type Answer } from '../../client/api.ts';
import { signInAgain } from '../../client/person.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { formatRupees } from '../../domain/money.ts';
import { PaidInput } from '../../domain/returns.ts';
import { t } from '../../i18n/index.ts';
import type { RefundRow } from '../../db/queries/refunds.ts';
import { showProblems, TextField } from '../ui/fields.tsx';

type Lists = { waiting: RefundRow[]; sent: RefundRow[] };
type Opened = { upi: string; name: string; link: string };

/** The owner pays in their own UPI app, and then types the number of that payment. */
export function UpiPayment({ row, update }: { row: RefundRow; update: (lists: Lists) => void }) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [isCopied, setCopied] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const amount = formatRupees(row.amountPaise);

  async function run<T>(what: 'open' | 'upi-refused' | 'paid', input?: unknown): Promise<T | null> {
    if (busy) return null;
    setBusy(what);
    setProblem('');
    const answer: Answer<T> = await post(`/api/admin/refunds/${row.id}/${what}`, input);
    setBusy('');
    if (answer.ok) return answer.data;
    if (answer.status === 401) signInAgain(true);
    else showProblems(form.current, () => setProblem(answer.fields?.['reference'] ?? answer.message));
    return null;
  }
  async function paid() {
    const input = PaidInput.safeParse({ reference });
    if (!input.success) {
      return showProblems(form.current, () => setProblem(fieldProblems(input.error)['reference'] ?? ''));
    }
    const lists = await run<Lists>('paid', input.data);
    if (lists) update(lists);
  }

  if (!opened) {
    return (
      <>
        <button
          type="button"
          className="button"
          aria-busy={busy === 'open'}
          onClick={() => void run<Opened>('open').then(setOpened)}
        >
          {busy === 'open' ? t('refunds.upiOpening') : t('refunds.upiPay', { amount })}
        </button>
        {problem && (
          <p className="problem small" role="alert">
            {problem}
          </p>
        )}
      </>
    );
  }
  return (
    <form
      ref={form}
      noValidate
      className="upi"
      onSubmit={(event) => {
        event.preventDefault();
        void paid();
      }}
    >
      <div>
        <p>{t('refunds.upiTo', { amount })}</p>
        <p className="to">{opened.upi}</p>
        <p className="soft small">{t('refunds.upiName', { name: opened.name })}</p>
      </div>
      <div className="row">
        <a className="button quiet" href={opened.link}>
          {t('refunds.upiOpen')}
        </a>
        <button
          type="button"
          className="text-button"
          onClick={() => void navigator.clipboard.writeText(opened.upi).then(() => setCopied(true))}
        >
          {t(isCopied ? 'refunds.upiCopied' : 'refunds.upiCopy')}
        </button>
      </div>
      <TextField
        label={t('refunds.upiReference')}
        hint={t('refunds.upiReferenceHint')}
        error={problem || undefined}
        value={reference}
        inputMode="numeric"
        autoComplete="off"
        onChange={(event) => setReference(event.target.value)}
      />
      <div className="row">
        <button type="submit" className="button" aria-busy={busy === 'paid'}>
          {t('refunds.upiPaid')}
        </button>
        <button
          type="button"
          className="text-button"
          aria-busy={busy === 'upi-refused'}
          onClick={() => void run<Lists>('upi-refused').then((lists) => lists && update(lists))}
        >
          {t('refunds.upiWrong')}
        </button>
      </div>
    </form>
  );
}
