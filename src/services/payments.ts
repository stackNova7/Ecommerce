import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { addJob, tellOwners } from '../db/queries/jobs.ts';
import { useLimit } from '../db/queries/limits.ts';
import {
  closeOrder,
  dueOrders,
  openForPayment,
  remind,
  setCheck,
  setRazorpayOrder,
  settlePayment,
  type Order,
  type Payment,
} from '../db/queries/orders.ts';
import {
  markRefundSent,
  noteRefund,
  readRefund,
  refundsToAskAbout,
  warnAboutRefunds,
  type RazorpayRefund,
} from '../db/queries/refunds.ts';
import { paymentEvents } from '../db/schema.ts';
import {
  canSwitchToOnline,
  firstCheckMinutes,
  holdMinutes,
  latePaymentMinutes,
  onlinePrice,
} from '../domain/order.ts';
import { t } from '../i18n/index.ts';
import { logError } from './log.ts';
import {
  createRazorpayOrder,
  listRazorpayPayments,
  PaymentEntity,
  razorpayFrom,
  readRazorpayRefund,
  RefundEntity,
  sendRazorpayRefund,
  type Razorpay,
  type RazorpaySettings,
} from './razorpay.ts';

/** Everything the browser needs to open Razorpay's window. */
export type PaymentWindow = {
  number: string;
  keyId: string;
  razorpayOrderId: string;
  amountPaise: number;
  /** In milliseconds. */
  payBy: number;
  isLaptop: boolean;
  name: string;
  email: string;
  phone: string;
};

export function paymentWindow(razorpay: Razorpay, order: Order, now = Date.now()): PaymentWindow | null {
  const isOpen = order.status === 'awaiting_payment' || canSwitchToOnline(order);
  if (!isOpen || !order.razorpayOrderId || now >= order.payBy.getTime()) return null;
  return {
    number: order.number,
    keyId: razorpay.keyId,
    razorpayOrderId: order.razorpayOrderId,
    amountPaise: onlinePrice(order),
    payBy: order.payBy.getTime(),
    isLaptop: razorpay.isLaptop,
    name: order.address.name,
    email: order.email,
    phone: order.address.phone,
  };
}

/** Null when Razorpay does not answer. The pieces are then free again and the shopper can retry. */
export async function startPayment(db: Db, razorpay: Razorpay, order: Order): Promise<Order | null> {
  if (order.status !== 'awaiting_payment' || order.razorpayOrderId) return order;
  try {
    return await setRazorpayOrder(db, order.id, await createRazorpayOrder(razorpay, order));
  } catch (error) {
    logError('Payment could not start', error);
    await closeOrder(db, order.id, 'payment_not_started');
    return null;
  }
}

/**
 * Lets the shopper pay a cash order online after all. Until the money is there it stays a cash
 * order, so nothing is lost when the window is closed. Null when Razorpay does not answer.
 */
export async function switchToOnline(db: Db, razorpay: Razorpay, order: Order): Promise<Order | null> {
  if (!canSwitchToOnline(order)) return order;
  try {
    const { number, razorpayOrderId } = order;
    const id =
      razorpayOrderId ?? (await createRazorpayOrder(razorpay, { number, totalPaise: onlinePrice(order) }));
    return await openForPayment(db, order.id, id);
  } catch (error) {
    logError('Payment could not start', error);
    return null;
  }
}

const minutes = (count: number) => count * 60_000;

/**
 * Looks after an order that is waiting for something: asks Razorpay whether it was paid, sends the
 * reminder, and lets the order go once its time is up. Answers with true when the question to
 * Razorpay is what confirmed it.
 */
export async function checkOrder(
  db: Db,
  razorpay: Razorpay | null,
  order: Order,
  now = Date.now(),
): Promise<boolean> {
  let confirmed = false;
  let answered = true;
  if (order.razorpayOrderId) {
    try {
      if (!razorpay) throw new Error('Payments are not set up.');
      for (const payment of await listRazorpayPayments(razorpay, order.razorpayOrderId)) {
        if ((await settlePayment(db, payment)) === 'confirmed') confirmed = true;
      }
    } catch (error) {
      logError('Razorpay did not say whether an order was paid', error);
      answered = false;
    }
  }
  if (confirmed) return true;

  const payBy = order.payBy.getTime();
  const end =
    order.status === 'awaiting_payment'
      ? payBy
      : order.status === 'awaiting_confirmation'
        ? order.confirmBy!.getTime()
        : null;
  if (end !== null && now >= end) {
    // While Razorpay is silent the pieces are kept a little longer, but not for ever. A payment
    // that turns up after that is still handled.
    if (answered || now >= end + minutes(holdMinutes)) {
      const reason = order.status === 'awaiting_payment' ? 'not_paid' : 'not_confirmed';
      await closeOrder(db, order.id, reason);
    } else await setCheck(db, order.id, new Date(now + minutes(1)));
    return false;
  }

  const next = end === null ? [] : [end];
  if (order.remindAt && now >= order.remindAt.getTime()) await remind(db, order.id);
  else if (order.remindAt) next.push(order.remindAt.getTime());
  if (order.razorpayOrderId && now < payBy + minutes(latePaymentMinutes)) {
    next.push(now + minutes(firstCheckMinutes));
  }
  await setCheck(db, order.id, next.length ? new Date(Math.min(...next)) : null);
  return false;
}

