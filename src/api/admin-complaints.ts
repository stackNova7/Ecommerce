import { Hono, type Context } from 'hono';
import { withDb } from '../db/client.ts';
import { answerComplaint, complaintEmailKey, readComplaint } from '../db/queries/complaints.ts';
import { ComplaintAnswer, ComplaintSeen } from '../domain/complaint.ts';
import { fieldProblems } from '../domain/fields.ts';
import { t } from '../i18n/index.ts';
import { staffOnly } from './admin.ts';
import { problem } from './errors.ts';
import { body } from './input.ts';
import { sendNow } from './send-now.ts';
import type { ApiEnv } from './types.ts';

export const adminComplaints = new Hono<ApiEnv>();
const handlers = staffOnly('owner', 'support');

const answer = (c: Context<ApiEnv>, input: ComplaintAnswer) =>
  withDb(c.env.DB, async (db) => {
    const number = c.req.param('number')!;
    const one = await readComplaint(db, { number });
    if (!one) return problem(c, 404, 'notFound');
    const messageId = await answerComplaint(db, one.id, input, c.var.viewer.id);
    if (!messageId) return problem(c, 409, 'complaintChanged');
    sendNow(c, complaintEmailKey(messageId));
    return c.json({ one: await readComplaint(db, { number }) });
  });

adminComplaints.post('/complaints/:number/answer', handlers, async (c) => {
  const input = ComplaintAnswer.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return answer(c, input.data);
});
/** For when the answer needs time: the customer at least knows that somebody has read it. */
adminComplaints.post('/complaints/:number/working', handlers, async (c) => {
  const input = ComplaintSeen.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'request');
  return answer(c, { text: t('complaints.workingText'), seen: input.data.seen, isLast: false });
});
