import { useRef, useState } from 'react';
import { post, type Answer } from '../../client/api.ts';
import { signInAgain } from '../../client/person.ts';
import { exactTime } from '../../domain/dates.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { formatRupees } from '../../domain/money.ts';
import { nameWithOptions } from '../../domain/options.ts';
import { shortDate } from '../../domain/price-history.ts';
import {
  AnswerInput,
  ApproveInput,
  CheckInput,
  conditions,
  PickupInput,
  type Condition,
} from '../../domain/returns.ts';
import { t } from '../../i18n/index.ts';
import type { StaffReturn } from '../../services/returns-desk.ts';
import { AddressText } from '../account/AddressFields.tsx';
import { SelectField, showProblems, TextArea, TextField } from '../ui/fields.tsx';
import './orders.css';

type Changed = Answer<{ one: StaffReturn }>;
type Checker = typeof AnswerInput | typeof ApproveInput | typeof PickupInput | typeof CheckInput;

/** One return: what the customer says, and the next thing to do about it. */
export default function ReturnDesk({ first, isOwner }: { first: StaffReturn; isOwner: boolean }) {
  const [one, setOne] = useState(first);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState({ answer: '', courier: '', trackingNumber: '' });
  const [found, setFound] = useState<Record<string, Condition | ''>>({});
  const title = useRef<HTMLHeadingElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const { status, refund } = one;

  async function run(what: string, checker?: Checker, sent: unknown = {}) {
    if (busy) return;
    const input = checker?.safeParse(sent);
    setProblem('');
    if (input && !input.success) {
      return showProblems(actions.current, () => setProblems(fieldProblems(input.error)));
    }
    setProblems({});
    setBusy(what);
    const answer: Changed = await post(`/api/admin/returns/${one.id}/${what}`, input?.data);
    setBusy('');
    if (answer.ok) {
      setOne(answer.data.one);
      setDraft({ answer: '', courier: '', trackingNumber: '' });
      title.current?.focus();
    } else if (answer.status === 401) signInAgain();
    else if (answer.fields) showProblems(actions.current, () => setProblems(answer.fields!));
    else setProblem(answer.message);
  }

  const field = (name: keyof typeof draft) => ({
    value: draft[name],
    error: problems[name],
    onChange: (event: { target: { value: string } }) => setDraft({ ...draft, [name]: event.target.value }),
  });
  const button = (what: string, label: string, press: () => unknown, isQuiet = false) => (
    <button
      type="button"
      className={isQuiet ? 'button quiet' : 'button'}
      aria-busy={busy === what}
      onClick={() => void press()}
    >
      {label}
    </button>
  );
  const arrived = button('arrived', t('returns.arrived'), () => run('arrived'));

  return (
    <div className="desk">
      <div className="news" role="status">
        <h2 ref={title} tabIndex={-1}>
          {t(`returns.status.${status}`)}
        </h2>
        {refund && !refund.sentAt && (
          <p>
            {t('returns.due', { amount: formatRupees(refund.amountPaise), date: shortDate(refund.dueAt) })}
          </p>
        )}
      </div>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="columns">
        <div className="steps">
          <section aria-labelledby="items-title">
            <h3 id="items-title">{t('returns.items')}</h3>
            <ul className="items plain">
              {one.items.map((item) => (
                <li key={item.sku}>
                  <div>
                    <p>{nameWithOptions(item)}</p>
                    <p className="soft small">{item.sku}</p>
                    {item.condition && (
                      <p className="soft small">{t(`returns.condition.${item.condition}`)}</p>
                    )}
                  </div>
                  <strong className="numbers">{t('orders.pieces', { count: item.quantity })}</strong>
                </li>
              ))}
            </ul>
          </section>
          <section aria-labelledby="why-title">
            <h3 id="why-title">{t('returns.reason')}</h3>
            <p>{t(`return.reason.${one.reason}`)}</p>
            {one.note && <p className="quote">{one.note}</p>}
          </section>
          {one.photos.length > 0 && (
            <section aria-labelledby="photos-title">
              <h3 id="photos-title">{t('returns.photos')}</h3>
              <div className="photos">
                {one.photos.map((url, index) => (
                  <a key={url} href={url} target="_blank" rel="noopener">
                    <img src={url} alt={t('returns.photo', { number: index + 1 })} />
                  </a>
                ))}
              </div>
            </section>
          )}

          <div ref={actions} className="steps">
            {status === 'requested' && (
              <section className="shipment">
                <TextArea
                  label={t('returns.answer')}
                  hint={t('returns.answerHint')}
                  maxLength={500}
                  {...field('answer')}
                />
                <div className="row">
                  {button('approve', t('returns.approve'), () => run('approve', ApproveInput, draft))}
                  {button('reject', t('returns.reject'), () => run('reject', AnswerInput, draft), true)}
                </div>
              </section>
            )}
            {status === 'picked_up' && <div className="row">{arrived}</div>}
            {status === 'approved' && (
              <>
                <div className="row">{arrived}</div>
                <details>
                  <summary>{t('returns.pickup')}</summary>
                  <div className="shipment">
                    <TextField label={t('orders.courier')} {...field('courier')} autoComplete="off" />
                    <TextField
                      label={t('orders.trackingNumber')}
                      {...field('trackingNumber')}
                      autoComplete="off"
                    />
                    <div className="row">
                      {button(
                        'pickup',
                        t('returns.markPickedUp'),
                        () => run('pickup', PickupInput, draft),
                        true,
                      )}
                    </div>
                  </div>
                </details>
                <details>
                  <summary>{t('returns.never')}</summary>
                  <div className="shipment">
                    <TextArea label={t('returns.answer')} maxLength={500} {...field('answer')} />
                    <div className="row">
                      {button('reject', t('returns.close'), () => run('reject', AnswerInput, draft), true)}
                    </div>
                  </div>
                </details>
              </>
            )}
            {status === 'checking' && (
              <section className="shipment" aria-labelledby="check-title">
                <h3 id="check-title">{t('returns.check')}</h3>
                {one.items.map((item, index) => (
                  <SelectField
                    key={item.sku}
                    label={t('returns.condition', { name: nameWithOptions(item) })}
                    value={found[item.sku] ?? ''}
                    error={problems[`items.${index}.condition`]}
                    options={[
                      ['', t('returns.chooseCondition')],
                      ...conditions.map((name): [string, string] => [name, t(`returns.condition.${name}`)]),
                    ]}
                    onChange={(event) =>
                      setFound({ ...found, [item.sku]: event.target.value as Condition | '' })
                    }
                  />
                ))}
                <TextArea
                  label={t('returns.answer')}
                  hint={t('returns.checkHint')}
                  maxLength={500}
                  {...field('answer')}
                />
                <div className="row">
                  {button('check', t('returns.finish'), () =>
                    run('check', CheckInput, {
                      answer: draft.answer,
                      items: one.items.map(({ sku }) => ({ sku, condition: found[sku] ?? '' })),
                    }),
                  )}
                </div>
              </section>
            )}
          </div>

          {refund && (
            <section aria-labelledby="money-title">
              <h3 id="money-title">{t('returns.money')}</h3>
              <dl className="facts">
                {one.items
                  .filter((item) => item.refundPaise > 0)
                  .map((item) => (
                    <div key={item.sku}>
                      <dt className="soft small">{nameWithOptions(item)}</dt>
                      <dd>{formatRupees(item.refundPaise)}</dd>
                    </div>
                  ))}
                {one.extrasPaise > 0 && (
                  <div>
                    <dt className="soft small">{t('returns.extras')}</dt>
                    <dd>{formatRupees(one.extrasPaise)}</dd>
                  </div>
                )}
                <div>
                  <dt className="soft small">{t('order.total')}</dt>
                  <dd>{formatRupees(refund.amountPaise)}</dd>
                </div>
              </dl>
              {isOwner && !refund.sentAt && <a href="/admin/refunds">{t('returns.toRefunds')}</a>}
            </section>
          )}
        </div>

        <aside>
          <section aria-labelledby="customer-title">
            <h3 id="customer-title">{t('returns.customer')}</h3>
            <address>
              <AddressText address={one.address} />
              <br />
              {one.email}
            </address>
            {one.deliveredAt && (
              <p className="soft">{t('returns.deliveredAt', { date: shortDate(one.deliveredAt) })}</p>
            )}
            <a href={`/admin/orders/${one.number}`}>{t('returns.order')}</a>
          </section>
          <section aria-labelledby="story-title">
            <h3 id="story-title">{t('orders.story')}</h3>
            <ol className="story">
              {one.events.map((event) => (
                <li key={`${event.at}${event.status}`}>
                  <p>{t(`returns.status.${event.status}`)}</p>
                  <p className="soft small">
                    {exactTime(event.at)}
                    {event.by && `, ${event.by}`}
                  </p>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}
