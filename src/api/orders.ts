import { Hono, type Context } from 'hono';
import { withDb, type Db } from '../db/client.ts';
import { useLimit } from '../db/queries/limits.ts';
import {
  addCashEmail,
  cancelledKey,
  cancelOrder,
  cashEmailKey,
  confirmationKey,
  confirmCash,
  readOrder,
  setCheck,
  type Visitor,
} from '../db/queries/orders.ts';
import { findPackingPhoto } from '../db/queries/packing.ts';
import { askForReturn, readReturnable, readReturns } from '../db/queries/returns.ts';
import { saveUpi } from '../db/queries/refunds.ts';
import { PaymentResult } from '../domain/checkout-input.ts';
import { fieldProblems } from '../domain/fields.ts';
import type { OrderStatus } from '../domain/order.ts';
import { returnDays, ReturnInput, UpiInput } from '../domain/returns.ts';
import { lock } from '../services/locked-text.ts';
import { findFor, openOrder, viewOrder, type Asker, type Found } from '../services/order-page.ts';
import { checkOrder, switchToOnline } from '../services/payments.ts';
import { openPrivatePhoto, planUpload } from '../services/photos.ts';
import { isPaidResult, razorpayFrom } from '../services/razorpay.ts';
import { keepOnLaptop } from './admin.ts';
import { problem } from './errors.ts';
import { body, idOf } from './input.ts';
import { sendNow } from './send-now.ts';
import type { ApiEnv } from './types.ts';
import { linkFrom, visitorFrom } from './visitor.ts';

/** The email goes to an address somebody typed, so it cannot be sent again and again. */
const emailsAgain = { max: 3, minutes: 7 * 24 * 60 };
const newPhotos = { max: 20, minutes: 24 * 60 };

/** What the customer does with an order after placing it. */
export const orders = new Hono<ApiEnv>();

export async function askerOf(c: Context<ApiEnv>, db: Db): Promise<Asker> {
  const { holder, viewer } = await visitorFrom(c, db);
  const visitor = viewer ? { userId: viewer.id, email: viewer.email } : (holder as Visitor | null);
  return { visitor, link: linkFrom(c.req.raw.headers) };
}

orders.get('/orders/:number', (c) =>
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
orders.post('/orders/:number/payment', async (c) => {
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
orders.get('/orders/:number/photos/:id', async (c) => {
  const wanted = idOf(c);
  return openPhoto(c, async (db, { order }) =>
    wanted && isPacked(order.status) ? findPackingPhoto(db, order.id, wanted) : null,
  );
});
const isPacked = (status: OrderStatus) => ['packed', 'shipped', 'delivered', 'came_back'].includes(status);

/** Opens the photo that `find` names, when whoever asks may see the order. */
const openPhoto = (
  c: Context<ApiEnv>,
  find: (db: Db, found: Found) => Promise<string | null | undefined>,
): Promise<Response> =>
  withDb(c.env.DB, async (db) => {
    const found = await findFor(db, c.env, await askerOf(c, db), c.req.param('number')!);
    const source = found && (await find(db, found));
    return (source && (await openPrivatePhoto(db, c.env, source))) || problem(c, 404, 'notFound');
  });

/* Cash on delivery */

/** Only with the link from the email, because that shows the email arrives and someone wants this. */
orders.post('/orders/:number/confirm', (c) =>
  change(c, c.req.param('number'), async (db, { order, byLink }) => {
    if (!byLink) return problem(c, 403, 'orderLink');
    await confirmCash(db, order.id);
    sendNow(c, confirmationKey(order.id, false));
    return;
  }),
);

orders.post('/orders/:number/online', (c) =>
  change(c, c.req.param('number'), async (db, { order }) => {
    const razorpay = razorpayFrom(c.env);
    if (!razorpay || !(await switchToOnline(db, razorpay, order))) return problem(c, 502, 'paymentOff');
    return;
  }),
);

orders.post('/orders/:number/email', (c) =>
  change(c, c.req.param('number'), async (db, { order }) => {
    if (order.status !== 'awaiting_confirmation') return;
    const { allowed } = await useLimit(db, `order-email:${order.id}`, emailsAgain.max, emailsAgain.minutes);
    if (!allowed) return problem(c, 429, 'emailAgain');
    await addCashEmail(db, order.id, false);
    sendNow(c, cashEmailKey(order.id, false));
    return;
  }),
);

/* Cancelling and sending back */

orders.post('/orders/:number/cancel', (c) =>
  change(c, c.req.param('number'), async (db, { order }) => {
    if (!(await cancelOrder(db, order.id))) return problem(c, 409, 'cancelTooLate');
    sendNow(c, cancelledKey(order.id));
    return;
  }),
);

orders.post('/orders/:number/returns', async (c) => {
  const input = ReturnInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return change(c, c.req.param('number'), async (db, { order }) => {
    const result = await askForReturn(db, order.id, input.data);
    switch (result.kind) {
      case 'tooLate':
        return problem(c, 409, 'returnTooLate', { days: returnDays });
      case 'tooMany':
        return problem(c, 409, 'returnTooMany');
      case 'onlyFaults':
        return problem(c, 409, 'returnOnlyFaults');
      case 'asked':
        return;
    }
  });
});

/** Where the money goes when the order was paid in cash. It can be corrected until it is sent. */
orders.put('/orders/:number/returns/:id/upi', async (c) => {
  const input = UpiInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  const wanted = idOf(c);
  return change(c, c.req.param('number'), async (db, { order }) => {
    const one = (await readReturns(db, order.id)).find((each) => each.id === wanted);
    if (!one) return problem(c, 404, 'notFound');
    const locked = await lock(input.data.upi, c.env.AUTH_SECRET, one.id);
    if (!(await saveUpi(db, one.id, locked))) return problem(c, 409, 'refundChanged');
    return;
  });
});

/** Says where a photo of something damaged goes. */
orders.post('/orders/:number/returns/photos', (c) =>
  withDb(c.env.DB, async (db) => {
    const number = c.req.param('number');
    const found = await findFor(db, c.env, await askerOf(c, db), number);
    if (!found || !(await readReturnable(db, found.order))) return problem(c, 404, 'notFound');
    const { allowed } = await useLimit(
      db,
      `return-photos:${found.order.id}`,
      newPhotos.max,
      newPhotos.minutes,
    );
    if (!allowed) return problem(c, 429, 'tooManyPhotos');
    const plan = await planUpload(c.env, `/api/orders/${number}/returns/photos/laptop`, {
      folder: 'returns',
    });
    return plan ? c.json(plan) : problem(c, 503, 'photosOff');
  }),
);
orders.post('/orders/:number/returns/photos/laptop', (c) => keepOnLaptop(c, 'returns'));

orders.get('/orders/:number/returns/:id/photos/:index{\\d}', async (c) => {
  const wanted = idOf(c);
  return openPhoto(c, async (db, { order }) => {
    const one = (await readReturns(db, order.id)).find((each) => each.id === wanted);
    return one?.photos[Number(c.req.param('index'))];
  });
});
