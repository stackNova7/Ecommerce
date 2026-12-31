import { desc, eq, sql, type SQL } from 'drizzle-orm';
import type { Coupon } from '../../domain/coupon.ts';
import { dayEnds, dayStarts, type CouponInput } from '../../domain/coupon-input.ts';
import type { Db } from '../client.ts';
import { coupons, couponUses, users } from '../schema.ts';

export type StoredCoupon = Coupon & { id: string };

async function read(db: Db, where: SQL | undefined, userId: string | null): Promise<StoredCoupon[]> {
  const rows = await db
    .select({
      id: coupons.id,
      code: coupons.code,
      kind: coupons.kind,
      value: coupons.value,
      minimumPaise: coupons.minimumPaise,
      capPaise: coupons.capPaise,
      startsAt: coupons.startsAt,
      endsAt: coupons.endsAt,
      maxUses: coupons.maxUses,
      maxPerPerson: coupons.maxPerPerson,
      isActive: coupons.isActive,
      uses: sql<number>`(select count(*)::int from ${couponUses} u where u.coupon_id = coupons.id)`,
      // Someone who once ordered as a guest with the same email counts as the same person.
      usesByPerson: userId
        ? sql<number>`(select count(*)::int from ${couponUses} u where u.coupon_id = coupons.id and
            (u.user_id = ${userId} or u.email = (select email from ${users} where id = ${userId})))`
        : sql<null>`null`,
    })
    .from(coupons)
    .where(where)
    .orderBy(desc(coupons.createdAt), coupons.code);
  return rows.map((row) => ({
    ...row,
    startsAt: row.startsAt.getTime(),
    endsAt: row.endsAt?.getTime() ?? null,
  }));
}

export const listCoupons = (db: Db) => read(db, undefined, null);

export const findCoupon = async (db: Db, code: string, userId: string | null) =>
  (await read(db, eq(coupons.code, code), userId))[0] ?? null;

export const readCartCoupon = async (db: Db, id: string, userId: string | null) =>
  (await read(db, eq(coupons.id, id), userId))[0] ?? null;

const fields = ({ firstDay, lastDay, ...input }: CouponInput) => ({
  ...input,
  startsAt: dayStarts(firstDay),
  endsAt: lastDay ? dayEnds(lastDay) : null,
});

/** Null when another coupon already has this code. */
export async function addCoupon(db: Db, code: string, input: CouponInput): Promise<string | null> {
  const [added] = await db
    .insert(coupons)
    .values({ code, ...fields(input) })
    .onConflictDoNothing({ target: coupons.code })
    .returning({ id: coupons.id });
  return added?.id ?? null;
}

/** The code itself never changes, because shoppers already have it. */
export async function changeCoupon(db: Db, id: string, input: CouponInput): Promise<boolean> {
  const changed = await db.update(coupons).set(fields(input)).where(eq(coupons.id, id));
  return Boolean(changed.rowCount);
}
