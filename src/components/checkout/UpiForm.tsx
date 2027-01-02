import { useRef, useState } from 'react';
import { put, type Answer } from '../../client/api.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { formatRupees } from '../../domain/money.ts';
import { UpiInput } from '../../domain/returns.ts';
import { t } from '../../i18n/index.ts';
import type { OrderRefund } from '../../db/queries/refunds.ts';
import type { OrderView } from '../../services/order-page.ts';
import { showProblems, TextField } from '../ui/fields.tsx';

type Props = {
  path: string;
  refund: OrderRefund;
  /** Shows the order as it is afterwards. */
  update: (order: OrderView) => void;
};

/** Cash cannot go back the way it came, so the customer says where to. */
export function UpiForm({ path, refund, update }: Props) {
  const [upi, setUpi] = useState('');
  const [saved, setSaved] = useState('');
  const [isOpen, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const form = useRef<HTMLFormElement>(null);

  async function save() {
    if (busy) return;
    const input = UpiInput.safeParse({ upi });
    if (!input.success) {
      return showProblems(form.current, () => setProblem(fieldProblems(input.error)['upi'] ?? ''));
    }
    setProblem('');
    setBusy(true);
    const answer: Answer<{ order: OrderView }> = await put(path, input.data);
    setBusy(false);
    if (!answer.ok) {
      return showProblems(form.current, () => setProblem(answer.fields?.['upi'] ?? answer.message));
    }
    // The whole ID is shown once more, because a slip sends the money to somebody else.
    setSaved(input.data.upi);
    setUpi('');
    setOpen(false);
    update(answer.data.order);
  }

  const amount = formatRupees(refund.amountPaise);
  const isGiven = refund.upi === 'given';
  return (
    <div className="upi">
      <p role="status">
        {isGiven && (saved ? t('upi.saved', { upi: saved }) : t('upi.given'))}
        {refund.upi === 'refused' && t('upi.refused')}
      </p>
      {isGiven && !isOpen ? (
        <button type="button" className="text-button" onClick={() => setOpen(true)}>
          {t('upi.change')}
        </button>
      ) : (
        <form
          ref={form}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <h3>{t('upi.title', { amount })}</h3>
          <p className="soft">{t('upi.text')}</p>
          <TextField
            label={t('upi.label')}
            hint={t('upi.hint')}
            error={problem || undefined}
            value={upi}
            placeholder="name@bank"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            inputMode="email"
            onChange={(event) => setUpi(event.target.value)}
          />
          <button type="submit" className="button" aria-busy={busy}>
            {t(busy ? 'upi.saving' : 'upi.save')}
          </button>
        </form>
      )}
    </div>
  );
}
