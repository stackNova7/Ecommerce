import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { Options } from '../../domain/options.ts';
import type { PayMethod } from '../../domain/order.ts';
import {
  isFault,
  paidFor,
  refundMethodFor,
  returnBy,
  returnGroupNames,
  returnGroups,
  returnProblem,
  type CheckInput,
  type Condition,
  type Returnable,
  type ReturnGroup,
  type ReturnInput,
  type ReturnReason,
  type ReturnStatus,
} from '../../domain/returns.ts';
import { t } from '../../i18n/index.ts';
import type { Db } from '../client.ts';
import { orders, refunds, returnEvents, returnItems, returns } from '../schema.ts';
import { issueCreditNote } from './invoices.ts';
import { addJob, tellOwners } from './jobs.ts';
import { lockOrder, lockStock, type Order } from './orders.ts';
import { readShipment } from './packing.ts';
import { moveReturn, oweForReturn, viewRefund, type OrderRefund } from './refunds.ts';

/* Asking for one */

/** What came back before, or is on its way, cannot be sent back again. What was refused can. */
const notTaken = sql`('rejected', 'sent_back')`;

/** What can still be sent back, and until when. Null before delivery and after the last day. */
export async function readReturnable(
  db: Db,
  order: Order,
  now = Date.now(),
): Promise<{ by: number; items: Returnable[] } | null> {
  const shipment = order.status === 'delivered' ? await readShipment(db, order.id) : null;
  const by = shipment?.deliveredAt ? returnBy(shipment.deliveredAt) : 0;
  if (now > by) return null;
  const { rows } = await db.execute<Returnable>(sql`
    select v.sku, not i.is_returnable as "onlyFaults",
      (i.quantity - coalesce((select sum(ri.quantity) from return_items ri join returns r on r.id = ri.return_id
        where r.order_id = i.order_id and ri.variant_id = i.variant_id and r.status not in ${notTaken}), 0))::int as left
    from order_items i join variants v on v.id = i.variant_id
    where i.order_id = ${order.id} order by i.position`);
  const items = rows.filter((item) => item.left > 0);
  return items.length ? { by, items } : null;
}

export type ReturnAsked = { kind: 'asked'; id: string } | { kind: 'tooLate' | 'tooMany' | 'onlyFaults' };

export async function askForReturn(
  db: Db,
  orderId: string,
  input: ReturnInput,
  now = Date.now(),
): Promise<ReturnAsked> {
  return db.transaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    const returnable = order && (await readReturnable(tx, order, now));
    if (!returnable) return { kind: 'tooLate' };
    const problem = returnProblem(input, returnable.items);
    if (problem) return { kind: problem };
    const { items, ...values } = input;
    const [made] = await tx
      .insert(returns)
      .values({ orderId, ...values })
      .returning({ id: returns.id });
    const id = made!.id;
    await tx.execute(sql`
      insert into return_items (return_id, variant_id, quantity)
      select ${id}, v.id, item.quantity
      from jsonb_to_recordset(${JSON.stringify(items)}::jsonb) as item(sku text, quantity int)
      join variants v on v.sku = item.sku`);
    await tx.insert(returnEvents).values({ returnId: id, status: 'requested' });
    const about = { number: order.number, reason: t(`return.reason.${input.reason}`) };
    await tellOwners(tx, `return:${id}`, t('owner.returnSubject', about), t('owner.returnText', about));
    return { kind: 'asked', id };
  });
}

/* Reading */

export type ReturnItem = {
  sku: string;
  name: string;
  options: Options;
  quantity: number;
  /** Empty until someone has looked at it. */
  condition: Condition | null;
  refundPaise: number;
};
export type Return = {
  id: string;
  reason: ReturnReason;
  note: string | null;
  /** The names of the customer's photos, where photos are kept. */
  photos: string[];
  status: ReturnStatus;
  answer: string | null;
  courier: string | null;
  trackingNumber: string | null;
  extrasPaise: number;
  items: ReturnItem[];
  events: { status: ReturnStatus; at: number; by: string | null }[];
  refund: OrderRefund | null;
  creditNote: string | null;
};

const milliseconds = (time: SQL) => sql`(extract(epoch from ${time}) * 1000)::float8`;

