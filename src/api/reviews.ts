import { Hono, type Context } from 'hono';
import { withDb, type Db } from '../db/client.ts';
import { aboutReview } from '../db/queries/about.ts';
import { logged } from '../db/queries/audit.ts';
import { useLimit } from '../db/queries/limits.ts';
import type { Order } from '../db/queries/orders.ts';
import {
  hideReview,
  readReviewable,
  readStaffReview,
  removeReview,
  replyTo,
  reviewEmailKey,
  saveReview,
  showReview,
} from '../db/queries/reviews.ts';
import { fieldProblems } from '../domain/fields.ts';
import { HideInput, ReplyInput, ReviewInput } from '../domain/review.ts';
import { findFor } from '../services/order-page.ts';
import { staffOnly } from './admin.ts';
import { problem } from './errors.ts';
import { body, idOf } from './input.ts';
import { askerOf } from './orders.ts';
import { sendNow } from './send-now.ts';
import type { ApiEnv } from './types.ts';

type C = Context<ApiEnv>;

/* Buyers. Whoever may open the order may say what its products are like. */

export const reviews = new Hono<ApiEnv>();
const path = '/orders/:number/reviews/:slug';

const write = (c: C, work: (db: Db, order: Order, slug: string) => Promise<boolean>): Promise<Response> =>
  withDb(c.env.DB, async (db) => {
    const found = await findFor(db, c.env, await askerOf(c, db), c.req.param('number')!);
    if (!found) return problem(c, 404, 'notFound');
    const { allowed } = await useLimit(db, `reviews:${found.order.id}`, 30, 24 * 60);
    if (!allowed) return problem(c, 429, 'tooManyMessages');
    if (!(await work(db, found.order, c.req.param('slug')!))) return problem(c, 404, 'notFound');
    return c.json({ items: await readReviewable(db, found.order) });
  });

reviews.put(path, async (c) => {
  const input = ReviewInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return write(c, (db, order, slug) => saveReview(db, order, slug, input.data));
});
reviews.delete(path, (c) =>
  write(c, async (db, order, slug) => {
    await removeReview(db, order.email, slug);
    return true;
  }),
);

/* Staff. Everyone who answers customers may reply, and only the owner may hide something. */

export const adminReviews = new Hono<ApiEnv>();

const change = (c: C, work: (db: Db, id: string) => Promise<unknown>): Promise<Response> =>
  withDb(c.env.DB, async (db) => {
    const wanted = idOf(c);
    if (!wanted || !(await readStaffReview(db, wanted))) return problem(c, 404, 'notFound');
    await logged(
      db,
      c.var.viewer.id,
      'review',
      aboutReview,
      wanted,
      (tx) => work(tx, wanted),
      () => wanted,
    );
    return c.json({ review: await readStaffReview(db, wanted) });
  });

adminReviews.post('/reviews/:id/reply', staffOnly('owner', 'support'), async (c) => {
  const input = ReplyInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return change(c, (db, id) => replyTo(db, id, input.data.reply));
});
adminReviews.post('/reviews/:id/hide', staffOnly('owner'), async (c) => {
  const input = HideInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return change(c, async (db, id) => {
    await hideReview(db, id, input.data.reason, c.env.SITE_URL);
    sendNow(c, reviewEmailKey(id));
  });
});
adminReviews.post('/reviews/:id/show', staffOnly('owner'), (c) => change(c, showReview));
