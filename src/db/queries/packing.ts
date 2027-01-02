import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { OrderReason, OrderStatus, PayMethod } from '../../domain/order.ts';
import {
  dueAt,
  groupNames,
  mostPackingPhotos,
  orderGroups,
  photoKinds,
  type CameBackInput,
  type OrderGroup,
  type PhotoKind,
  type ShipmentInput,
} from '../../domain/packing.ts';
import type { Db } from '../client.ts';
import { couponUses, orders, packingPhotos, shipments, stock, stockMovements } from '../schema.ts';
import { cancelInvoice } from './invoices.ts';
import { addJob } from './jobs.ts';
import { giveAllBack } from './refunds.ts';
import { cancelledKey, findOrderByNumber, lockOrder, lockStock, move, type Order } from './orders.ts';

/* Finding orders */

/** When it was first certain that the order goes through. Later events do not move the promise. */
const confirmedAt = sql<string | null>`(select min(e.created_at) from order_events e
  where e.order_id = orders.id and e.status = 'confirmed')`;

export type StaffOrderRow = {
  number: string;
  status: OrderStatus;
  method: PayMethod;
  totalPaise: number;
  /** In milliseconds, like the other times. */
  placedAt: number;
  /** When it should be there at the latest. Empty while it is not confirmed. */
  dueAt: number | null;
  name: string;
  city: string;
  pincode: string;
  firstItem: string;
  count: number;
};

const inGroups = (groups: readonly OrderGroup[]) =>
  sql`orders.status = any(${sql.param(groups.flatMap((group) => [...orderGroups[group]]))}::text[])`;

/** Words are looked for as they are typed: % and _ have no special meaning. */
const like = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/**
 * A page of orders, and whether there are more. What is to be packed comes oldest first, because
 * it has waited longest. Everything else comes newest first.
 */
export async function listStaffOrders(
  db: Db,
  {
    groups,
    words,
    byPerson,
    skip = 0,
    most = 30,
  }: {
    groups: readonly OrderGroup[];
    words: string;
    /** Whether names and emails are searched too, and not only numbers. */
    byPerson: boolean;
    skip?: number;
    most?: number;
  },
): Promise<{ rows: StaffOrderRow[]; isMore: boolean }> {
  const where: SQL[] = [inGroups(groups)];
  if (words) {
    const text = like(words);
    where.push(
      byPerson
        ? sql`(orders.number ilike ${text} or orders.email ilike ${text} or orders.address ->> 'name' ilike ${text}
            or orders.address ->> 'phone' like ${text})`
        : sql`orders.number ilike ${text}`,
    );
  }
  const isQueue = groups.length === 1 && groups[0] !== 'delivered' && groups[0] !== 'closed';
  const { rows } = await db.execute<
    Omit<StaffOrderRow, 'placedAt' | 'dueAt'> & { placed: string; confirmed: string | null; days: number }
  >(sql`
    select number, status, method, total_paise as "totalPaise", created_at as placed, ${confirmedAt} as confirmed,
      days_max::int as days, address ->> 'name' as name, address ->> 'city' as city,
      address ->> 'pincode' as pincode,
      (select i.name from order_items i where i.order_id = orders.id order by i.position limit 1) as "firstItem",
      (select sum(i.quantity)::int from order_items i where i.order_id = orders.id) as count
    from ${orders} where ${sql.join(where, sql` and `)}
    order by ${isQueue ? sql`created_at` : sql`created_at desc`}, id limit ${most + 1} offset ${skip}`);
  return {
    rows: rows.slice(0, most).map(({ placed, confirmed, days, ...row }) => ({
      ...row,
      placedAt: new Date(placed).getTime(),
      dueAt: confirmed ? dueAt(new Date(confirmed).getTime(), days) : null,
    })),
    isMore: rows.length > most,
  };
}

export async function countOrders(db: Db): Promise<Record<OrderGroup, number>> {
  const { rows } = await db.execute<{ status: OrderStatus; count: number }>(
    sql`select status, count(*)::int as count from ${orders} group by status`,
  );
  const counts = Object.fromEntries(groupNames.map((group) => [group, 0])) as Record<OrderGroup, number>;
  for (const { status, count } of rows) {
    const group = groupNames.find((name) => (orderGroups[name] as readonly OrderStatus[]).includes(status))!;
    counts[group] += count;
  }
  return counts;
}

/* One order */

