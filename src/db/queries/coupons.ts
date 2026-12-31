import { desc, eq, sql, type SQL } from 'drizzle-orm';
import type { Coupon } from '../../domain/coupon.ts';
import { dayEnds, dayStarts, type CouponInput } from '../../domain/coupon-input.ts';
import type { Db } from '../client.ts';
import { coupons, couponUses, users } from '../schema.ts';

export type StoredCoupon = Coupon & { id: string };

/** Whose uses to count. A guest is known by email only, and only from checkout on. */
export type Person = { userId: string | null; email?: string };

async function read(db: Db, where: SQL | undefined, person: Person | null): Promise<StoredCoupon[]> {
  const { userId = null, email = null } = person ?? {};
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
      usesByPerson:
        userId || email
          ? sql<number>`(select count(*)::int from ${couponUses} u where u.coupon_id = coupons.id and
            (u.user_id = ${userId}::uuid or u.email = ${email}::text
              or u.email = (select email from ${users} where id = ${userId}::uuid)))`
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

export const findCoupon = async (db: Db, code: string, person: Person) =>
  (await read(db, eq(coupons.code, code), person))[0] ?? null;

export const readCartCoupon = async (db: Db, id: string, person: Person) =>
  (await read(db, eq(coupons.id, id), person))[0] ?? null;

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
