import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { post } from '../../client/api.ts';
import { signInAgain } from '../../client/person.ts';
import { shortDate } from '../../domain/price-history.ts';
import { t, type TextKey } from '../../i18n/index.ts';
import type { StuckJob } from '../../db/queries/reports.ts';
import './orders.css';

/** What the store has given up on, with a button to try it once more. */
export default function StuckJobs({ first }: { first: StuckJob[] }) {
  const [jobs, setJobs] = useState(first);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const news = useRef<HTMLParagraphElement>(null);

  async function again({ id }: StuckJob) {
    if (busy) return;
    setBusy(id);
    setMessage('');
    const answer = await post<{ worked: boolean }>(`/api/admin/jobs/${id}/again`);
    setBusy('');
    if (!answer.ok) {
      if (answer.status === 401) return signInAgain();
      return setMessage(answer.message);
    }
    flushSync(() => {
      setJobs(jobs.filter((job) => job.id !== id));
      setMessage(t(answer.data.worked ? 'reports.done' : 'reports.stillStuck'));
    });
    news.current?.focus();
  }

  return (
    <div className="queue">
      <p role="status" ref={news} tabIndex={-1}>
        {message}
      </p>
      <ul>
        {jobs.map((job) => (
          <li key={job.id}>
            <div>
              <p>{t(`reports.job.${job.type}` as TextKey)}</p>
              <p className="soft small">{t('reports.stuckSince', { date: shortDate(job.since) })}</p>
            </div>
            <p>{job.about}</p>
            <p className="soft small">{job.lastError}</p>
            <button
              type="button"
              className="button quiet"
              aria-busy={busy === job.id}
              onClick={() => void again(job)}
            >
              {t(busy === job.id ? 'reports.trying' : 'reports.again')}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
