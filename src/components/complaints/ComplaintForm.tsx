import { useRef, useState } from 'react';
import { post } from '../../client/api.ts';
import { ComplaintInput, complaintTopics } from '../../domain/complaint.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { t } from '../../i18n/index.ts';
import { SelectField, showProblems, TextArea } from '../ui/fields.tsx';
import './complaints.css';

type Props = {
  /** The orders of whoever is signed in, as a list to choose from. */
  orders: [number: string, text: string][];
  order: string;
};

export default function ComplaintForm({ orders, order }: Props) {
  const [draft, setDraft] = useState({ topic: '', order, text: '' });
  const [isBusy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const form = useRef<HTMLFormElement>(null);

  async function send() {
    if (isBusy) return;
    const input = ComplaintInput.safeParse(draft);
    setMessage('');
    if (!input.success) {
      return showProblems(form.current, () => setProblems(fieldProblems(input.error)));
    }
    setProblems({});
    setBusy(true);
    const answer = await post<{ number: string }>('/api/complaints', input.data);
    if (answer.ok) return location.assign(`/complaints/${answer.data.number}`);
    setBusy(false);
    setMessage(answer.message);
  }
  const field = (name: keyof typeof draft) => ({
    value: draft[name],
    error: problems[name],
    onChange: (event: { target: { value: string } }) => setDraft({ ...draft, [name]: event.target.value }),
  });

  return (
    <div className="complaint">
      <form
        ref={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <SelectField
          label={t('complaint.topic')}
          options={[
            ['', t('complaint.chooseTopic')],
            ...complaintTopics.map((topic): [string, string] => [topic, t(`complaint.topic.${topic}`)]),
          ]}
          {...field('topic')}
        />
        {orders.length > 0 && (
          <SelectField
            label={t('complaint.order')}
            options={[['', t('complaint.noOrder')], ...orders]}
            {...field('order')}
          />
        )}
        <TextArea
          label={t('complaint.text')}
          hint={t('complaint.textHint')}
          rows={7}
          maxLength={2000}
          {...field('text')}
        />
        {message && (
          <p className="problem" role="alert">
            {message}
          </p>
        )}
        <div className="row">
          <button type="submit" className="button" aria-busy={isBusy}>
            {t(isBusy ? 'complaint.sending' : 'complaint.send')}
          </button>
        </div>
      </form>
    </div>
  );
}
