import type { Db } from '../db/client.ts';
import { readOrder, readOrderDetails } from '../db/queries/orders.ts';
import { exactTime } from '../domain/dates.ts';
import { formatRupees } from '../domain/money.ts';
import { nameWithOptions } from '../domain/options.ts';
import { canSwitchToOnline, onlinePrice } from '../domain/order.ts';
import { t } from '../i18n/index.ts';
import { sendEmail, type EmailSettings } from './email.ts';
import { orderLink } from './order-link.ts';

/**
 * Asks the shopper to confirm a cash order or to pay online instead. It is written when it is
 * sent, so someone who has answered meanwhile gets no email. The name and address are left out:
 * whoever placed the order typed them, and the email may belong to somebody else.
 */
export async function sendCashEmail(
  db: Db,
  settings: EmailSettings & { AUTH_SECRET: string; SITE_URL: string },
  orderId: string,
  isReminder: boolean,
): Promise<void> {
  const order = await readOrder(db, orderId);
  if (order?.status !== 'awaiting_confirmation') return;
  const { lines } = await readOrderDetails(db, orderId);
  const values = {
    number: order.number,
    items: lines.map((line) => `${line.quantity} × ${nameWithOptions(line)}`).join('\n'),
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
