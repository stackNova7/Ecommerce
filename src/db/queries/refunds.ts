import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { formatRupees } from '../../domain/money.ts';
import type { RefundReason } from '../../domain/order.ts';
import {
  canMoveReturn,
  refundBy,
  upiDays,
  type RefundMethod,
  type ReturnStatus,
  type UpiState,
} from '../../domain/returns.ts';
import { t } from '../../i18n/index.ts';
import type { Db } from '../client.ts';
import { jobs, orders, payments, refunds, returnEvents, returns } from '../schema.ts';
import { addJob, mostTries, tellOwners } from './jobs.ts';

/* Owing money */

/** The name of the work, so that it can be done at once. */
export const refundKey = (id: string) => `refund:${id}`;
const addRefundJob = (tx: Db, id: string) =>
  addJob(tx, refundKey(id), { type: 'refund', content: { refundId: id } });

/** Sends money from one payment back by itself. The order must be locked. */
export async function giveBack(
  tx: Db,
  refund: { orderId: string; paymentId: string; amountPaise: number; reason: RefundReason },
  now = Date.now(),
): Promise<void> {
  const [row] = await tx
    .insert(refunds)
    .values({ ...refund, dueAt: new Date(refundBy(now)) })
    .returning({ id: refunds.id });
  await addRefundJob(tx, row!.id);
}

/** What is left of each payment after earlier refunds, oldest first. */
async function leftOfPayments(tx: Db, orderId: string) {
  const { rows } = await tx.execute<{ id: string; left: number }>(sql`
    select p.id, (p.amount_paise - coalesce((select sum(r.amount_paise) from refunds r
      where r.payment_id = p.id), 0))::int as left
    from ${payments} p where p.order_id = ${orderId} and p.status = 'paid' order by p.created_at`);
  return rows.filter((payment) => payment.left > 0);
}

/** Everything that was paid for an order and has not gone back yet. The order must be locked. */
export async function giveAllBack(tx: Db, orderId: string, reason: RefundReason): Promise<void> {
  for (const { id, left } of await leftOfPayments(tx, orderId)) {
    await giveBack(tx, { orderId, paymentId: id, amountPaise: left, reason });
  }
}

/**
 * Notes what is owed for a return. Nothing is sent before the owner presses the button. The order
 * must be locked.
 */
export async function oweForReturn(
  tx: Db,
  refund: { orderId: string; returnId: string; method: RefundMethod; amountPaise: number },
  now = Date.now(),
): Promise<void> {
  let paymentId = null;
  if (refund.method === 'online') {
    const payment = (await leftOfPayments(tx, refund.orderId)).find((one) => one.left >= refund.amountPaise);
    if (!payment) throw new Error('A refund cannot be more than what was paid');
    paymentId = payment.id;
  }
  await tx
    .insert(refunds)
    .values({ ...refund, paymentId, reason: 'returned', dueAt: new Date(refundBy(now)) });
}

/** Every move of a return goes through here, so each one is allowed and written down. */
export async function moveReturn(
  tx: Db,
  one: { id: string; status: ReturnStatus },
  to: ReturnStatus,
  also: Partial<typeof returns.$inferInsert> = {},
  userId?: string,
) {
  if (!canMoveReturn(one.status, to)) throw new Error(`A return cannot go from ${one.status} to ${to}`);
  await tx
    .update(returns)
    .set({ ...also, status: to })
    .where(eq(returns.id, one.id));
  await tx.insert(returnEvents).values({ returnId: one.id, status: to, userId });
}

/* Sending it */

export async function readRefund(db: Db, id: string) {
  const [row] = await db
    .select({
      id: refunds.id,
      status: refunds.status,
      method: refunds.method,
      attempt: refunds.attempt,
      amountPaise: refunds.amountPaise,
      reason: refunds.reason,
      returnId: refunds.returnId,
      upi: refunds.upi,
      name: sql<string>`${orders.address} ->> 'name'`,
      razorpayPaymentId: payments.razorpayId,
      number: orders.number,
      email: orders.email,
    })
    .from(refunds)
    .leftJoin(payments, eq(payments.id, refunds.paymentId))
    .innerJoin(orders, eq(orders.id, refunds.orderId))
    .where(eq(refunds.id, id));
  return row ?? null;
}
export type RefundToSend = NonNullable<Awaited<ReturnType<typeof readRefund>>>;

