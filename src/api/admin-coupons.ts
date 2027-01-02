import { Hono } from 'hono';
import { z } from 'zod';
import { withDb } from '../db/client.ts';
import { aboutCoupon } from '../db/queries/about.ts';
import { logged } from '../db/queries/audit.ts';
import { addCoupon, changeCoupon, listCoupons } from '../db/queries/coupons.ts';
import { CouponCode, CouponInput } from '../domain/coupon-input.ts';
import { fieldProblems } from '../domain/fields.ts';
import { t } from '../i18n/index.ts';
import { staffOnly } from './admin.ts';
import { problem } from './errors.ts';
import { body, idOf } from './input.ts';
import type { ApiEnv } from './types.ts';

export const adminCoupons = new Hono<ApiEnv>();
const owner = staffOnly('owner');
const NewCode = z.object({ code: CouponCode });

adminCoupons.get('/coupons', owner, async (c) => c.json({ coupons: await withDb(c.env.DB, listCoupons) }));

adminCoupons.post('/coupons', owner, async (c) => {
  const sent = await body(c);
  const code = NewCode.safeParse(sent);
  const input = CouponInput.safeParse(sent);
  if (!code.success || !input.success) {
    const fields = {
      ...(code.success ? {} : fieldProblems(code.error)),
      ...(input.success ? {} : fieldProblems(input.error)),
    };
    return problem(c, 400, 'fields', {}, fields);
  }
  const id = await withDb(c.env.DB, (db) =>
    logged(
      db,
      c.var.viewer.id,
      'coupon',
      aboutCoupon,
      null,
      (tx) => addCoupon(tx, code.data.code, input.data),
      (added) => added,
    ),
  );
  return id ? c.json({ id }) : problem(c, 409, 'fields', {}, { code: t('input.codeTaken') });
});

adminCoupons.put('/coupons/:id', owner, async (c) => {
  const wanted = idOf(c);
  const input = CouponInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  const changed =
    wanted &&
    (await withDb(c.env.DB, (db) =>
      logged(
        db,
        c.var.viewer.id,
        'coupon',
        aboutCoupon,
        wanted,
        (tx) => changeCoupon(tx, wanted, input.data),
        (done) => (done ? wanted : null),
      ),
    ));
  return changed ? c.json({ id: wanted }) : problem(c, 404, 'notFound');
});
