import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { post } from '../../client/api.ts';
import { ComplaintMessage } from '../../domain/complaint.ts';
import { exactTime, fullDate } from '../../domain/dates.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { t } from '../../i18n/index.ts';
import type { Complaint } from '../../db/queries/complaints.ts';
import { showProblems, TextArea } from '../ui/fields.tsx';
import { Messages } from './Messages.tsx';
import './complaints.css';

/** A complaint as its customer sees it: where it stands, what was said, and room to say more. */
export default function ComplaintScreen({ first }: { first: Complaint }) {
  const [one, setOne] = useState(first);
  const [text, setText] = useState('');
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);

  async function send() {
    if (isBusy) return;
    const input = ComplaintMessage.safeParse({ text, seen: one.messages.length });
    if (!input.success) {
      return showProblems(form.current, () => setProblem(fieldProblems(input.error)['text'] ?? ''));
    }
    setProblem('');
    setBusy(true);
    const answer = await post<{ one: Complaint }>(`/api/complaints/${one.number}/messages`, input.data);
    setBusy(false);
    if (!answer.ok) return showProblems(form.current, () => setProblem(answer.message));
    flushSync(() => {
      setOne(answer.data.one);
      setText('');
    });
    title.current?.focus();
  }

  const isSolved = one.status === 'solved';
  const state = isSolved ? 'solved' : one.messages.at(-1)?.isStaff ? 'answered' : 'waiting';
  return (
    <div className="complaint">
      <div className="lines" role="status">
        <h2 ref={title} tabIndex={-1}>
          {t(`complaint.status.${state}`)}
        </h2>
        {!one.acknowledgedAt && (
          <p>{t('complaint.waitingText', { date: exactTime(one.acknowledgeBy), email: one.email })}</p>
        )}
        <p>
          {isSolved
            ? t('complaint.solvedText')
            : t('complaint.workingText', { date: fullDate(one.resolveBy) })}
        </p>
      </div>
      <div className="lines">
        <p className="soft">{t(`complaint.topic.${one.topic}`)}</p>
        {one.orderNumber && (
          <a href={`/orders/${one.orderNumber}`}>{t('complaint.about', { number: one.orderNumber })}</a>
        )}
      </div>
      <Messages messages={one.messages} customer={t('complaint.you')} />
      <form
        ref={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <TextArea
          label={t('complaint.again')}
          maxLength={2000}
          value={text}
          error={problem || undefined}
          onChange={(event) => setText(event.target.value)}
        />
        <div className="row">
          <button type="submit" className="button quiet" aria-busy={isBusy}>
            {t(isBusy ? 'complaint.sending' : 'complaint.sendAgain')}
          </button>
        </div>
      </form>
    </div>
  );
}