export type Shipment = {
  courier: string;
  trackingNumber: string | null;
  trackingUrl: string | null;
  sentAt: number;
  deliveredAt: number | null;
};
export type PackingPhoto = { id: string; kind: PhotoKind; source: string };

export async function readShipment(db: Db, orderId: string): Promise<Shipment | null> {
  const [row] = await db.select().from(shipments).where(eq(shipments.orderId, orderId));
  if (!row) return null;
  const { courier, trackingNumber, trackingUrl, sentAt, deliveredAt } = row;
  return {
    courier,
    trackingNumber,
    trackingUrl,
    sentAt: sentAt.getTime(),
    deliveredAt: deliveredAt?.getTime() ?? null,
  };
}

/** The open box first. */
export const readPackingPhotos = (db: Db, orderId: string): Promise<PackingPhoto[]> =>
  db
    .select({ id: packingPhotos.id, kind: packingPhotos.kind, source: packingPhotos.source })
    .from(packingPhotos)
    .where(eq(packingPhotos.orderId, orderId))
    .orderBy(packingPhotos.kind, packingPhotos.createdAt);

/** Its name where photos are kept, or null when this order has no such photo. */
export async function findPackingPhoto(db: Db, orderId: string, id: string): Promise<string | null> {
  const [photo] = await db
    .select({ source: packingPhotos.source })
    .from(packingPhotos)
    .where(and(eq(packingPhotos.id, id), eq(packingPhotos.orderId, orderId)));
  return photo?.source ?? null;
}

export type OrderEvent = {
  status: OrderStatus;
  reason: OrderReason;
  at: number;
  /** The staff member who did it. Empty when the store or the shopper did. */
  by: string | null;
};
export async function readEvents(db: Db, orderId: string): Promise<OrderEvent[]> {
  const { rows } = await db.execute<Omit<OrderEvent, 'at'> & { time: string }>(sql`
    select e.status, e.reason, e.created_at as time, u.email as by
    from order_events e left join users u on u.id = e.user_id
    where e.order_id = ${orderId} order by e.created_at, e.id`);
  return rows.map(({ time, ...event }) => ({ ...event, at: new Date(time).getTime() }));
}

/** The couriers used last, to choose from instead of typing. */
export async function recentCouriers(db: Db): Promise<string[]> {
  const { rows } = await db.execute<{ courier: string }>(sql`
    select courier from ${shipments} group by courier order by max(sent_at) desc limit 8`);
  return rows.map((row) => row.courier);
}

/* Packing and sending */

export type StepResult =
  | 'done'
  | 'missing'
  /** The order has moved on since the page was opened. */
  | 'changed'
  | 'too_many'
  | 'no_photos'
  | 'last_photo'
  /** The shopper has the payment window open right now. */
  | 'paying';

/** Changes one order, with everyone else who wants to change it waiting. */
const withOrder = (
  db: Db,
  number: string,
  statuses: readonly OrderStatus[],
  work: (tx: Db, order: Order) => Promise<StepResult>,
): Promise<StepResult> =>
  db.transaction(async (tx) => {
    const found = await findOrderByNumber(tx, number);
    const order = found && (await lockOrder(tx, found.id));
    if (!order) return 'missing';
    return statuses.includes(order.status) ? work(tx, order) : 'changed';
  });

/** Photos can be added and replaced until the parcel leaves. */
const isHere = ['confirmed', 'packed'] as const;

export const addPackingPhoto = (db: Db, number: string, kind: PhotoKind, source: string, userId: string) =>
  withOrder(db, number, isHere, async (tx, { id }) => {
    const count = await tx.$count(packingPhotos, eq(packingPhotos.orderId, id));
    if (count >= mostPackingPhotos) return 'too_many';
    await tx.insert(packingPhotos).values({ orderId: id, kind, source, userId });
    return 'done';
  });

/** A packed order keeps a photo of each kind, so the new one is added before the old one goes. */
export const removePackingPhoto = (db: Db, number: string, photoId: string) =>
  withOrder(db, number, isHere, async (tx, { id, status }) => {
    const photos = await readPackingPhotos(tx, id);
    if (status === 'packed' && !hasBoth(photos.filter((photo) => photo.id !== photoId))) return 'last_photo';
    await tx.delete(packingPhotos).where(and(eq(packingPhotos.id, photoId), eq(packingPhotos.orderId, id)));
    return 'done';
  });

const hasBoth = (photos: PackingPhoto[]) =>
  photoKinds.every((kind) => photos.some((photo) => photo.kind === kind));