/** Runs every minute. Confirms orders whose notification never came and frees pieces nobody wants. */
export async function checkDueOrders(db: Db, settings: RazorpaySettings): Promise<void> {
  const razorpay = razorpayFrom(settings);
  let missed = false;
  for (const order of await dueOrders(db, 10)) {
    if (await checkOrder(db, razorpay, order)) missed = true;
  }
  if (missed && razorpay?.notificationSecret) await warnAboutNotifications(db);
}

/** Razorpay switches notifications off after a day of failures. The owner has to switch them on. */
async function warnAboutNotifications(db: Db) {
  const { rowCount } = await db.execute(
    sql`select from payment_events where created_at > now() - interval '24 hours' limit 1`,
  );
  if (rowCount) return;
  const { allowed } = await useLimit(db, 'notice:notifications', 1, 24 * 60);
  if (!allowed) return;
  const key = `notifications:${new Date().toISOString()}`;
  await tellOwners(db, key, t('owner.notificationsSubject'), t('owner.notificationsText'));
}

/* Notifications */

/** These say how a payment or a refund ended. Others are accepted and left alone. */
const paymentEnds = ['payment.captured', 'payment.failed', 'order.paid'];
const refundEnds = ['refund.processed', 'refund.failed'];

type Message = { event?: unknown; payload?: Record<string, { entity?: unknown } | undefined> } | null;

/** Saves a notification once. Answers with the key of the work to do, or null when there is none. */
export async function saveNotification(
  db: Db,
  eventId: string | null,
  message: unknown,
): Promise<string | null> {
  const event = message as Message;
  const type = String(event?.event);
  const content = paymentEnds.includes(type)
    ? PaymentEntity.safeParse(event?.payload?.['payment']?.entity).data
    : refundEnds.includes(type)
      ? RefundEntity.safeParse(event?.payload?.['refund']?.entity).data
      : null;
  if (!content) return null;
  // The id is in a header. Without it, the payment and what happened to it say the same.
  const id = (eventId ?? `${type}:${content.id}`).slice(0, 100);
  const key = `event:${id}`;
  return db.transaction(async (tx) => {
    const saved = await tx.insert(paymentEvents).values({ id, type, content }).onConflictDoNothing();
    if (!saved.rowCount) return null;
    await addJob(tx, key, { type: 'payment_event', content: { eventId: id } });
    return key;
  });
}

export async function processNotification(db: Db, eventId: string) {
  const mine = eq(paymentEvents.id, eventId);
  const [event] = await db.select().from(paymentEvents).where(mine);
  if (!event || event.processedAt) return;
  if (refundEnds.includes(event.type)) await noteRefund(db, event.content as RazorpayRefund);
  else await settlePayment(db, event.content as Payment);
  await db
    .update(paymentEvents)
    .set({ processedAt: sql`now()` })
    .where(mine);
}

/* Refunds */

export async function sendRefund(db: Db, settings: RazorpaySettings, refundId: string) {
  const refund = await readRefund(db, refundId);
  if (!refund?.razorpayPaymentId || refund.status !== 'waiting') return;
  const razorpay = razorpayFrom(settings);
  if (!razorpay) throw new Error('Payments are not set up.');
  const sent = await sendRazorpayRefund(razorpay, {
    key: refund.attempt ? `${refund.id}-${refund.attempt}` : refund.id,
    paymentId: refund.razorpayPaymentId,
    amountPaise: refund.amountPaise,
    number: refund.number,
  });
  await markRefundSent(db, refund, sent);
}

/** Runs every hour: asks where sent refunds are, and tells the owner about those nearly late. */
export async function followRefunds(db: Db, settings: RazorpaySettings): Promise<void> {
  await warnAboutRefunds(db);
  const razorpay = razorpayFrom(settings);
  if (!razorpay) return;
  for (const id of await refundsToAskAbout(db)) {
    try {
      await noteRefund(db, await readRazorpayRefund(razorpay, id));
    } catch (error) {
      logError('Razorpay did not say where a refund is', error);
    }
  }
}
