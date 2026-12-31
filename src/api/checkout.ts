import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { withDb } from '../db/client.ts';
import { saveAddress } from '../db/queries/addresses.ts';
import { useLimit } from '../db/queries/limits.ts';
import { findOrder, placeOrder, setCheck, type Visitor } from '../db/queries/orders.ts';
import { CheckoutInput, PaymentResult } from '../domain/checkout-input.ts';
import { couponText } from '../domain/coupon.ts';
import { fieldProblems } from '../domain/fields.ts';
import { orderNumber } from '../domain/order.ts';
import { t } from '../i18n/index.ts';
import { isPerson } from '../services/person-check.ts';
import { checkOrder, openOrder, paymentWindow, startPayment, viewOrder } from '../services/payments.ts';
import { isPaidResult, razorpayFrom } from '../services/razorpay.ts';
import { problem } from './errors.ts';
import { body, Email, visitorAddress } from './input.ts';
import type { ApiEnv } from './types.ts';
import { visitorFrom } from './visitor.ts';

/** Every order keeps pieces from others for a while, so nobody may place them by the hundred. */
const newOrders = { max: 40, minutes: 60 };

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

    const ip = visitorAddress(c);
    const limit = await useLimit(db, `order:ip:${ip}`, newOrders.max, newOrders.minutes);
    if (!limit.allowed) return problem(c, 429, 'tooMany', { minutes: limit.retryMinutes });
    const { TURNSTILE_SECRET } = c.env;
    if (TURNSTILE_SECRET && !(await isPerson(TURNSTILE_SECRET, input.data.person, ip))) {
      return problem(c, 403, 'robot');
    }

    const { key, address, totalPaise } = input.data;
    const result = await placeOrder(db, holder, { key, email, address, totalPaise });
    switch (result.kind) {
      case 'empty':
        return problem(c, 409, 'cartEmpty');
      case 'expired':
        return problem(c, 409, 'orderExpired');
      case 'too_small':
        return problem(c, 409, 'orderTooSmall');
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
    const order = await startPayment(db, razorpay, result.order);
    if (!order) return problem(c, 502, 'paymentOff');
    return c.json({ number: order.number, payment: paymentWindow(razorpay, order) });
  });
});

const visitorOf = async (c: Context<ApiEnv>, db: Parameters<typeof visitorFrom>[1]) => {
  const { holder, viewer } = await visitorFrom(c, db);
  return (viewer ? { userId: viewer.id, email: viewer.email } : holder) as Visitor | null;
};

checkout.get('/orders/:number', (c) =>
  withDb(c.env.DB, async (db) => {
    const order = await openOrder(db, c.env, await visitorOf(c, db), c.req.param('number'));
    return order ? c.json({ order }) : problem(c, 404, 'notFound');
  }),
);

/** What Razorpay's window gave the browser after paying. */
checkout.post('/orders/:number/payment', async (c) => {
  const razorpay = razorpayFrom(c.env);
  const result = PaymentResult.safeParse(await body(c));
  const number = c.req.param('number');
  if (!result.success || !razorpay) return problem(c, 400, 'request');

  return withDb(c.env.DB, async (db) => {
    const visitor = await visitorOf(c, db);
    const order = visitor && orderNumber.test(number) ? await findOrder(db, visitor, number) : null;
    if (!order?.razorpayOrderId) return problem(c, 404, 'notFound');
    // Our own record says which order this is, so a payment for a cheaper order cannot be used here.
    if (!(await isPaidResult(razorpay, order.razorpayOrderId, result.data))) {
      return problem(c, 400, 'paymentNotProven');
    }
    await checkOrder(db, razorpay, order);
    const after = (await findOrder(db, visitor!, number))!;
    if (after.status === 'awaiting_payment') {
      // The bank said yes and Razorpay is still collecting the money, which takes seconds.
      await setCheck(db, after.id, new Date(Date.now() + 15_000));
    }
    return c.json({ order: await viewOrder(db, c.env, after) });
  });
});
