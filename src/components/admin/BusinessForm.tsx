import { useEffect, useRef, useState } from 'react';
import { get, put } from '../../client/api.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { SellerInput } from '../../domain/invoice.ts';
import { t } from '../../i18n/index.ts';
import { showProblems, TextArea, TextField } from '../ui/fields.tsx';
import './editor.css';

/** What invoices say about the store. */
export default function BusinessForm() {
  const [draft, setDraft] = useState<SellerInput | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    void get<{ business: SellerInput }>('/api/admin/business').then((answer) => {
      if (answer.ok) setDraft(answer.data.business);
      else setMessage({ text: answer.message, bad: true });
    });
  }, []);

  const news = (
    <p className={message?.bad ? 'message problem' : 'message'} role={message?.bad ? 'alert' : 'status'}>
      {message?.text}
    </p>
  );
  if (!draft) return message ? news : <p role="status">{t('business.loading')}</p>;

  async function save() {
    if (saving) return;
    const refuse = (fields: Record<string, string>, text: string) =>
      showProblems(form.current, () => {
        setProblems(fields);
        setMessage({ text, bad: true });
      });
    const checked = SellerInput.safeParse(draft);
    if (!checked.success) return refuse(fieldProblems(checked.error), t('error.fields'));
    setSaving(true);
    const answer = await put('/api/admin/business', checked.data);
    setSaving(false);
    if (!answer.ok) return refuse(answer.fields ?? {}, answer.message);
    setProblems({});
    setMessage({ text: t('business.saved'), bad: false });
    return undefined;
  }

  const field = (name: keyof SellerInput) => ({
    label: t(`business.${name}`),
    hint: t(`business.${name}Hint`),
    value: draft[name],
    error: problems[name],
    onChange: (event: { target: { value: string } }) => setDraft({ ...draft, [name]: event.target.value }),
  });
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
        <p className="soft">{t('business.lead')}</p>
        <TextField {...field('legalName')} autoComplete="organization" />
        <TextArea {...field('address')} autoComplete="street-address" />
        <div className="row-buttons">
          <button type="submit" className="button" aria-busy={saving}>
            {t(saving ? 'editor.saving' : 'business.save')}
          </button>
          {news}
        </div>
      </div>
    </form>
  );
}
