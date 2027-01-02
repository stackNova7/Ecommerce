import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { post } from '../../client/api.ts';
import { signInAgain } from '../../client/person.ts';
import { ComplaintAnswer } from '../../domain/complaint.ts';
import { exactTime, fullDate } from '../../domain/dates.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { t } from '../../i18n/index.ts';
import type { Complaint } from '../../db/queries/complaints.ts';
import { Messages } from '../complaints/Messages.tsx';
import '../complaints/complaints.css';
import { showProblems, TextArea } from '../ui/fields.tsx';

type Press = 'answer' | 'last' | 'working';

/** One complaint for staff: by when it needs what, what was said, and the answer. */
export default function ComplaintDesk({ first }: { first: Complaint }) {
  const [one, setOne] = useState(first);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<Press | null>(null);
  const [problem, setProblem] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);

  async function send(what: Press) {
    if (busy) return;
    const seen = one.messages.length;
    const input = ComplaintAnswer.safeParse({ text, seen, isLast: what === 'last' });
    if (what !== 'working' && !input.success) {
      return showProblems(form.current, () => setProblem(fieldProblems(input.error)['text'] ?? ''));
    }
    setProblem('');
    setBusy(what);
    const page = `/api/admin/complaints/${one.number}`;
    const answer = await (what === 'working'
      ? post<{ one: Complaint }>(`${page}/working`, { seen })
      : post<{ one: Complaint }>(`${page}/answer`, input.data));
    setBusy(null);
    if (!answer.ok) {
      if (answer.status === 401) return signInAgain();
      return showProblems(form.current, () => setProblem(answer.message));
    }
    flushSync(() => {
      setOne(answer.data.one);
      if (what !== 'working') setText('');
    });
    title.current?.focus();
  }

  const isSolved = one.status === 'solved';
  const state = isSolved ? 'solved' : one.messages.at(-1)?.isStaff ? 'answered' : 'to_answer';
  const now = Date.now();
  return (
    <div className="complaint">
      <div className="lines" role="status">
        <h2 ref={title} tabIndex={-1}>
          {t(`complaints.status.${state}`)}
        </h2>
        {one.acknowledgedAt ? (
          <p className="soft">{t('complaints.firstAnswer', { date: exactTime(one.acknowledgedAt) })}</p>
        ) : (
          <p>
            {t(now > one.acknowledgeBy ? 'complaints.answerLate' : 'complaints.answerBy', {
              date: exactTime(one.acknowledgeBy),
            })}
          </p>
        )}
        <p>
          {isSolved
            ? t('complaints.solvedAt', { date: exactTime(one.solvedAt!) })
            : t(now > one.resolveBy ? 'complaints.solveLate' : 'complaints.solveBy', {
                date: fullDate(one.resolveBy),
              })}
        </p>
      </div>
      <div className="lines">
        <p>{t(`complaint.topic.${one.topic}`)}</p>
        <p className="soft words">{one.email}</p>
        {one.orderNumber && (
          <a href={`/admin/orders/${one.orderNumber}`}>{t('complaint.about', { number: one.orderNumber })}</a>
        )}
      </div>
      <Messages messages={one.messages} customer={t('complaint.customer')} />
      <form
        ref={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void send('answer');
        }}
      >
        <TextArea
          label={t('complaints.answer')}
          hint={t('complaints.answerHint')}
          rows={6}
          maxLength={2000}
          value={text}
          error={problem || undefined}
          onChange={(event) => setText(event.target.value)}
        />
        <div className="row">
          <button type="submit" className="button" aria-busy={busy === 'answer'}>
            {t('complaints.send')}
          </button>
          <button
            type="button"
            className="button quiet"
            aria-busy={busy === 'last'}
            onClick={() => void send('last')}
          >
            {t('complaints.sendLast')}
          </button>
          {!one.acknowledgedAt && (
            <button
              type="button"
              className="text-button"
              aria-busy={busy === 'working'}
              onClick={() => void send('working')}
            >
              {t('complaints.working')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
