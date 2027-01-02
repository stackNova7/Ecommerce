import { Hono } from 'hono';
import { z } from 'zod';
import { withDb } from '../db/client.ts';
import { saveAddress } from '../db/queries/addresses.ts';
import { useLimit } from '../db/queries/limits.ts';
import { cashEmailKey, confirmationKey, placeOrder } from '../db/queries/orders.ts';
import { CheckoutInput } from '../domain/checkout-input.ts';
import { couponText } from '../domain/coupon.ts';
import { fieldProblems } from '../domain/fields.ts';
import { mostUnconfirmed } from '../domain/order.ts';
import { t } from '../i18n/index.ts';
import { paymentWindow, startPayment } from '../services/payments.ts';
import { isPerson } from '../services/person-check.ts';
import { razorpayFrom } from '../services/razorpay.ts';
import { problem } from './errors.ts';
import { body, Email, visitorAddress } from './input.ts';
import { sendNow } from './send-now.ts';
import type { ApiEnv } from './types.ts';
import { visitorFrom } from './visitor.ts';

/** Every order keeps pieces from others for a while, so nobody may place them by the hundred. */
const newOrders = { max: 40, minutes: 60 };
/** Fewer in cash, because those keep them for days. */
const newCashOrders = { max: 10, minutes: 60 };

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