/** A refund as Razorpay describes it. */
export type RazorpayRefund = {
  id: string;
  status: 'on_its_way' | 'arrived' | 'failed';
  /** The bank's number for it, which the customer can ask their bank about. */
  reference: string | null;
};

/** Moves the return that a refund belongs to, when there is one. */
async function moveItsReturn(tx: Db, returnId: string | null, to: ReturnStatus, userId?: string) {
  if (!returnId) return;
  const [one] = await tx.select().from(returns).where(eq(returns.id, returnId)).for('update');
  if (one!.status !== to) await moveReturn(tx, one!, to, {}, userId);
}

export async function markRefundSent(db: Db, refund: RefundToSend, sent: RazorpayRefund): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(refunds)
      .set({ status: 'sent', razorpayId: sent.id, sentAt: sql`now()`, problem: null })
      .where(and(eq(refunds.id, refund.id), eq(refunds.status, 'waiting')))
      .returning({ returnId: refunds.returnId });
    if (!row) return;
    await moveItsReturn(tx, row.returnId, 'refunded');
    const values = { number: refund.number, amount: formatRupees(refund.amountPaise) };
    await addJob(tx, sentEmailKey(refund), {
      type: 'email',
      content: {
        to: refund.email,
        subject: t('refund.subject', values),
        text: t('refund.text', { ...values, reason: t(`refund.${refund.reason}`) }),
      },
    });
  });
  await noteRefund(db, sent);
}

/** What Razorpay says later about a refund that was sent: the bank has it, or it did not work. */
export async function noteRefund(db: Db, { id, status, reference }: RazorpayRefund): Promise<void> {
  const mine = eq(refunds.razorpayId, id);
  if (status === 'on_its_way') return;
  if (status === 'arrived') {
    await db
      .update(refunds)
      .set({ arrivedAt: sql`coalesce(arrived_at, now())`, bankReference: reference })
      .where(mine);
    return;
  }
  // It goes back to the owner's list, and the day it is due stays as it was.
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(refunds)
      .set({
        status: 'waiting',
        razorpayId: null,
        sentAt: null,
        attempt: sql`${refunds.attempt} + 1`,
        problem: t('refunds.failed'),
      })
      .where(and(mine, isNull(refunds.arrivedAt)))
      .returning();
    if (!row) return;
    await moveItsReturn(tx, row.returnId, 'refund_due');
    const [order] = await tx.select({ number: orders.number }).from(orders).where(eq(orders.id, row.orderId));
    const values = { number: order!.number, amount: formatRupees(row.amountPaise) };
    const key = `refund-failed:${row.id}:${row.attempt}`;
    await tellOwners(tx, key, t('owner.refundFailedSubject', values), t('owner.refundFailedText', values));
  });
}

/** Puts the work in the queue, also when the store has given up on it. False when it is not waiting. */
export async function queueRefund(db: Db, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const waiting = and(eq(refunds.id, id), eq(refunds.status, 'waiting'), eq(refunds.method, 'online'));
    const [refund] = await tx.select({ id: refunds.id }).from(refunds).where(waiting).for('update');
    if (!refund) return false;
    await tx.delete(jobs).where(eq(jobs.key, refundKey(id)));
    await addRefundJob(tx, id);
    return true;
  });
}

/**
 * Sent more than a day ago, and nobody has said yet that the bank has it. Each one is noted as
 * asked at once, so one that Razorpay cannot answer does not keep the others waiting.
 */
export async function refundsToAskAbout(db: Db, most = 5): Promise<string[]> {
  const { rows } = await db.execute<{ id: string }>(sql`
    update ${refunds} set asked_at = now() where id in (
      select id from ${refunds}
      where status = 'sent' and method = 'online' and arrived_at is null
        and sent_at < now() - interval '1 day' and sent_at > now() - interval '30 days'
        and (asked_at is null or asked_at < now() - interval '12 hours')
      order by asked_at nulls first limit ${most})
    returning razorpay_id as id`);
  return rows.map((row) => row.id);
}