/** `needPhotos` is off only while the store has no place to keep photos. */
export const markPacked = (
  db: Db,
  number: string,
  userId: string,
  { needPhotos = true, now = Date.now() } = {},
) =>
  withOrder(db, number, ['confirmed'], async (tx, order) => {
    // A label that asks for cash must not go onto a parcel that is being paid for online.
    if (order.method === 'cash' && order.razorpayOrderId && now < order.payBy.getTime()) return 'paying';
    if (needPhotos && !hasBoth(await readPackingPhotos(tx, order.id))) return 'no_photos';
    // A payment that started earlier can still arrive. Then it is found and sent back.
    await move(tx, order, 'packed', 'packed', { checkAt: order.checkAt }, userId);
    return 'done';
  });

/** The name of the work, so that the email can go out at once. */
export const sentEmailKey = (number: string) => `sent:${number}`;

/** The parcel has left, so its pieces leave the stock and the customer hears about it. */
export const markSent = (db: Db, number: string, shipment: ShipmentInput, userId: string) =>
  withOrder(db, number, ['packed'], async (tx, order) => {
    await move(tx, order, 'shipped', 'shipped', { checkAt: order.checkAt }, userId);
    await tx.insert(shipments).values({ orderId: order.id, ...shipment });
    await lockStock(tx, sql`select variant_id from order_items where order_id = ${order.id}`);
    await tx.execute(sql`
      update stock s set on_hand = s.on_hand - i.quantity, reserved = s.reserved - i.quantity, updated_at = now()
      from order_items i where i.order_id = ${order.id} and i.variant_id = s.variant_id`);
    await tx.execute(sql`
      insert into stock_movements (variant_id, change, reason, order_id, user_id)
      select variant_id, -quantity, 'sold', order_id, ${userId} from order_items where order_id = ${order.id}`);
    await addJob(tx, sentEmailKey(number), { type: 'sent_email', content: { orderId: order.id } });
    return 'done';
  });

/** For a number that was typed wrong. */
export const changeShipment = (db: Db, number: string, shipment: ShipmentInput) =>
  withOrder(db, number, ['shipped'], async (tx, { id }) => {
    await tx.update(shipments).set(shipment).where(eq(shipments.orderId, id));
    return 'done';
  });

export const markDelivered = (db: Db, number: string, userId: string) =>
  withOrder(db, number, ['shipped'], async (tx, order) => {
    await move(tx, order, 'delivered', 'delivered', { checkAt: order.checkAt }, userId);
    await tx
      .update(shipments)
      .set({ deliveredAt: sql`now()` })
      .where(eq(shipments.orderId, order.id));
    return 'done';
  });

/**
 * Nobody took the parcel, and it is here again. Good pieces go back on sale, the invoice no longer
 * counts, and what was paid online goes back by itself. Every line has to be looked at.
 */
export const markCameBack = (db: Db, number: string, { items }: CameBackInput, userId: string) =>
  withOrder(db, number, ['shipped'], async (tx, order) => {
    const { rows } = await tx.execute<{ id: string; sku: string; quantity: number }>(sql`
      select v.id, v.sku, i.quantity::int from order_items i join variants v on v.id = i.variant_id
      where i.order_id = ${order.id}`);
    const lines = rows.map((line) => ({
      ...line,
      condition: items.find((item) => item.sku === line.sku)?.condition,
    }));
    if (lines.some((line) => !line.condition)) return 'changed';

    await move(tx, order, 'came_back', 'came_back', { checkAt: order.checkAt }, userId);
    await lockStock(tx, sql`select variant_id from order_items where order_id = ${order.id}`);
    for (const { id, quantity, condition } of lines) {
      const about = { variantId: id, orderId: order.id, userId };
      await tx.insert(stockMovements).values({ ...about, change: quantity, reason: 'came_back' });
      if (condition === 'good') {
        await tx
          .update(stock)
          .set({ onHand: sql`${stock.onHand} + ${quantity}` })
          .where(eq(stock.variantId, id));
      } else await tx.insert(stockMovements).values({ ...about, change: -quantity, reason: 'damaged' });
    }
    await tx.delete(couponUses).where(eq(couponUses.orderId, order.id));
    await cancelInvoice(tx, order.id);
    await giveAllBack(tx, order.id, 'came_back');
    await addJob(tx, cancelledKey(order.id), { type: 'cancelled_email', content: { orderId: order.id } });
    return 'done';
  });
