import { sql } from 'drizzle-orm';
import type { Options } from '../../domain/options.ts';
import type { Period } from '../../domain/report.ts';
import type { ReturnReason } from '../../domain/returns.ts';
import type { Db } from '../client.ts';
import { mostTries } from './jobs.ts';

export type Sales = {
  /** Orders that were confirmed in the period and are not cancelled. */
  orders: number;
  cash: number;
  soldPaise: number;
  /** Of these orders, for what came back. It may have been sent back after the period. */
  backPaise: number;
  /** Confirmed in the period and ended without a sale. */
  cancelled: number;
  cameBack: number;
};
export type Report = Sales & {
  /** One for each day or month of the period. */
  columns: { name: string; orders: number; paise: number }[];
  best: { slug: string; name: string; pieces: number; back: number; paise: number }[];
  returns: { reason: ReturnReason; count: number; pieces: number }[];
  failed: { error: string; tries: number; paidAfter: number }[];
};

/**
 * What was sold in a period. An order belongs to the day it was confirmed, which is the day of its
 * first invoice, and everything about it is counted there, so the numbers add up.
 */
export async function readReport(db: Db, { from, by, columns }: Period): Promise<Report> {
  const pattern = by === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM';
  const sold = sql`confirmed as (
      select o.id, o.status, o.method, o.total_paise,
        to_char(i.issued_at at time zone 'Asia/Kolkata', ${pattern}::text) as day
      from orders o
        join (select order_id, min(issued_at) as issued_at from invoices group by order_id) i on i.order_id = o.id
      where i.issued_at >= ${from}),
    sold as (select * from confirmed where status not in ('cancelled', 'came_back'))`;

  const sums = await db.execute<Sales>(sql`with ${sold}
    select count(*)::int as orders, count(*) filter (where method = 'cash')::int as cash,
      coalesce(sum(total_paise), 0)::float8 as "soldPaise",
      (select coalesce(sum(r.amount_paise), 0)::float8 from refunds r join sold on sold.id = r.order_id
        where r.reason = 'returned') as "backPaise",
      (select count(*)::int from confirmed where status = 'cancelled') as cancelled,
      (select count(*)::int from confirmed where status = 'came_back') as "cameBack"
    from sold`);
  const days = await db.execute<{ day: string; orders: number; paise: number }>(sql`with ${sold}
    select day, count(*)::int as orders, sum(total_paise)::float8 as paise from sold group by day`);
  const best = await db.execute<Report['best'][number]>(sql`with ${sold}
    select p.slug, p.name_en as name, sum(i.quantity)::int as pieces,
      coalesce(sum(b.pieces), 0)::int as back,
      sum(i.price_paise::bigint * i.quantity - i.discount_paise)::float8 as paise
    from sold join order_items i on i.order_id = sold.id
      join variants v on v.id = i.variant_id join products p on p.id = v.product_id
      left join lateral (
        select sum(ri.quantity) as pieces from returns r join return_items ri on ri.return_id = r.id
        where r.order_id = sold.id and ri.variant_id = i.variant_id and r.status in ('refund_due', 'refunded')
          and ri.condition <> 'refused') b on true
    group by p.id order by pieces desc, paise desc, p.name_en limit 10`);
  const returns = await db.execute<Report['returns'][number]>(sql`
    select r.reason, count(distinct r.id)::int as count, sum(i.quantity)::int as pieces
    from returns r join return_items i on i.return_id = r.id
    where r.created_at >= ${from} group by r.reason order by count desc, r.reason`);
  const failed = await db.execute<Report['failed'][number]>(sql`
    select coalesce(p.error, '') as error, count(*)::int as tries,
      count(distinct p.order_id) filter (where exists (
        select from payments later where later.order_id = p.order_id and later.status = 'paid'))::int as "paidAfter"
    from payments p where p.status = 'failed' and p.created_at >= ${from}
    group by 1 order by tries desc, 1 limit 10`);

  const byDay = new Map(days.rows.map((row) => [row.day, row]));
  return {
    ...sums.rows[0]!,
    columns: columns.map((name) => {
      const { orders = 0, paise = 0 } = byDay.get(name) ?? {};
      return { name, orders, paise };
    }),
    best: best.rows,
    returns: returns.rows,
    failed: failed.rows,
  };
}

/* What needs the owner now, whatever the period */

export type LowStock = { productId: string; name: string; sku: string; options: Options; left: number };
export async function listLowStock(db: Db, most = 30): Promise<LowStock[]> {
  const { rows } = await db.execute<LowStock>(sql`
    select p.id as "productId", p.name_en as name, v.sku, v.options, (s.on_hand - s.reserved)::int as left
    from stock s join variants v on v.id = s.variant_id join products p on p.id = v.product_id
    where v.is_active and p.status = 'live' and s.on_hand - s.reserved <= s.low_at
    order by s.on_hand - s.reserved, p.name_en, v.position limit ${most}`);
  return rows;
}

export type StuckJob = { id: string; type: string; lastError: string | null; since: number; about: string };
/** Work the store has given up on. Only the subject of an email is shown, never its text. */
export async function listStuckJobs(db: Db): Promise<StuckJob[]> {
  const { rows } = await db.execute<StuckJob>(sql`
    select id, type, last_error as "lastError", (extract(epoch from created_at) * 1000)::float8 as since,
      coalesce(content->>'subject', (select number from orders where id::text = content->>'orderId'),
        (select number from complaints where id::text = content->>'complaintId'),
        (select o.number from returns r join orders o on o.id = r.order_id where r.id::text = content->>'returnId'),
        (select o.number from refunds r join orders o on o.id = r.order_id where r.id::text = content->>'refundId'),
        '') as about
    from jobs where attempts >= ${mostTries} order by created_at desc limit 50`);
  return rows;
}

/** Answers with the key of the work, or null when it is not waiting for the owner any more. */
export async function tryAgain(db: Db, id: string): Promise<string | null> {
  const { rows } = await db.execute<{ key: string }>(sql`
    update jobs set attempts = 0, run_at = now() where id = ${id} and attempts >= ${mostTries} returning key`);
  return rows[0]?.key ?? null;
}

export const isWaiting = async (db: Db, id: string): Promise<boolean> =>
  Boolean((await db.execute(sql`select from jobs where id = ${id}`)).rowCount);
