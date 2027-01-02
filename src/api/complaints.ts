import { Hono } from 'hono';
import { withDb } from '../db/client.ts';
import { complaintEmailKey, makeComplaint, readMyComplaint, writeAgain } from '../db/queries/complaints.ts';
import { useLimit } from '../db/queries/limits.ts';
import { findOrder } from '../db/queries/orders.ts';
import { ComplaintInput, ComplaintMessage } from '../domain/complaint.ts';
import { fieldProblems } from '../domain/fields.ts';
import { problem } from './errors.ts';
import { body } from './input.ts';
import { sendNow } from './send-now.ts';
import { signedIn } from './shopper.ts';
import type { ApiEnv } from './types.ts';

/* Complaints need a sign-in, so the copy and the answers go to an email that is really theirs. */

export const complaints = new Hono<ApiEnv>();
const day = 24 * 60;

complaints.post('/', signedIn, async (c) => {
  const input = ComplaintInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  const { topic, text, order: number } = input.data;
  const { id, email } = c.var.viewer;
  return withDb(c.env.DB, async (db) => {
    const order = number && (await findOrder(db, { userId: id, email }, number));
    if (number && !order) return problem(c, 404, 'notFound');
    const { allowed } = await useLimit(db, `complaints:${id}`, 5, day);
    if (!allowed) return problem(c, 429, 'tooManyMessages');
    const complaint = { topic, text, orderId: order ? order.id : null };
    const made = await makeComplaint(db, { id, email }, complaint, c.env.SITE_URL);
    if (made.isNew) sendNow(c, complaintEmailKey(made.messageId));
    return c.json({ number: made.number });
  });
});

complaints.post('/:number/messages', signedIn, async (c) => {
  const input = ComplaintMessage.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  const { viewer } = c.var;
  const number = c.req.param('number');
  return withDb(c.env.DB, async (db) => {
    const one = await readMyComplaint(db, viewer, number);
    if (!one) return problem(c, 404, 'notFound');
    const { allowed } = await useLimit(db, `complaint-messages:${viewer.id}`, 20, day);
    if (!allowed) return problem(c, 429, 'tooManyMessages');
    if (!(await writeAgain(db, viewer, one.id, input.data, c.env.SITE_URL))) {
      return problem(c, 409, 'complaintChanged');
    }
    return c.json({ one: await readMyComplaint(db, viewer, number) });
  });
});