async function readWhere(db: Db, where: SQL): Promise<(Return & { orderId: string })[]> {
  const { rows } = await db.execute<Omit<Return, 'refund'> & { orderId: string }>(sql`
    select r.id, r.order_id as "orderId", r.reason, r.note, r.photos, r.status, r.answer, r.courier,
      r.tracking_number as "trackingNumber", r.extras_paise as "extrasPaise",
      (select json_agg(json_build_object('sku', v.sku, 'name', i.name, 'options', i.options,
          'quantity', ri.quantity, 'condition', ri.condition, 'refundPaise', ri.refund_paise) order by i.position)
        from return_items ri join variants v on v.id = ri.variant_id
        join order_items i on i.order_id = r.order_id and i.variant_id = ri.variant_id
        where ri.return_id = r.id) as items,
      (select json_agg(json_build_object('status', e.status, 'at', ${milliseconds(sql`e.created_at`)}, 'by', u.email)
          order by e.created_at, e.id)
        from return_events e left join users u on u.id = e.user_id where e.return_id = r.id) as events,
      (select c.number from credit_notes c where c.return_id = r.id) as "creditNote"
    from returns r where ${where} order by r.created_at desc`);
  if (!rows.length) return [];
  const money = await db
    .select()
    .from(refunds)
    .where(sql`${refunds.returnId} = any(${sql.param(rows.map((row) => row.id))}::uuid[])`);
  return rows.map((row) => {
    const refund = money.find((one) => one.returnId === row.id);
    return { ...row, refund: refund ? viewRefund(refund) : null };
  });
}

/** Newest first. */
export const readReturns = (db: Db, orderId: string) => readWhere(db, sql`r.order_id = ${orderId}`);
export const readReturn = async (db: Db, id: string) => (await readWhere(db, sql`r.id = ${id}`))[0] ?? null;

export type ReturnRow = {
  id: string;
  number: string;
  reason: ReturnReason;
  status: ReturnStatus;
  method: PayMethod;
  name: string;
  firstItem: string;
  count: number;
  askedAt: number;
  /** When the refund has to be sent, once it is certain that there is one. */
  dueAt: number | null;
};
/** What waits longest comes first, and what is over comes newest first. */
export async function listReturns(db: Db, group: ReturnGroup, most = 100): Promise<ReturnRow[]> {
  const isDone = group === 'done';
  const { rows } = await db.execute<ReturnRow>(sql`
    select r.id, o.number, r.reason, r.status, o.method, o.address ->> 'name' as name,
      (select i.name from return_items ri join order_items i
        on i.order_id = r.order_id and i.variant_id = ri.variant_id
        where ri.return_id = r.id order by i.position limit 1) as "firstItem",
      (select sum(ri.quantity)::int from return_items ri where ri.return_id = r.id) as count,
      ${milliseconds(sql`r.created_at`)} as "askedAt",
      (select ${milliseconds(sql`f.due_at`)} from refunds f where f.return_id = r.id and f.status = 'waiting') as "dueAt"
    from returns r join ${orders} o on o.id = r.order_id
    where r.status = any(${sql.param([...returnGroups[group]])}::text[])
    order by ${isDone ? sql`r.updated_at desc` : sql`r.created_at`} limit ${most}`);
  return rows;
}

export async function countReturns(db: Db): Promise<Record<ReturnGroup, number>> {
  const { rows } = await db.execute<{ status: ReturnStatus; count: number }>(
    sql`select status, count(*)::int as count from returns group by status`,
  );
  const count = (group: ReturnGroup) =>
    rows
      .filter((row) => (returnGroups[group] as readonly ReturnStatus[]).includes(row.status))
      .reduce((sum, row) => sum + row.count, 0);
  return Object.fromEntries(returnGroupNames.map((group) => [group, count(group)])) as Record<
    ReturnGroup,
    number
  >;
}

/* What staff do with it */

/** The name of the work, so that the email can go out at once. */
export const returnEmailKey = (id: string, status: ReturnStatus) => `return-${status}:${id}`;

/** False when the return has moved on since the page was opened. */
const withReturn = (
  db: Db,
  id: string,
  statuses: readonly ReturnStatus[],
  work: (tx: Db, one: typeof returns.$inferSelect, order: Order) => Promise<ReturnStatus>,
): Promise<boolean> =>
  db.transaction(async (tx) => {
    const [found] = await tx.select({ orderId: returns.orderId }).from(returns).where(eq(returns.id, id));
    // The order first, as everywhere, so that nobody waits for each other.
    const order = found && (await lockOrder(tx, found.orderId));
    const [one] = await tx.select().from(returns).where(eq(returns.id, id)).for('update');
    if (!order || !one || !statuses.includes(one.status)) return false;
    const status = await work(tx, one, order);
    await addJob(tx, returnEmailKey(id, status), { type: 'return_email', content: { returnId: id, status } });
    return true;
  });

export const approveReturn = (db: Db, id: string, answer: string | null, userId: string) =>
  withReturn(db, id, ['requested'], async (tx, one) => {
    await moveReturn(tx, one, 'approved', { answer }, userId);
    return 'approved';
  });

