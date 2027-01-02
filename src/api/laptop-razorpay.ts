import { and, asc, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { z } from 'zod';
import { withDb, type Db } from '../db/client.ts';
import { devRazorpay } from '../db/schema.ts';
import { razorpayFrom, type Razorpay } from '../services/razorpay.ts';
import { sign } from '../services/signature.ts';
import { body } from './input.ts';
import type { ApiEnv } from './types.ts';

/**
 * Stands in for Razorpay on a laptop and in tests, with the same addresses, fields and signatures
 * as in its documentation. The store talks to it exactly as it talks to the real one.
 */
type Env = ApiEnv & { Variables: { razorpay: Razorpay } };
export const laptopRazorpay = new Hono<Env>();

const refuse = (description: string) => ({
  error: { code: 'BAD_REQUEST_ERROR', description, source: 'business', step: 'payment_initiation' },
});
const id = (kind: 'order' | 'pay' | 'rfnd' | 'evt') =>
  `${kind}_${crypto.randomUUID().replaceAll('-', '').slice(0, 14)}`;
const seconds = () => Math.floor(Date.now() / 1000);

const read = async (db: Db, wanted: string) =>
  (await db.select().from(devRazorpay).where(eq(devRazorpay.id, wanted)))[0]?.content;

laptopRazorpay.use(
  defineMiddleware<Env>(async (c, next) => {
    const razorpay = razorpayFrom(c.env);
    if (c.env.APP_ENV !== 'local' || !razorpay?.isLaptop) return c.notFound();
    c.set('razorpay', razorpay);
    return next();
  }),
);
laptopRazorpay.use(
  '/v1/*',
  defineMiddleware<Env>(async (c, next) => {
    const { keyId, secret } = c.var.razorpay;
    const right = `Basic ${btoa(`${keyId}:${secret}`)}`;
    if (c.req.header('authorization') === right) return next();
    return c.json(refuse('Authentication failed'), 401);
  }),
);

const NewOrder = z.object({
  amount: z.number().int().min(100),
  currency: z.literal('INR'),
  receipt: z.string().max(40),
  notes: z.record(z.string(), z.string().max(256)),
  payment: z.object({
    capture: z.literal('automatic'),
    capture_options: z.object({
      automatic_expiry_period: z.number().int().min(12),
      manual_expiry_period: z.number().int().max(7200),
      refund_speed: z.literal('normal'),
    }),
  }),
});

laptopRazorpay.post('/v1/orders', async (c) => {
  const input = NewOrder.safeParse(await body(c));
  if (!input.success) return c.json(refuse('The order is not complete.'), 400);
  const { payment: _, ...order } = input.data;
  const content = { id: id('order'), entity: 'order', ...order, status: 'created', created_at: seconds() };
  await withDb(c.env.DB, (db) => db.insert(devRazorpay).values({ id: content.id, content }));
  return c.json(content);
});

laptopRazorpay.get('/v1/orders/:id/payments', (c) =>
  withDb(c.env.DB, async (db) => {
    const order = c.req.param('id');
    if (!(await read(db, order))) return c.json(refuse('The id provided does not exist'), 400);
    const rows = await db
      .select({ content: devRazorpay.content })
      .from(devRazorpay)
      .where(eq(devRazorpay.parent, order))
      .orderBy(asc(devRazorpay.createdAt));
    return c.json({ entity: 'collection', count: rows.length, items: rows.map((row) => row.content) });
  }),
);

laptopRazorpay.post('/v1/payments/:id/refund', async (c) => {
  const input = z.object({ amount: z.number().int().min(100), receipt: z.string() }).safeParse(await body(c));
  if (!input.success) return c.json(refuse('Amount cannot be blank.'), 400);
  const { amount, receipt } = input.data;
  return withDb(c.env.DB, async (db) => {
    const payment = await read(db, c.req.param('id'));
    if (payment?.['status'] !== 'captured') {
      return c.json(refuse('The payment status should be captured for action to be taken.'), 400);
    }
    const parent = String(payment['id']);
    const [earlier] = await db
      .select()
      .from(devRazorpay)
      .where(and(eq(devRazorpay.parent, parent), sql`${devRazorpay.content}->>'receipt' = ${receipt}`));
    if (earlier && c.req.header('x-refund-idempotency') === receipt) return c.json(earlier.content);
    if (earlier) return c.json(refuse('Duplicate receipt found for this refund request.'), 400);
    const { rows } = await db.execute<{ sent: number }>(sql`
      select coalesce(sum((content->>'amount')::int), 0)::int as sent from dev_razorpay
      where parent = ${parent} and content->>'status' <> 'failed'`);
    if (amount > Number(payment['amount']) - rows[0]!.sent) {
      return c.json(refuse('The refund amount provided is greater than amount captured.'), 400);
    }
    const content = {
      id: id('rfnd'),
      entity: 'refund',
      amount,
      payment_id: parent,
      receipt,
      status: 'pending',
      acquirer_data: { arn: null },
      created_at: seconds(),
    };
    await db.insert(devRazorpay).values({ id: content.id, parent, content });
    return c.json(content);
  });
});

/** The bank has it by the time somebody asks. */
laptopRazorpay.get('/v1/refunds/:id', (c) =>
  withDb(c.env.DB, async (db) => {
    const refund = await read(db, c.req.param('id'));
    if (!refund) return c.json(refuse('The id provided does not exist'), 400);
    if (refund['status'] !== 'pending') return c.json(refund);
    const arn = String(refund['created_at']).padStart(12, '0');
    return c.json({ ...refund, status: 'processed', acquirer_data: { arn } });
  }),
);

const Trying = z.object({ orderId: z.string(), succeeds: z.boolean(), notify: z.boolean().default(true) });

/** The buttons of the laptop's payment window. Razorpay's own window talks to its own servers. */
laptopRazorpay.post('/pay', async (c) => {
  const input = Trying.safeParse(await body(c));
  if (!input.success) return c.json(refuse('Which order?'), 400);
  const { orderId, succeeds, notify } = input.data;
  const { secret, notificationSecret } = c.var.razorpay;

  const payment = await withDb(c.env.DB, async (db) => {
    const order = await read(db, orderId);
    if (!order) return null;
    const content = {
      id: id('pay'),
      entity: 'payment',
      amount: order['amount'],
      currency: 'INR',
      status: succeeds ? 'captured' : 'failed',
      order_id: orderId,
      method: 'upi',
      captured: succeeds,
      email: 'not-kept@example.com',
      contact: '+919999999999',
      error_code: succeeds ? null : 'BAD_REQUEST_ERROR',
      error_description: succeeds ? null : 'Your payment was declined by the bank.',
      created_at: seconds(),
    };
    await db.insert(devRazorpay).values({ id: content.id, parent: orderId, content });
    return content;
  });
  if (!payment) return c.json(refuse('The id provided does not exist'), 400);

  if (notify) {
    const event = succeeds ? 'payment.captured' : 'payment.failed';
    const message = {
      entity: 'event',
      event,
      contains: ['payment'],
      payload: { payment: { entity: payment } },
    };
    const raw = JSON.stringify({ ...message, created_at: seconds() });
    const sent = fetch(new URL('/api/razorpay/notifications', c.env.SITE_URL), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-event-id': id('evt'),
        'x-razorpay-signature': await sign(raw, notificationSecret!),
      },
      body: raw,
    });
    c.executionCtx.waitUntil(sent.catch((error) => console.error('Notification not sent', String(error))));
  }
  return c.json({
    paid: succeeds,
    result: { paymentId: payment.id, signature: await sign(`${orderId}|${payment.id}`, secret) },
  });
});