/** Nobody can pay by UPI before the customer has said where to. */
const isPayable = sql`(${refunds.method} = 'online' or ${refunds.upi} is not null)`;

/** One email to the owner for each refund that is not sent and has less than a day left. */
export async function warnAboutRefunds(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    const late = await tx
      .update(refunds)
      .set({ warnedAt: sql`now()` })
      .where(
        and(
          eq(refunds.status, 'waiting'),
          isNull(refunds.warnedAt),
          isPayable,
          sql`${refunds.dueAt} < now() + interval '1 day'`,
        ),
      )
      .returning({ id: refunds.id, orderId: refunds.orderId, amountPaise: refunds.amountPaise });
    for (const { id, orderId, amountPaise } of late) {
      const [order] = await tx.select({ number: orders.number }).from(orders).where(eq(orders.id, orderId));
      const values = { number: order!.number, amount: formatRupees(amountPaise) };
      const text = t('owner.refundDueText', values);
      await tellOwners(tx, `refund-due:${id}`, t('owner.refundDueSubject', values), text);
    }
  });
}

/* Money by UPI, for orders that were paid in cash */

const waitingUpi = and(eq(refunds.method, 'upi'), eq(refunds.status, 'waiting'));

/**
 * Keeps where the customer wants the money, already locked. The days to send it count from now when
 * it was missing. False when there is nothing to send, or it has been sent.
 */
export async function saveUpi(db: Db, returnId: string, upi: string, now = Date.now()): Promise<boolean> {
  const due = new Date(refundBy(now));
  const { rowCount } = await db
    .update(refunds)
    .set({
      upi,
      problem: null,
      dueAt: sql`case when ${refunds.upi} is null then greatest(${refunds.dueAt}, ${due}) else ${refunds.dueAt} end`,
      warnedAt: sql`case when ${refunds.upi} is null then null else ${refunds.warnedAt} end`,
    })
    .where(and(eq(refunds.returnId, returnId), waitingUpi));
  return rowCount === 1;
}

/** An email that asks the customer for the UPI ID, again when `key` is new. */
const askForUpi = (tx: Db, key: string, returnId: string) =>
  addJob(tx, key, { type: 'return_email', content: { returnId, status: 'refund_due' } });

/** The owner's app does not know the UPI ID, so the customer has to look again. */
export async function refuseUpi(db: Db, id: string, now = Date.now()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(refunds)
      .set({ upi: null, problem: t('refunds.upiRefused'), warnedAt: null })
      .where(and(eq(refunds.id, id), waitingUpi, isNotNull(refunds.upi)))
      .returning({ returnId: refunds.returnId });
    if (row) await askForUpi(tx, `upi-refused:${id}:${now}`, row.returnId!);
    return Boolean(row);
  });
}

/** The owner has paid it in their own app and typed the number of that payment. */
export async function markPaidByUpi(
  db: Db,
  refund: RefundToSend,
  reference: string,
  userId: string,
): Promise<'paid' | 'changed' | 'used'> {
  return db.transaction(async (tx) => {
    // One at a time, so that two refunds cannot take the same number at the same moment.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`upi:${reference}`}))`);
    const isIt = and(eq(refunds.method, 'upi'), eq(refunds.bankReference, reference));
    if (await tx.$count(refunds, isIt)) return 'used';
    const [row] = await tx
      .update(refunds)
      .set({ status: 'sent', sentAt: sql`now()`, arrivedAt: sql`now()`, bankReference: reference })
      .where(and(eq(refunds.id, refund.id), waitingUpi, isNotNull(refunds.upi)))
      .returning({ returnId: refunds.returnId });
    if (!row) return 'changed';
    await moveItsReturn(tx, row.returnId, 'refunded', userId);
    const values = { number: refund.number, amount: formatRupees(refund.amountPaise), reference };
    await addJob(tx, sentEmailKey(refund), {
      type: 'email',
      content: {
        to: refund.email,
        subject: t('refund.upiSubject', values),
        text: t('refund.upiText', { ...values, reason: t(`refund.${refund.reason}`) }),
      },
    });
    return 'paid';
  });
}
export const sentEmailKey = (refund: { id: string; attempt: number }) =>
  `refund-sent:${refund.id}:${refund.attempt}`;

