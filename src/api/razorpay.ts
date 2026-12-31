import { Hono } from 'hono';
import { withDb } from '../db/client.ts';
import { runJobs } from '../services/job-runner.ts';
import { logError } from '../services/log.ts';
import { saveNotification } from '../services/payments.ts';
import { isNotification, razorpayFrom } from '../services/razorpay.ts';
import type { ApiEnv } from './types.ts';

/** Messages from Razorpay's own servers. They carry a signature instead of a sign-in. */
export const razorpayNotifications = new Hono<ApiEnv>();

razorpayNotifications.post('/notifications', async (c) => {
  const secret = razorpayFrom(c.env)?.notificationSecret;
  if (!secret) return c.json({ received: false }, 404);
  // Razorpay's messages are a few kilobytes. Nobody else gets to make the store read more.
  if (Number(c.req.header('content-length') ?? 0) > 200_000) return c.json({ received: false }, 413);
  const raw = await c.req.text();
  if (!(await isNotification(secret, raw, c.req.header('x-razorpay-signature') ?? ''))) {
    return c.json({ received: false }, 400);
  }
  const message = JSON.parse(raw) as unknown;
  const eventId = c.req.header('x-razorpay-event-id') ?? null;
  const key = await withDb(c.env.DB, (db) => saveNotification(db, eventId, message));
  if (key) {
    // Razorpay waits 5 seconds at most, so it gets its answer now. If this work fails, the timed
    // job does it.
    const work = withDb(c.env.DB, (db) => runJobs(db, c.env, key));
    c.executionCtx.waitUntil(work.catch((error) => logError('Notification not processed yet', error)));
  }
  return c.json({ received: true });
});
