import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { withDb, type Db } from '../db/client.ts';
import { saveAddress } from '../db/queries/addresses.ts';
import { useLimit } from '../db/queries/limits.ts';
import {
  addCashEmail,
  cashEmailKey,
  confirmationKey,
  confirmCash,
  placeOrder,
  readOrder,
  setCheck,
  type Visitor,
} from '../db/queries/orders.ts';
import { CheckoutInput, PaymentResult } from '../domain/checkout-input.ts';
import { couponText } from '../domain/coupon.ts';
import { fieldProblems } from '../domain/fields.ts';
import { mostUnconfirmed } from '../domain/order.ts';
import { t } from '../i18n/index.ts';
import { findFor, openOrder, viewOrder, type Asker, type Found } from '../services/order-page.ts';
import { checkOrder, paymentWindow, startPayment, switchToOnline } from '../services/payments.ts';
import { isPerson } from '../services/person-check.ts';
import { openPackingPhoto } from '../services/photos.ts';
import { isPaidResult, razorpayFrom } from '../services/razorpay.ts';
import { problem } from './errors.ts';
import { body, Email, idOf, visitorAddress } from './input.ts';
import { sendNow } from './send-now.ts';
import type { ApiEnv } from './types.ts';
import { linkFrom, visitorFrom } from './visitor.ts';

/** Every order keeps pieces from others for a while, so nobody may place them by the hundred. */
const newOrders = { max: 40, minutes: 60 };
/** Fewer in cash, because those keep them for days. */
const newCashOrders = { max: 10, minutes: 60 };
/** The email goes to an address somebody typed, so it cannot be sent again and again. */
const emailsAgain = { max: 3, minutes: 7 * 24 * 60 };

const GuestEmail = z.object({ email: Email });

export const checkout = new Hono<ApiEnv>();

checkout.post('/checkout', async (c) => {
  const razorpay = razorpayFrom(c.env);
  if (!razorpay) return problem(c, 503, 'checkoutClosed');
  const sent = await body(c);
  const input = CheckoutInput.safeParse(sent);

  return withDb(c.env.DB, async (db) => {
    const { holder, viewer } = await visitorFrom(c, db);
    // Someone who is signed in orders with that email, so nobody orders in the name of another.
    const email = viewer ? viewer.email.toLowerCase() : GuestEmail.safeParse(sent).data?.email;
    if (!input.success || !email) {
      const fields = input.success ? {} : fieldProblems(input.error);
      return problem(c, 400, 'fields', {}, { ...(email ? {} : { email: t('error.email') }), ...fields });
    }
    if (!holder) return problem(c, 409, 'cartEmpty');

    const { key, address, totalPaise, method } = input.data;
    const ip = visitorAddress(c);
    const limits = [{ name: 'order', ...newOrders }];
    if (method === 'cash') limits.push({ name: 'order-cash', ...newCashOrders });
    for (const { name, max, minutes } of limits) {
      const limit = await useLimit(db, `${name}:ip:${ip}`, max, minutes);
      if (!limit.allowed) return problem(c, 429, 'tooMany', { minutes: limit.retryMinutes });
    }
    const { TURNSTILE_SECRET } = c.env;
    if (TURNSTILE_SECRET && !(await isPerson(TURNSTILE_SECRET, input.data.person, ip))) {
      return problem(c, 403, 'robot');
    }

    const result = await placeOrder(db, holder, { key, email, address, method, totalPaise });
    switch (result.kind) {
      case 'empty':
        return problem(c, 409, 'cartEmpty');
      case 'expired':
        return problem(c, 409, 'orderExpired');
      case 'too_small':
        return problem(c, 409, 'orderTooSmall');
      case 'no_cash':
        return problem(c, 409, 'cashOff');
      case 'unconfirmed':
        return problem(c, 409, 'cashWaiting', { count: mostUnconfirmed });
      case 'not_served':
        return problem(
          c,
          400,
          'fields',
          {},
          { 'address.pincode': t('pincode.notServed', { pincode: address.pincode }) },
        );
      case 'changed': {
        const { coupon } = result.cart;
        return coupon?.problem
          ? problem(c, 409, 'couponStopped', { reason: couponText(coupon.problem, coupon.code) })
          : problem(c, 409, 'cartChanged');
      }
    }
    if (viewer && input.data.saveAddress) {
      await saveAddress(db, viewer.id, { ...address, isDefault: false }); // Ten are kept at most.
    }
    if (result.order.method === 'cash') {
      sendNow(c, cashEmailKey(result.order.id, false));
      return c.json({ number: result.order.number, payment: null });
    }
    if (result.order.status === 'confirmed') sendNow(c, confirmationKey(result.order.id, false));
    const order = await startPayment(db, razorpay, result.order);
    if (!order) return problem(c, 502, 'paymentOff');
    return c.json({ number: order.number, payment: paymentWindow(razorpay, order) });
  });
});

