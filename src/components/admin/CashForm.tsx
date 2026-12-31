import { useRef, useState } from 'react';
import { put } from '../../client/api.ts';
import type { CashRule } from '../../domain/cash.ts';
import { CashInput } from '../../domain/delivery-input.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { readRupees } from '../../domain/money.ts';
import { t } from '../../i18n/index.ts';
import { showProblems, TextField } from '../ui/fields.tsx';
import './editor.css';

/** What the owner decides about paying in cash. */
export function CashForm({ rule, done }: { rule: CashRule; done: () => Promise<void> }) {
  const [draft, setDraft] = useState({
    isOn: rule.isOn,
    fee: String(rule.feePaise / 100),
    most: String(rule.mostPaise / 100),
    hours: String(rule.confirmHours),
  });
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const edit = (part: Partial<typeof draft>) => setDraft((now) => ({ ...now, ...part }));

  async function save() {
    if (saving) return;
    const input = {
      isOn: draft.isOn,
      feePaise: readRupees(draft.fee) ?? NaN,
      mostPaise: readRupees(draft.most) ?? NaN,
      confirmHours: draft.hours.trim() ? Number(draft.hours) : NaN,
    };
    const refuse = (fields: Record<string, string>, text: string) =>
      showProblems(form.current, () => {
        setProblems(fields);
        setMessage({ text, bad: true });
      });
    const checked = CashInput.safeParse(input);
    if (!checked.success) return refuse(fieldProblems(checked.error), t('error.fields'));
    setSaving(true);
    const answer = await put('/api/admin/delivery/cash', input);
    setSaving(false);
    if (!answer.ok) return refuse(answer.fields ?? {}, answer.message);
    setProblems({});
    setMessage({ text: t('delivery.saved'), bad: false });
    await done();
    return undefined;
  }

  return (
    <form
      ref={form}
      className="editor"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="part">
        <h2>{t('cashRule.title')}</h2>
        <p className="soft">{t('cashRule.text')}</p>
        <label className="tick">
          <input
            type="checkbox"
            checked={draft.isOn}
            onChange={(event) => edit({ isOn: event.target.checked })}
          />
          {t('cashRule.on')}
        </label>
        <div className="cells">
          <TextField
            label={t('cashRule.fee')}
            inputMode="decimal"
            value={draft.fee}
            error={problems['feePaise']}
            onChange={(event) => edit({ fee: event.target.value })}
          />
          <TextField
            label={t('cashRule.most')}
            inputMode="decimal"
            value={draft.most}
            error={problems['mostPaise']}
            onChange={(event) => edit({ most: event.target.value })}
          />
          <TextField
            label={t('cashRule.hours')}
            hint={t('cashRule.hoursHint')}
            inputMode="numeric"
            value={draft.hours}
            error={problems['confirmHours']}
            onChange={(event) => edit({ hours: event.target.value })}
          />
        </div>
        <div className="row-buttons">
          <button type="submit" className="button quiet" aria-busy={saving}>
            {t(saving ? 'editor.saving' : 'cashRule.save')}
          </button>
          <p
            className={message?.bad ? 'message problem' : 'message'}
            role={message?.bad ? 'alert' : 'status'}
          >
            {message?.text}
          </p>
        </div>
      </div>
    </form>
  );
}
