import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { addJob, tellOwners } from '../db/queries/jobs.ts';
import { useLimit } from '../db/queries/limits.ts';
import {
  dueOrders,
  expireOrder,
  findOrder,
  markRefundSent,
  readOrderDetails,
  readRefund,
  setCheck,
  setRazorpayOrder,
  settlePayment,
  type Order,
  type OrderLine,
  type OrderRefund,
  type Payment,
  type Visitor,
} from '../db/queries/orders.ts';
import { paymentEvents, type OrderAddress } from '../db/schema.ts';
import { firstCheckMinutes, holdMinutes, orderNumber, type OrderStatus } from '../domain/order.ts';
import { pictureUrl } from '../domain/pictures.ts';
import { t } from '../i18n/index.ts';
import { logError } from './log.ts';
import {
  createRazorpayOrder,
  listRazorpayPayments,
  PaymentEntity,
  razorpayFrom,
  sendRazorpayRefund,
  type Razorpay,
  type RazorpaySettings,
} from './razorpay.ts';

type ShopSettings = RazorpaySettings & { CLOUDINARY_CLOUD?: string };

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
  if (order.status !== 'awaiting_payment' || !order.razorpayOrderId || now >= order.payBy.getTime())
    return null;
  return {
    number: order.number,
    keyId: razorpay.keyId,
    razorpayOrderId: order.razorpayOrderId,
    amountPaise: order.totalPaise,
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
    await expireOrder(db, order.id, 'payment_not_started');
    return null;
  }
}

/**
 * Asks Razorpay whether an order was paid, and lets it go once its time is up. Answers with true
 * when this question is what confirmed the order.
 */
export async function checkOrder(
  db: Db,
  razorpay: Razorpay,
  order: Order,
  now = Date.now(),
): Promise<boolean> {
  const later = (minutes: number) => new Date(now + minutes * 60_000);
  let confirmed = false;
  let answered = true;
  try {
    const payments = order.razorpayOrderId ? await listRazorpayPayments(razorpay, order.razorpayOrderId) : [];
    for (const payment of payments) {
      if ((await settlePayment(db, payment)) === 'confirmed') confirmed = true;
    }
  } catch (error) {
    logError('Razorpay did not say whether an order was paid', error);
    answered = false;
  }
  if (confirmed) return true;
  const payBy = order.payBy.getTime();
  if (now < payBy) {
    await setCheck(db, order.id, new Date(Math.min(payBy, later(firstCheckMinutes).getTime())));
  } else if (answered || now >= payBy + holdMinutes * 60_000) {
    // While Razorpay is silent the pieces are kept a little longer, but not for ever. A payment
    // that turns up after that is still handled.
    await expireOrder(db, order.id, 'not_paid');
  } else await setCheck(db, order.id, later(1));
  return false;
}

/** Runs every minute. Confirms orders whose notification never came and frees unpaid pieces. */
export async function checkUnpaidOrders(db: Db, settings: RazorpaySettings): Promise<void> {
  const razorpay = razorpayFrom(settings);
  if (!razorpay) return;
  let missed = false;
  for (const order of await dueOrders(db, 10)) {
    if (await checkOrder(db, razorpay, order)) missed = true;
  }
  if (missed && razorpay.notificationSecret) await warnAboutNotifications(db);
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

/** The three that say how a payment ended. Others are accepted and left alone. */
const endings = ['payment.captured', 'payment.failed', 'order.paid'];

/** Saves a notification once. Answers with the key of the work to do, or null when there is none. */
export async function saveNotification(
  db: Db,
  eventId: string | null,
  message: unknown,
): Promise<string | null> {
  const event = message as { event?: unknown; payload?: { payment?: { entity?: unknown } } } | null;
  const type = String(event?.event);
  if (!endings.includes(type)) return null;
  const payment = PaymentEntity.safeParse(event?.payload?.payment?.entity).data;
  if (!payment) return null;
  // The id is in a header. Without it, the payment and what happened to it say the same.
  const id = (eventId ?? `${type}:${payment.id}`).slice(0, 100);
  const key = `event:${id}`;
  return db.transaction(async (tx) => {
    const saved = await tx.insert(paymentEvents).values({ id, type, content: payment }).onConflictDoNothing();
    if (!saved.rowCount) return null;
    await addJob(tx, key, { type: 'payment_event', content: { eventId: id } });
    return key;
  });
}

export async function processNotification(db: Db, eventId: string) {
  const mine = eq(paymentEvents.id, eventId);
  const [event] = await db.select().from(paymentEvents).where(mine);
  if (!event || event.processedAt) return;
  await settlePayment(db, event.content as Payment);
  await db
    .update(paymentEvents)
    .set({ processedAt: sql`now()` })
    .where(mine);
}

/* Refunds */

export async function sendRefund(db: Db, settings: RazorpaySettings, refundId: string) {
  const refund = await readRefund(db, refundId);
  if (!refund || refund.status !== 'waiting') return;
  const razorpay = razorpayFrom(settings);
  if (!razorpay) throw new Error('Payments are not set up.');
  const razorpayId = await sendRazorpayRefund(razorpay, {
    key: refund.id,
    paymentId: refund.razorpayPaymentId,
    amountPaise: refund.amountPaise,
    number: refund.number,
  });
  await markRefundSent(db, refund, razorpayId);
}

/* What the shopper sees */

export type OrderView = {
  number: string;
  status: OrderStatus;
  email: string;
  address: OrderAddress;
  /** In milliseconds, like the other times. */
  placedAt: number;
  payBy: number;
  lines: OrderLine[];
  itemsPaise: number;
  discountPaise: number;
  couponCode: string | null;
  deliveryPaise: number;
  totalPaise: number;
  daysMin: number;
  daysMax: number;
  refund: OrderRefund | null;
  /** Set while it can still be paid. */
  payment: PaymentWindow | null;
};

export async function viewOrder(db: Db, settings: ShopSettings, order: Order): Promise<OrderView> {
  const { lines, refund } = await readOrderDetails(db, order.id);
  const razorpay = razorpayFrom(settings);
  return {
    number: order.number,
    status: order.status,
    email: order.email,
    address: order.address,
    placedAt: order.createdAt.getTime(),
    payBy: order.payBy.getTime(),
    lines: lines.map((line) => ({
      ...line,
      picture: line.picture && {
        ...line.picture,
        source: pictureUrl(line.picture.source, 400, settings.CLOUDINARY_CLOUD),
      },
    })),
    itemsPaise: order.itemsPaise,
    discountPaise: order.discountPaise,
    couponCode: order.couponCode,
    deliveryPaise: order.deliveryPaise,
    totalPaise: order.totalPaise,
    daysMin: order.daysMin,
    daysMax: order.daysMax,
    refund,
    payment: razorpay && paymentWindow(razorpay, order),
  };
}

/** Null when there is no such order for this visitor. */
export async function openOrder(
  db: Db,
  settings: ShopSettings,
  visitor: Visitor | null,
  number: string,
): Promise<OrderView | null> {
  if (!visitor || !orderNumber.test(number)) return null;
  let order = await findOrder(db, visitor, number);
  if (!order) return null;
  const razorpay = razorpayFrom(settings);
  // Whoever looks at an order that is due sees the truth at once, not after the next timed job.
  if (razorpay && order.status === 'awaiting_payment' && order.checkAt.getTime() <= Date.now()) {
    await checkOrder(db, razorpay, order);
    order = (await findOrder(db, visitor, number))!;
  }
  return viewOrder(db, settings, order);
}