/** One more email when a customer has not said for two days where the money should go. */
export async function remindAboutUpi(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    const late = await tx
      .update(refunds)
      .set({ warnedAt: sql`now()` })
      .where(
        and(
          waitingUpi,
          isNull(refunds.upi),
          isNull(refunds.warnedAt),
          sql`${refunds.updatedAt} < now() - interval '2 days'`,
        ),
      )
      .returning({ id: refunds.id, returnId: refunds.returnId });
    for (const { id, returnId } of late) await askForUpi(tx, `upi-reminder:${id}`, returnId!);
  });
}

export const deleteOldUpi = (db: Db) =>
  db
    .update(refunds)
    .set({ upi: null })
    .where(and(isNotNull(refunds.upi), sql`${refunds.sentAt} < now() - make_interval(days => ${upiDays})`));

/* Reading */

export type OrderRefund = {
  amountPaise: number;
  reason: RefundReason;
  method: RefundMethod;
  /** In milliseconds, like the other times. By when it has to be sent. */
  dueAt: number;
  /** Empty while it is not sent. */
  sentAt: number | null;
  /** Empty until the bank has it. */
  arrivedAt: number | null;
  bankReference: string | null;
  upi: UpiState | null;
};
const upiState = (row: typeof refunds.$inferSelect): UpiState | null =>
  row.method === 'online'
    ? null
    : row.status === 'sent'
      ? 'done'
      : row.upi
        ? 'given'
        : row.problem
          ? 'refused'
          : 'needed';
export const viewRefund = (row: typeof refunds.$inferSelect): OrderRefund => ({
  amountPaise: row.amountPaise,
  reason: row.reason,
  method: row.method,
  dueAt: row.dueAt.getTime(),
  sentAt: row.sentAt?.getTime() ?? null,
  arrivedAt: row.arrivedAt?.getTime() ?? null,
  bankReference: row.bankReference,
  upi: upiState(row),
});

/** The newest one for the order itself. Those for returns are shown with the return. */
export async function readOrderRefund(db: Db, orderId: string): Promise<OrderRefund | null> {
  const [refund] = await db
    .select()
    .from(refunds)
    .where(and(eq(refunds.orderId, orderId), isNull(refunds.returnId)))
    .orderBy(desc(refunds.createdAt))
    .limit(1);
  return refund ? viewRefund(refund) : null;
}

export type RefundRow = OrderRefund & {
  id: string;
  number: string;
  returnId: string | null;
  name: string;
  /** What went wrong the last time. */
  problem: string | null;
  /** The store is trying by itself. */
  isTrying: boolean;
};
/** For the owner: what has to be sent, most urgent first, or what was sent, newest first. */
export async function listRefunds(db: Db, isSent: boolean, most = 50): Promise<RefundRow[]> {
  const found = await db
    .select({
      refund: refunds,
      number: orders.number,
      name: sql<string>`${orders.address} ->> 'name'`,
      attempts: jobs.attempts,
      lastError: jobs.lastError,
    })
    .from(refunds)
    .innerJoin(orders, eq(orders.id, refunds.orderId))
    .leftJoin(jobs, eq(jobs.key, sql`'refund:' || ${refunds.id}`))
    .where(eq(refunds.status, isSent ? 'sent' : 'waiting'))
    .orderBy(isSent ? desc(refunds.sentAt) : refunds.dueAt)
    .limit(most);
  return found.map(({ refund, number, name, attempts, lastError }) => ({
    ...viewRefund(refund),
    id: refund.id,
    number,
    returnId: refund.returnId,
    name,
    problem: lastError ?? refund.problem,
    isTrying: attempts !== null && attempts < mostTries,
  }));
}
