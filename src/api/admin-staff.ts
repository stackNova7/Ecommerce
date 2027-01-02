import { Hono, type Context } from 'hono';
import { withDb } from '../db/client.ts';
import { listStaff, removeStaff, saveStaff, staffEmailKey, type StaffResult } from '../db/queries/staff.ts';
import { fieldProblems } from '../domain/fields.ts';
import { StaffInput } from '../domain/staff.ts';
import { ownerJustNow } from './admin.ts';
import { problem } from './errors.ts';
import { body, idOf } from './input.ts';
import { sendNow } from './send-now.ts';
import type { ApiEnv } from './types.ts';

export const adminStaff = new Hono<ApiEnv>();

const answerTo = async (c: Context<ApiEnv>, result: StaffResult) => {
  if (result === 'self') return problem(c, 409, 'staffSelf');
  if (result === 'refused') return problem(c, 403, 'staffOnly');
  return c.json({ staff: await withDb(c.env.DB, listStaff) });
};

adminStaff.put('/staff', ownerJustNow(), async (c) => {
  const input = StaffInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  const { id, result } = await withDb(c.env.DB, (db) =>
    saveStaff(db, c.var.viewer.id, input.data, `${c.env.SITE_URL}/admin/orders`),
  );
  if (result === 'saved') sendNow(c, staffEmailKey(id, input.data.role));
  return answerTo(c, result);
});

adminStaff.delete('/staff/:id', ownerJustNow(), async (c) => {
  const wanted = idOf(c);
  if (!wanted) return problem(c, 404, 'notFound');
  return answerTo(c, await withDb(c.env.DB, (db) => removeStaff(db, c.var.viewer.id, wanted)));
});
