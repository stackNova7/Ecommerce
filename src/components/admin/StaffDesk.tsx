import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { put, remove, type Answer } from '../../client/api.ts';
import { signInAgain } from '../../client/person.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { shortDate } from '../../domain/price-history.ts';
import { StaffInput, staffRoleNames } from '../../domain/staff.ts';
import { t } from '../../i18n/index.ts';
import type { StaffMember } from '../../db/queries/staff.ts';
import { SelectField, showProblems, TextField } from '../ui/fields.tsx';
import './orders.css';
import './staff.css';

type Props = { first: StaffMember[]; me: string };
const roles = staffRoleNames.map((role): [string, string] => [role, t(`staff.role.${role}`)]);

/** Who works here, what they may do, and adding or removing someone. */
export default function StaffDesk({ first, me }: Props) {
  const [staff, setStaff] = useState(first);
  const [draft, setDraft] = useState({ email: '', role: '' });
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState('');
  const [sure, setSure] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const news = useRef<HTMLParagraphElement>(null);

  async function run(what: string, done: string, send: () => Promise<Answer<{ staff: StaffMember[] }>>) {
    if (busy) return;
    setMessage(null);
    setProblems({});
    setBusy(what);
    const answer = await send();
    setBusy('');
    if (!answer.ok) {
      if (answer.status === 401) return signInAgain(true);
      if (answer.fields) return showProblems(form.current, () => setProblems(answer.fields!));
      return setMessage({ text: answer.message, bad: true });
    }
    flushSync(() => {
      setStaff(answer.data.staff);
      setSure('');
      if (what === 'add') setDraft({ email: '', role: '' });
      setMessage({ text: done, bad: false });
    });
    news.current?.focus();
  }
  const give = (what: string, input: StaffInput) =>
    run(what, t('staff.saved', { email: input.email, role: t(`staff.role.${input.role}`) }), () =>
      put('/api/admin/staff', input),
    );
  function add() {
    const input = StaffInput.safeParse(draft);
    if (!input.success) {
      return showProblems(form.current, () => setProblems(fieldProblems(input.error)));
    }
    void give('add', input.data);
  }

  return (
    <div className="staff">
      <p
        ref={news}
        tabIndex={-1}
        className={message?.bad ? 'problem' : undefined}
        role={message?.bad ? 'alert' : 'status'}
      >
        {message?.text}
      </p>
      <section className="queue" aria-labelledby="staff-title">
        <h2 id="staff-title">{t('staff.list')}</h2>
        <ul>
          {staff.map(({ id, email, role, since, lastSeen }) => (
            <li key={id} aria-busy={busy === id}>
              <div>
                <p className="who">{email}</p>
                <p className="soft small">
                  {t('staff.since', { date: shortDate(since) })}.{' '}
                  {lastSeen ? t('staff.lastSeen', { date: shortDate(lastSeen) }) : t('staff.never')}.
                </p>
              </div>
              {id === me ? (
                <p>
                  {t(`staff.role.${role}`)} ({t('staff.you')})
                </p>
              ) : (
                <div className="field">
                  <select
                    aria-label={t('staff.changeRole', { email })}
                    value={role}
                    onChange={(event) =>
                      void give(id, { email, role: event.target.value as StaffMember['role'] })
                    }
                  >
                    {roles.map(([value, text]) => (
                      <option key={value} value={value}>
                        {text}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <p className="soft small">{t(`staff.may.${role}`)}</p>
              {id !== me &&
                (sure === id ? (
                  <div role="group" aria-label={t('staff.sure', { email })} className="sure">
                    <p>{t('staff.sure', { email })}</p>
                    <button
                      type="button"
                      className="button quiet"
                      autoFocus
                      aria-busy={busy === id}
                      onClick={() =>
                        void run(id, t('staff.removed', { email }), () => remove(`/api/admin/staff/${id}`))
                      }
                    >
                      {t('staff.yes')}
                    </button>
                    <button type="button" className="text-button" onClick={() => setSure('')}>
                      {t('staff.no')}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="text-button"
                    aria-label={t('staff.removeName', { email })}
                    onClick={() => setSure(id)}
                  >
                    {t('staff.remove')}
                  </button>
                ))}
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="add-title">
        <h2 id="add-title">{t('staff.add')}</h2>
        <form
          ref={form}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <TextField
            type="email"
            label={t('staff.email')}
            autoComplete="off"
            value={draft.email}
            error={problems['email']}
            onChange={(event) => setDraft({ ...draft, email: event.target.value })}
          />
          <SelectField
            label={t('staff.role')}
            hint={draft.role ? t(`staff.may.${draft.role as StaffMember['role']}`) : undefined}
            value={draft.role}
            error={problems['role']}
            options={[['', t('staff.chooseRole')], ...roles]}
            onChange={(event) => setDraft({ ...draft, role: event.target.value })}
          />
          <button type="submit" className="button" aria-busy={busy === 'add'}>
            {t('staff.save')}
          </button>
        </form>
      </section>
    </div>
  );
}
