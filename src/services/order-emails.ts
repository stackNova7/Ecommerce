import type { Db } from '../db/client.ts';
import { readInvoice } from '../db/queries/invoices.ts';
import { readOrder, readOrderDetails, type Order } from '../db/queries/orders.ts';
import { readEvents, readShipment } from '../db/queries/packing.ts';
import { readReturn } from '../db/queries/returns.ts';
import { exactTime, fullDate } from '../domain/dates.ts';
import { formatRupees } from '../domain/money.ts';
import { nameWithOptions } from '../domain/options.ts';
import { canSwitchToOnline, onlinePrice, orderLinkDays, toCollect } from '../domain/order.ts';
import type { ReturnStatus } from '../domain/returns.ts';
import { t } from '../i18n/index.ts';
import { sendEmail, type EmailSettings } from './email.ts';
import { orderLink } from './order-link.ts';

/*
 * Emails about an order. Each is written when it is sent, so it says how things are then. The name
 * and address are left out: whoever placed the order typed them, and the email may belong to
 * somebody else.
 */

type Settings = EmailSettings & { AUTH_SECRET: string; SITE_URL: string };

const itemName = (line: Parameters<typeof nameWithOptions>[0] & { quantity: number }) =>
  `${line.quantity} × ${nameWithOptions(line)}`;

/** Asks the shopper to confirm a cash order or to pay online instead. */
export async function sendCashEmail(
  db: Db,
  settings: Settings,
  orderId: string,
  isReminder: boolean,
): Promise<void> {
  const order = await readOrder(db, orderId);
  if (order?.status !== 'awaiting_confirmation') return; // They have answered meanwhile.
  const { lines } = await readOrderDetails(db, orderId);
  const values = {
    number: order.number,
    items: lines.map(itemName).join('\n'),
    pincode: order.address.pincode,
    cash: formatRupees(order.totalPaise),
    time: exactTime(order.confirmBy!.getTime()),
    link: await orderLink(settings, order),
  };
  const online = canSwitchToOnline(order)
    ? t('cashEmail.online', { amount: formatRupees(onlinePrice(order)) })
    : '';
  await sendEmail(settings, db, {
    to: order.email,
    subject: t(isReminder ? 'cashEmail.reminderSubject' : 'cashEmail.subject', values),
    text: t('cashEmail.text', { ...values, online }),
  });
}

function paymentText({ method, totalPaise }: Order): string {
  const amount = formatRupees(totalPaise);
  if (method === 'cash') return t('confirmation.cash', { amount });
  return totalPaise ? t('confirmation.online', { amount }) : t('confirmation.nothing');
}

/** Says that an order is confirmed, or that a cash order has been paid online after all. */
export async function sendConfirmation(
  db: Db,
  settings: Settings,
  orderId: string,
  isPaidLater: boolean,
): Promise<void> {
  const order = await readOrder(db, orderId);
  const invoice = await readInvoice(db, orderId);
  if (!order || !invoice) return;
  const { lines, couponCode, discountPaise, deliveryPaise, cashFeePaise, totalPaise } = invoice.content;
  const row = (label: string, paise: number) => `${label}: ${formatRupees(paise)}`;
  const values = {
    number: order.number,
    amount: formatRupees(totalPaise),
    payment: paymentText(order),
    min: order.daysMin,
    max: order.daysMax,
    pincode: order.address.pincode,
    rows: [
      ...lines.map((line) => row(itemName(line), line.pricePaise * line.quantity)),
      ...(couponCode ? [`${t('coupon.row', { code: couponCode })}: −${formatRupees(discountPaise)}`] : []),
      row(t('cart.delivery'), deliveryPaise),
      ...(cashFeePaise ? [row(t('cash.row'), cashFeePaise)] : []),
      row(t('order.total'), totalPaise),
    ].join('\n'),
    invoice: invoice.number,
    link: await orderLink(settings, order),
    days: orderLinkDays,
  };
  await sendEmail(settings, db, {
    to: order.email,
    subject: t(isPaidLater ? 'confirmation.paidSubject' : 'confirmation.subject', values),
    text: `${t(isPaidLater ? 'confirmation.paidLead' : 'confirmation.lead', values)}\n\n${t('confirmation.text', values)}`,
  });
}