async function askerOf(c: Context<ApiEnv>, db: Db): Promise<Asker> {
  const { holder, viewer } = await visitorFrom(c, db);
  const visitor = viewer ? { userId: viewer.id, email: viewer.email } : (holder as Visitor | null);
  return { visitor, link: linkFrom(c.req.raw.headers) };
}

checkout.get('/orders/:number', (c) =>
  withDb(c.env.DB, async (db) => {
    const order = await openOrder(db, c.env, await askerOf(c, db), c.req.param('number'));
    return order ? c.json({ order }) : problem(c, 404, 'notFound');
  }),
);

/** Finds the order, lets `work` change it, and answers with how it is then. */
const change = (
  c: Context<ApiEnv>,
  number: string,
  work: (db: Db, found: Found) => Promise<Response | void>,
): Promise<Response> =>
  withDb(c.env.DB, async (db) => {
    const found = await findFor(db, c.env, await askerOf(c, db), number);
    if (!found) return problem(c, 404, 'notFound');
    const refused = await work(db, found);
    if (refused) return refused;
    const order = (await readOrder(db, found.order.id))!;
    return c.json({ order: await viewOrder(db, c.env, { ...found, order }) });
  });

/** What Razorpay's window gave the browser after paying. */
checkout.post('/orders/:number/payment', async (c) => {
  const razorpay = razorpayFrom(c.env);
  const result = PaymentResult.safeParse(await body(c));
  if (!result.success || !razorpay) return problem(c, 400, 'request');

  return change(c, c.req.param('number'), async (db, { order }) => {
    if (!order.razorpayOrderId) return problem(c, 404, 'notFound');
    // Our own record says which order this is, so a payment for a cheaper order cannot be used here.
    if (!(await isPaidResult(razorpay, order.razorpayOrderId, result.data))) {
      return problem(c, 400, 'paymentNotProven');
    }
    await checkOrder(db, razorpay, order);
    const after = (await readOrder(db, order.id))!;
    if (after.status === 'awaiting_payment' || after.method === 'cash') {
      // The bank said yes and Razorpay is still collecting the money, which takes seconds.
      await setCheck(db, after.id, new Date(Date.now() + 15_000));
    }
    // A cash order paid before it was confirmed gets the first email, and one paid later the second.
    sendNow(c, confirmationKey(order.id, false), confirmationKey(order.id, true));
    return;
  });
});

/** A packing photo, for whoever may open the order. */
checkout.get('/orders/:number/photos/:id', async (c) => {
  const wanted = idOf(c);
  if (!wanted) return problem(c, 404, 'notFound');
  return withDb(c.env.DB, async (db) => {
    const found = await findFor(db, c.env, await askerOf(c, db), c.req.param('number'));
    const isPacked = found && ['packed', 'shipped', 'delivered'].includes(found.order.status);
    return (
      (isPacked && (await openPackingPhoto(db, c.env, found.order.id, wanted))) || problem(c, 404, 'notFound')
    );
  });
});

/* Cash on delivery */

/** Only with the link from the email, because that shows the email arrives and someone wants this. */
checkout.post('/orders/:number/confirm', (c) =>
  change(c, c.req.param('number'), async (db, { order, byLink }) => {
    if (!byLink) return problem(c, 403, 'orderLink');
    await confirmCash(db, order.id);
    sendNow(c, confirmationKey(order.id, false));
    return;
  }),
);

checkout.post('/orders/:number/online', (c) =>
  change(c, c.req.param('number'), async (db, { order }) => {
    const razorpay = razorpayFrom(c.env);
    if (!razorpay || !(await switchToOnline(db, razorpay, order))) return problem(c, 502, 'paymentOff');
    return;
  }),
);

checkout.post('/orders/:number/email', (c) =>
  change(c, c.req.param('number'), async (db, { order }) => {
    if (order.status !== 'awaiting_confirmation') return;
    const { allowed } = await useLimit(db, `order-email:${order.id}`, emailsAgain.max, emailsAgain.minutes);
    if (!allowed) return problem(c, 429, 'emailAgain');
    await addCashEmail(db, order.id, false);
    sendNow(c, cashEmailKey(order.id, false));
    return;
  }),
);