/** Also for one that was approved and never arrived. */
export const rejectReturn = (db: Db, id: string, answer: string, userId: string) =>
  withReturn(db, id, ['requested', 'approved'], async (tx, one) => {
    await moveReturn(tx, one, 'rejected', { answer }, userId);
    return 'rejected';
  });

export const markPickedUp = (
  db: Db,
  id: string,
  by: { courier: string; trackingNumber: string | null },
  userId: string,
) =>
  withReturn(db, id, ['approved'], async (tx, one) => {
    await moveReturn(tx, one, 'picked_up', by, userId);
    return 'picked_up';
  });

export const markArrived = (db: Db, id: string, userId: string) =>
  withReturn(db, id, ['approved', 'picked_up'], async (tx, one) => {
    await moveReturn(tx, one, 'checking', {}, userId);
    return 'checking';
  });

type CheckedLine = {
  variantId: string;
  sku: string;
  name: string;
  options: Options;
  pricePaise: number;
  quantity: number;
  discountPaise: number;
  /** How many pieces of it come back now, and how many were paid back earlier. */
  count: number;
  before: number;
};

/**
 * Somebody has looked at what came back. Works out the refund, puts good pieces back on sale and
 * writes the credit note, all in one step. False also when not every item was looked at.
 */
export const checkReturn = (db: Db, id: string, input: CheckInput, userId: string, now = Date.now()) =>
  withReturn(db, id, ['checking'], async (tx, one, order) => {
    const { rows } = await tx.execute<CheckedLine>(sql`
      select ri.variant_id as "variantId", v.sku, i.name, i.options, i.price_paise as "pricePaise",
        i.quantity::int, i.discount_paise as "discountPaise", ri.quantity::int as count,
        (select coalesce(sum(b.quantity), 0)::int from return_items b join returns br on br.id = b.return_id
          where br.order_id = ${order.id} and b.variant_id = ri.variant_id and b.return_id <> ri.return_id
            and b.condition in ('good', 'damaged')) as before
      from return_items ri join variants v on v.id = ri.variant_id
      join order_items i on i.order_id = ${order.id} and i.variant_id = ri.variant_id
      where ri.return_id = ${id} order by i.position`);
    const lines = rows.map((line) => {
      const condition = input.items.find((item) => item.sku === line.sku)?.condition;
      if (!condition) throw new Error('Every item needs a condition');
      const refundPaise = condition === 'refused' ? 0 : paidFor(line, line.count, line.before);
      return { ...line, condition, refundPaise };
    });
    for (const { variantId, condition, refundPaise } of lines) {
      await tx
        .update(returnItems)
        .set({ condition, refundPaise })
        .where(and(eq(returnItems.returnId, id), eq(returnItems.variantId, variantId)));
    }
    const taken = lines.filter((line) => line.condition !== 'refused');
    const { answer } = input;
    if (!taken.length) {
      await moveReturn(tx, one, 'sent_back', { answer }, userId);
      return 'sent_back';
    }

    await lockStock(tx, sql`select variant_id from return_items where return_id = ${id}`);
    await tx.execute(sql`
      update stock s set on_hand = s.on_hand + i.quantity, updated_at = now()
      from return_items i where i.return_id = ${id} and i.variant_id = s.variant_id and i.condition = 'good'`);
    await tx.execute(sql`
      insert into stock_movements (variant_id, change, reason, order_id, user_id)
      select variant_id, quantity, 'returned', ${order.id}::uuid, ${userId}::uuid from return_items
        where return_id = ${id} and condition in ('good', 'damaged')
      union all select variant_id, -quantity, 'damaged', ${order.id}::uuid, ${userId}::uuid from return_items
        where return_id = ${id} and condition = 'damaged'`);

    // The way there is paid back once, however many parts of the order come back.
    const earlier = await tx.$count(returns, and(eq(returns.orderId, order.id), sql`extras_paise > 0`));
    const extrasPaise = isFault(one.reason) && !earlier ? order.deliveryPaise + order.cashFeePaise : 0;
    const totalPaise = extrasPaise + taken.reduce((sum, line) => sum + line.refundPaise, 0);
    const to = totalPaise ? 'refund_due' : 'refunded';
    await moveReturn(tx, one, to, { answer, extrasPaise }, userId);
    if (totalPaise) {
      const method = refundMethodFor(order.method);
      await oweForReturn(tx, { orderId: order.id, returnId: id, method, amountPaise: totalPaise }, now);
    }
    const noted = taken.map(({ sku, name, options, count, refundPaise }) => ({
      sku,
      name,
      options,
      quantity: count,
      paidPaise: refundPaise,
    }));
    await issueCreditNote(tx, order.id, id, { lines: noted, extrasPaise, totalPaise }, now);
    return to;
  });