/** Says that the parcel has left, and how to follow it. */
export async function sendSentEmail(db: Db, settings: Settings, orderId: string): Promise<void> {
  const order = await readOrder(db, orderId);
  const shipment = await readShipment(db, orderId);
  if (!order || !shipment) return;
  const { courier, trackingNumber, trackingUrl } = shipment;
  const collect = toCollect(order);
  const values = { number: order.number, courier, pincode: order.address.pincode };
  const facts = [
    t('sentEmail.courier', values),
    trackingNumber && t('sentEmail.tracking', { tracking: trackingNumber }),
    trackingUrl && t('sentEmail.follow', { link: trackingUrl }),
    collect && t('confirmation.cash', { amount: formatRupees(collect) }),
  ].filter(Boolean);
  await sendEmail(settings, db, {
    to: order.email,
    subject: t('sentEmail.subject', values),
    text: t('sentEmail.text', {
      ...values,
      facts: facts.join('\n'),
      link: await orderLink(settings, order),
    }),
  });
}

/** Says that an order is cancelled, and by when the money goes back. */
export async function sendCancelledEmail(db: Db, settings: Settings, orderId: string): Promise<void> {
  const order = await readOrder(db, orderId);
  if (order?.status !== 'cancelled' && order?.status !== 'came_back') return;
  const { refund } = await readOrderDetails(db, orderId);
  const why = (await readEvents(db, orderId)).at(-1)?.reason;
  const lead = why === 'came_back' ? 'cameBack' : why === 'cancelled_by_store' ? 'byStore' : 'byYou';
  const values = { number: order.number, link: await orderLink(settings, order) };
  const money = refund
    ? t('cancelledEmail.refund', {
        amount: formatRupees(refund.amountPaise),
        date: fullDate(refund.dueAt),
      })
    : t('cancelledEmail.nothing');
  await sendEmail(settings, db, {
    to: order.email,
    subject: t(lead === 'cameBack' ? 'cancelledEmail.cameBackSubject' : 'cancelledEmail.subject', values),
    text: t('cancelledEmail.text', {
      ...values,
      lead: t(`cancelledEmail.${lead}`, values),
      money,
    }),
  });
}

/** Tells the customer about each step of a return. */
export async function sendReturnEmail(
  db: Db,
  settings: Settings,
  returnId: string,
  status: ReturnStatus,
): Promise<void> {
  const one = await readReturn(db, returnId);
  const order = one && (await readOrder(db, one.orderId));
  // The refund has its own email once it is sent, and the customer wrote the request.
  if (!order || status === 'refunded' || status === 'requested') return;
  const { refund } = one;
  // By the time it is sent, the customer may have answered or the money may have gone.
  const needsUpi = status === 'refund_due' && (refund?.upi === 'needed' || refund?.upi === 'refused');
  const key =
    status === 'refund_due' && refund?.upi
      ? refund.upi === 'refused'
        ? 'upiRefused'
        : needsUpi
          ? 'upiNeeded'
          : status
      : status;
  const values = {
    number: order.number,
    courier: one.courier ?? '',
    amount: formatRupees(refund?.amountPaise ?? 0),
    date: refund ? fullDate(refund.dueAt) : '',
  };
  const lines = [
    t(`returnEmail.${key}`, values),
    // Each answer belongs to one step, and is not repeated with the next.
    status !== 'picked_up' && status !== 'checking' && one.answer,
    status === 'picked_up' && one.trackingNumber && t('sentEmail.tracking', { tracking: one.trackingNumber }),
  ].filter(Boolean);
  await sendEmail(settings, db, {
    to: order.email,
    subject: t(`returnEmail.subject.${status}`, values),
    text: t('returnEmail.text', {
      lines: lines.join('\n\n'),
      items: one.items.map(itemName).join('\n'),
      link: await orderLink(settings, order),
    }),
  });
}
