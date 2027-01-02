import { Hono, type Context } from 'hono';
import { withDb, type Db } from '../db/client.ts';
import {
  listRefunds,
  markPaidByUpi,
  queueRefund,
  readRefund,
  refundKey,
  refuseUpi,
  sentEmailKey,
} from '../db/queries/refunds.ts';
import {
  approveReturn,
  checkReturn,
  markArrived,
  markPickedUp,
  readReturn,
  rejectReturn,
  returnEmailKey,
} from '../db/queries/returns.ts';
import { fieldProblems } from '../domain/fields.ts';
import { AnswerInput, ApproveInput, CheckInput, PaidInput, PickupInput, upiLink } from '../domain/returns.ts';
import { t } from '../i18n/index.ts';
import { runJobs } from '../services/job-runner.ts';
import { unlock } from '../services/locked-text.ts';
import { openPrivatePhoto } from '../services/photos.ts';
import { viewStaffReturn } from '../services/returns-desk.ts';
import { ownerJustNow, staffOnly } from './admin.ts';
import { problem } from './errors.ts';
import { body, idOf } from './input.ts';
import { sendNow } from './send-now.ts';
import type { ApiEnv } from './types.ts';

export const adminReturns = new Hono<ApiEnv>();
const handlers = staffOnly('owner', 'support');
type C = Context<ApiEnv>;

/* Returns */

adminReturns.get('/returns/:id/photos/:index{\\d}', handlers, (c) =>
  withDb(c.env.DB, async (db) => {
    const wanted = idOf(c);
    const one = wanted && (await readReturn(db, wanted));
    const source = one && one.photos[Number(c.req.param('index'))];
    return (source && (await openPrivatePhoto(db, c.env, source))) || problem(c, 404, 'notFound');
  }),
);

/** Does one step, tells the customer about it, and answers with the return as it is then. */
const step = (c: C, work: (db: Db, id: string, userId: string) => Promise<boolean>): Promise<Response> =>
  withDb(c.env.DB, async (db) => {
    const wanted = idOf(c);
    if (!wanted || !(await readReturn(db, wanted))) return problem(c, 404, 'notFound');
    if (!(await work(db, wanted, c.var.viewer.id))) return problem(c, 409, 'returnChanged');
    const view = (await viewStaffReturn(db, wanted))!;
    sendNow(c, returnEmailKey(wanted, view.status));
    return c.json({ one: view });
  });

adminReturns.post('/returns/:id/approve', handlers, async (c) => {
  const input = ApproveInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return step(c, (db, id, userId) => approveReturn(db, id, input.data.answer, userId));
});
adminReturns.post('/returns/:id/reject', handlers, async (c) => {
  const input = AnswerInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return step(c, (db, id, userId) => rejectReturn(db, id, input.data.answer, userId));
});
adminReturns.post('/returns/:id/pickup', handlers, async (c) => {
  const input = PickupInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return step(c, (db, id, userId) => markPickedUp(db, id, input.data, userId));
});
adminReturns.post('/returns/:id/arrived', handlers, (c) => step(c, markArrived));
adminReturns.post('/returns/:id/check', handlers, async (c) => {
  const input = CheckInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return step(c, async (db, id, userId) => {
    const one = (await readReturn(db, id))!;
    const isWhole = one.items.every(({ sku }) => input.data.items.some((item) => item.sku === sku));
    return isWhole && checkReturn(db, id, input.data, userId);
  });
});

/* Refunds */

const readList = async (db: Db) => ({
  waiting: await listRefunds(db, false),
  sent: await listRefunds(db, true),
});
adminReturns.get('/refunds', staffOnly('owner'), (c) =>
  withDb(c.env.DB, async (db) => c.json(await readList(db))),
);

/** Razorpay is asked at once, and by the timed job when it does not answer. */
adminReturns.post('/refunds/:id/send', ownerJustNow(), (c) =>
  withDb(c.env.DB, async (db) => {
    const wanted = idOf(c);
    if (!wanted || !(await readRefund(db, wanted))) return problem(c, 404, 'notFound');
    if (!(await queueRefund(db, wanted))) return problem(c, 409, 'refundChanged');
    await runJobs(db, c.env, refundKey(wanted));
    return c.json(await readList(db));
  }),
);

/** Shown one at a time and only to the owner, who pays it in their own UPI app. */
adminReturns.post('/refunds/:id/open', ownerJustNow(), (c) =>
  withDb(c.env.DB, async (db) => {
    const wanted = idOf(c);
    const refund = wanted && (await readRefund(db, wanted));
    if (!refund) return problem(c, 404, 'notFound');
    if (refund.status !== 'waiting' || !refund.upi || !refund.returnId) {
      return problem(c, 409, 'refundChanged');
    }
    const upi = await unlock(refund.upi, c.env.AUTH_SECRET, refund.returnId);
    if (!upi) {
      // The store has a new secret since then, so only the customer can say it again.
      await refuseUpi(db, refund.id);
      return problem(c, 409, 'refundChanged');
    }
    return c.json({ upi, name: refund.name, link: upiLink({ ...refund, upi }) });
  }),
);

adminReturns.post('/refunds/:id/upi-refused', ownerJustNow(), (c) =>
  withDb(c.env.DB, async (db) => {
    const wanted = idOf(c);
    if (!wanted || !(await refuseUpi(db, wanted))) return problem(c, 409, 'refundChanged');
    return c.json(await readList(db));
  }),
);

adminReturns.post('/refunds/:id/paid', ownerJustNow(), async (c) => {
  const input = PaidInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return withDb(c.env.DB, async (db) => {
    const wanted = idOf(c);
    const refund = wanted && (await readRefund(db, wanted));
    if (!refund) return problem(c, 404, 'notFound');
    const result = await markPaidByUpi(db, refund, input.data.reference, c.var.viewer.id);
    if (result === 'changed') return problem(c, 409, 'refundChanged');
    if (result === 'used') {
      return problem(c, 409, 'fields', {}, { reference: t('input.upiReferenceUsed') });
    }
    sendNow(c, sentEmailKey(refund));
    return c.json(await readList(db));
  });
});
