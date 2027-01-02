import { fullDate } from '../../domain/dates.ts';
import { formatRupees } from '../../domain/money.ts';
import { nameWithOptions } from '../../domain/options.ts';
import { expectedBy, type ReturnStatus } from '../../domain/returns.ts';
import { t } from '../../i18n/index.ts';
import type { OrderRefund } from '../../db/queries/refunds.ts';
import type { ReturnView } from '../../services/order-page.ts';
import { Progress } from './Progress.tsx';

/** How much comes back, by when, and the number to ask the bank about. */
export function RefundFacts({ refund }: { refund: OrderRefund }) {
  const { amountPaise, dueAt, sentAt, arrivedAt, bankReference } = refund;
  const facts = [
    [t('refundFacts.amount'), formatRupees(amountPaise)],
    sentAt ? [t('refundFacts.sentAt'), fullDate(sentAt)] : [t('refundFacts.dueAt'), fullDate(dueAt)],
    ...(arrivedAt
      ? [[t('refundFacts.arrivedAt'), fullDate(arrivedAt)]]
      : sentAt
        ? [[t('refundFacts.expected'), fullDate(expectedBy(sentAt))]]
        : []),
    ...(bankReference ? [[t('refundFacts.reference'), bankReference]] : []),
  ] as [string, string][];
  return (
    <dl className="refund numbers" aria-label={t('refundFacts.title')}>
      {facts.map(([name, value]) => (
        <div key={name}>
          <dt className="soft small">{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The steps of a return that goes well. One that does not ends with its own step. */
function stepsOf({ status, reached }: ReturnView): ReturnStatus[] {
  if (status === 'rejected')
    return reached.approved ? ['requested', 'approved', status] : ['requested', status];
  const way: ReturnStatus[] = [
    'requested',
    'approved',
    ...(reached.picked_up ? (['picked_up'] as const) : []),
    'checking',
  ];
  if (status === 'sent_back') return [...way, status];
  // Something that cost nothing is over once it is checked.
  return [
    ...way,
    ...(status === 'refunded' && !reached.refund_due ? [] : (['refund_due'] as const)),
    'refunded',
  ];
}

export function ReturnCard({ one, number }: { one: ReturnView; number: string }) {
  const { courier, trackingNumber: tracking, answer } = one;
  return (
    <section className="parcel" aria-labelledby={`return-${one.id}`}>
      <div>
        <h2 id={`return-${one.id}`}>{t('return.yours')}</h2>
        <p>{t(`return.status.${one.status}`)}</p>
      </div>
      <ul>
        {one.items.map((item) => (
          <li key={item.sku}>
            {item.quantity} × {nameWithOptions(item)}
            {item.condition === 'refused' && `, ${t('return.refused')}`}
          </li>
        ))}
      </ul>
      {answer && <p className="answer">{answer}</p>}
      <Progress
        rows={stepsOf(one).map((step) => ({ name: t(`return.step.${step}`), at: one.reached[step] }))}
      />
      {courier && one.status === 'picked_up' && (
        <p>
          {tracking ? t('return.pickupTracking', { courier, tracking }) : t('return.pickup', { courier })}
        </p>
      )}
      {one.refund && <RefundFacts refund={one.refund} />}
      {one.creditNote && <a href={`/orders/${number}/credit/${one.id}`}>{t('return.creditNote')}</a>}
    </section>
  );
}
