import { and, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { workOutCart, type Cart } from '../../domain/cart.ts';
import { cashFor } from '../../domain/cash.ts';
import { splitDiscount } from '../../domain/coupon.ts';
import { formatRupees } from '../../domain/money.ts';
import type { Options } from '../../domain/options.ts';
import {
  canCancel,
  canMove,
  firstCheckMinutes,
  guestOrderHours,
  holdMinutes,
  latePaymentMinutes,
  leastPaymentPaise,
  mostUnconfirmed,
  onlinePrice,
  type OrderReason,
  type OrderStatus,
  type PayMethod,
  type RefundReason,
} from '../../domain/order.ts';
import { t } from '../../i18n/index.ts';
import type { Db } from '../client.ts';
import { carts, couponUses, orderEvents, orderItems, orders, payments } from '../schema.ts';
import type { OrderAddress } from '../schema.ts';
import { heldBy, placedBy, readCart, type Holder } from './cart.ts';
import { readCartCoupon } from './coupons.ts';
import { readDelivery } from './delivery.ts';
import { cancelInvoice, issueInvoice } from './invoices.ts';
import { addJob, tellOwners } from './jobs.ts';
import { giveAllBack, giveBack, readOrderRefund, type OrderRefund } from './refunds.ts';

export type Order = typeof orders.$inferSelect;
type OrderKey = Pick<Order, 'id' | 'number' | 'status' | 'userId' | 'tokenHash' | 'createdAt'>;

/* Moving an order from one status to the next */

const record = (tx: Db, orderId: string, status: OrderStatus, reason: OrderReason, userId?: string) =>
  tx.insert(orderEvents).values({ orderId, status, reason, userId });

/**
 * The order must be locked. Every move goes through here, so each one is allowed and written down.
 * `userId` is the staff member who did it.
 */
export async function move(
  tx: Db,
  order: OrderKey,
  to: OrderStatus,
  reason: OrderReason,
  also: Partial<typeof orders.$inferInsert> = {},
  userId?: string,
) {
  if (!canMove(order.status, to)) throw new Error(`An order cannot go from ${order.status} to ${to}`);
  // It has what it was waiting for, so the timed job leaves it alone from now on.
  const settled = { checkAt: null, remindAt: null };
  await tx
    .update(orders)
    .set({ ...settled, ...also, status: to })
    .where(eq(orders.id, order.id));
  await record(tx, order.id, to, reason, userId);
}

/** The name of the work, so that the email can go out at once. */
export const confirmationKey = (id: string, isPaidLater: boolean) =>
  `${isPaidLater ? 'paid' : 'confirmed'}:${id}`;

/**
 * What every confirmed order gets: its invoice, and an email. `isPaidLater` is for a cash order
 * that was confirmed before and has now been paid online. Call it last, see `issueInvoice`.
 */
async function giveInvoice(tx: Db, orderId: string, isPaidLater = false) {
  await issueInvoice(tx, orderId);
  await addJob(tx, confirmationKey(orderId, isPaidLater), {
    type: 'confirmation_email',
    content: { orderId, isPaidLater },
  });
}

/** Gives the pieces and the coupon back. The order must be locked, and its parcel still here. */
async function close(tx: Db, order: Order, reason: OrderReason, userId?: string) {
  const to = order.status === 'awaiting_payment' ? 'expired' : 'cancelled';
  // Someone may be paying for a cash order that is cancelled at this moment.
  const checkAt = isByPerson(reason) && order.razorpayOrderId ? order.checkAt : null;
  await move(tx, order, to, reason, { checkAt }, userId);
  await lockStock(tx, sql`select variant_id from order_items where order_id = ${order.id}`);
  await tx.execute(sql`
    update stock s set reserved = s.reserved - i.quantity, updated_at = now()
    from order_items i where i.order_id = ${order.id} and i.variant_id = s.variant_id`);
  await tx.delete(couponUses).where(eq(couponUses.orderId, order.id));
}

export const lockOrder = async (tx: Db, id: string): Promise<Order | undefined> =>
  (await tx.select().from(orders).where(eq(orders.id, id)).for('update'))[0];

/** Closes an order whose time is up, unless it was paid or confirmed at the last moment. */
export async function closeOrder(db: Db, id: string, reason: OrderReason): Promise<void> {
  await db.transaction(async (tx) => {
    const order = await lockOrder(tx, id);
    if (order?.status === 'awaiting_payment' || order?.status === 'awaiting_confirmation') {
      await close(tx, order, reason);
    }
  });
}

/** The name of the work, so that the email can go out at once. */
export const cancelledKey = (id: string) => `cancelled:${id}`;

/**
 * Someone does not want the order, or the store cannot send it. Everything that was paid goes back
 * by itself. False when it is too late.
 */
export async function cancelOrder(db: Db, id: string, staffId?: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const order = await lockOrder(tx, id);
    // Only the store can end an order that is held because the wrong amount was paid.
    if (!order || !(canCancel(order.status) || (staffId && order.status === 'held'))) return false;
    await close(tx, order, staffId ? 'cancelled_by_store' : 'cancelled_by_customer', staffId);
    await cancelInvoice(tx, id);
    await giveAllBack(tx, id, staffId ? 'store_cancelled' : 'cancelled');
    await addJob(tx, cancelledKey(id), { type: 'cancelled_email', content: { orderId: id } });
    return true;
  });
}

/** Always in the same order, so two shoppers who want the same things never wait for each other. */
export const lockStock = (tx: Db, variantIds: SQL) =>
  tx.execute(sql`select from stock where variant_id in (${variantIds}) order by variant_id for update`);

const reserve = (tx: Db, orderId: string) =>
  tx.execute(sql`
    update stock s set reserved = s.reserved + i.quantity, updated_at = now()
    from order_items i where i.order_id = ${orderId} and i.variant_id = s.variant_id`);

/** What was bought leaves the cart. Anything else in it stays. */
async function emptyCart(tx: Db, holder: Holder | null, orderId: string) {
  if (!holder) return;
  await tx.execute(sql`
    delete from cart_items using carts where carts.id = cart_items.cart_id and ${heldBy(holder)}
    and variant_id in (select variant_id from order_items where order_id = ${orderId})`);
  await tx.update(carts).set({ couponId: null }).where(heldBy(holder));
}

const holderOf = ({ userId, tokenHash }: Pick<Order, 'userId' | 'tokenHash'>): Holder | null =>
  userId ? { userId } : tokenHash ? { tokenHash } : null;
/** The cart is always locked before an order, so placing and paying at the same moment cannot block. */
const lockCart = (tx: Db, holder: Holder) =>
  tx.select({ id: carts.id, couponId: carts.couponId }).from(carts).where(heldBy(holder)).for('update');

/* Placing an order */

export type Placing = {
  key: string;
  email: string;
  address: OrderAddress;
  method: PayMethod;
  /** What the shopper saw on the button. The order is only placed when it still costs that. */
  totalPaise: number;
};
export type PlaceResult =
  | { kind: 'placed'; order: Order }
  | { kind: 'changed'; cart: Cart }
  | { kind: 'empty' | 'not_served' | 'too_small' | 'expired' | 'no_cash' | 'unconfirmed' };

/** Keeps the pieces for the shopper and writes the order, in one step. Works out every price again. */
export async function placeOrder(
  db: Db,
  holder: Holder,
  input: Placing,
  now = Date.now(),
): Promise<PlaceResult> {
  return db.transaction(async (tx) => {
    const [held] = await lockCart(tx, holder);
    if (!held) return { kind: 'empty' };

    // A second press waits for the first above, and then finds its order here.
    const [same] = await tx.select().from(orders).where(eq(orders.requestKey, input.key));
    if (same) {
      const mine = JSON.stringify(holderOf(same)) === JSON.stringify(holder);
      const isOver = same.status === 'expired' || same.status === 'cancelled';
      return mine && !isOver ? { kind: 'placed', order: same } : { kind: 'expired' };
    }

    // One unpaid order at a time: someone who goes back and changes the cart must not wait for
    // pieces that they are holding themselves.
    const unpaid = await tx
      .select()
      .from(orders)
      .where(and(placedBy(holder), eq(orders.status, 'awaiting_payment')))
      .orderBy(orders.id)
      .for('update');
    if (held.couponId) {
      await tx.execute(sql`select from coupons where id = ${held.couponId} for no key update`);
    }
    await lockStock(
      tx,
      sql`select variant_id from cart_items where cart_id = ${held.id}
        union select variant_id from order_items where order_id = any(${sql.param(unpaid.map(({ id }) => id))}::uuid[])`,
    );
    for (const order of unpaid) await close(tx, order, 'replaced');

    const { items } = (await readCart(tx, holder))!;
    if (!items.length) return { kind: 'empty' };
    const { email, address, method } = input;
    const isCash = method === 'cash';
    const person = { userId: 'userId' in holder ? holder.userId : null, email };
    const coupon = held.couponId ? await readCartCoupon(tx, held.couponId, person) : null;
    const { zones, cash: rule } = await readDelivery(tx);
    const cart = workOutCart(items, address.pincode, zones, coupon, now);
    if (cart.delivery.status !== 'served') return { kind: 'not_served' };
    const cash = cashFor(rule, cart);
    const cashFeePaise = isCash ? cash.feePaise : 0;
    const totalPaise = cart.totalPaise + cashFeePaise;
    if (!cart.lines.length || totalPaise !== input.totalPaise) return { kind: 'changed', cart };
    if (isCash) {
      if (cash.problem) return { kind: 'no_cash' };
      if ((await countUnconfirmed(tx, holder, email)) >= mostUnconfirmed) return { kind: 'unconfirmed' };
    } else if (totalPaise > 0 && totalPaise < leastPaymentPaise) return { kind: 'too_small' };

    const discountPaise = cart.coupon?.discountPaise ?? 0;
    const isFree = totalPaise === 0;
    const minutes = (count: number) => new Date(now + count * 60_000);
    const [order] = await tx
      .insert(orders)
      .values({
        ...holder,
        requestKey: input.key,
        email,
        address,
        method,
        status: isCash ? 'awaiting_confirmation' : isFree ? 'confirmed' : 'awaiting_payment',
        itemsPaise: cart.itemsPaise,
        discountPaise,
        deliveryPaise: cart.delivery.chargePaise,
        cashFeePaise,
        totalPaise,
        couponCode: discountPaise ? cart.coupon!.code : null,
        daysMin: cart.delivery.daysMin,
        daysMax: cart.delivery.daysMax,
        ...(isCash
          ? {
              payBy: minutes(0),
              confirmBy: minutes(cash.confirmHours * 60),
              remindAt: minutes(cash.confirmHours * 30),
              checkAt: minutes(cash.confirmHours * 30),
            }
          : {
              payBy: minutes(holdMinutes),
              checkAt: isFree ? null : minutes(firstCheckMinutes),
            }),
      })
      .returning();
    const shares = splitDiscount(
      cart.lines.map((line) => line.pricePaise * line.quantity),
      discountPaise,
    );
    const lines = cart.lines.map((line, position) => ({ ...line, discount: shares[position]!, position }));
    await tx.execute(sql`
      insert into order_items (order_id, variant_id, name, options, price_paise, quantity, discount_paise,
        hsn_code, gst_rate_percent, is_returnable, position)
      select ${order!.id}, v.id, line.name, line.options, line."pricePaise", line.quantity, line.discount,
        p.hsn_code, p.gst_rate_percent, p.is_returnable, line.position
      from jsonb_to_recordset(${JSON.stringify(lines)}::jsonb) as line(sku text, name text, options jsonb,
        "pricePaise" int, quantity int, discount int, position int)
      join variants v on v.sku = line.sku join products p on p.id = v.product_id`);
    await reserve(tx, order!.id);
    if (discountPaise) {
      await tx
        .insert(couponUses)
        .values({ orderId: order!.id, couponId: held.couponId!, userId: person.userId, email });
    }
    await record(tx, order!.id, order!.status, isFree ? 'nothing_to_pay' : 'placed');
    // An order in cash is made now. One to be paid online is made once the money is there.
    if (isFree || isCash) await emptyCart(tx, holder, order!.id);
    if (isCash) await addCashEmail(tx, order!.id, false);
    if (isFree) await giveInvoice(tx, order!.id);
    return { kind: 'placed', order: order! };
  });
}

/** By the same person or browser, or with the same email. */
async function countUnconfirmed(tx: Db, holder: Holder, email: string): Promise<number> {
  const theirs = or(placedBy(holder), eq(orders.email, email));
  return tx.$count(orders, and(eq(orders.status, 'awaiting_confirmation'), theirs));
}

/* Cash on delivery */

/** The name of the work, so that the email can go out at once. */
export const cashEmailKey = (id: string, isReminder: boolean) => `cash${isReminder ? '-reminder' : ''}:${id}`;

export const addCashEmail = (tx: Db, orderId: string, isReminder: boolean) =>
  addJob(tx, cashEmailKey(orderId, isReminder), { type: 'cash_email', content: { orderId, isReminder } });

/** Once for each order. */
export async function remind(db: Db, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const order = await lockOrder(tx, id);
    if (order?.status !== 'awaiting_confirmation' || !order.remindAt) return;
    await tx.update(orders).set({ remindAt: null }).where(eq(orders.id, id));
    await addCashEmail(tx, id, true);
  });
}

/** The shopper pressed the button behind the link. Pressing it again, or too late, changes nothing. */
export async function confirmCash(db: Db, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const order = await lockOrder(tx, id);
    if (order?.status !== 'awaiting_confirmation') return;
    // They may have tried to pay online a moment ago, and that money can still arrive.
    const canStillBePaid =
      order.razorpayOrderId && Date.now() < order.payBy.getTime() + latePaymentMinutes * 60_000;
    await move(tx, order, 'confirmed', 'cash_confirmed', { checkAt: canStillBePaid ? order.checkAt : null });
    await giveInvoice(tx, id);
  });
}

/** Opens a time in which a cash order can be paid online. Its pieces are kept as before. */
export async function openForPayment(db: Db, id: string, razorpayOrderId: string): Promise<Order> {
  await db.execute(sql`
    update orders set razorpay_order_id = coalesce(razorpay_order_id, ${razorpayOrderId}),
      pay_by = case when status = 'confirmed' then now() + make_interval(mins => ${holdMinutes})
        else least(now() + make_interval(mins => ${holdMinutes}), confirm_by) end,
      check_at = least(check_at, now() + make_interval(mins => ${firstCheckMinutes}))
    where id = ${id} and method = 'cash' and status in ('awaiting_confirmation', 'confirmed')`);
  return (await readOrder(db, id))!;
}

/** Two requests may both have asked Razorpay. The first answer counts, and both get that one. */
export async function setRazorpayOrder(db: Db, id: string, razorpayOrderId: string): Promise<Order> {
  await db.execute(sql`
    update orders set razorpay_order_id = ${razorpayOrderId} where id = ${id} and razorpay_order_id is null`);
  return (await readOrder(db, id))!;
}

/* Paying */

/** What Razorpay says about one try to pay. */
export type Payment = {
  id: string;
  orderId: string;
  amountPaise: number;
  currency: string;
  status: 'paid' | 'failed';
  method: string | null;
  error: string | null;
};
export type Settled = 'unknown' | 'known' | 'failed' | 'confirmed' | 'held' | 'refund';

/**
 * The only way an order gets paid, whether the news comes from the browser, a notification or our
 * own question. The first one to arrive counts and the others change nothing.
 */
export async function settlePayment(db: Db, payment: Payment): Promise<Settled> {
  return db.transaction(async (tx) => {
    const mine = eq(orders.razorpayOrderId, payment.orderId);
    const [found] = await tx.select().from(orders).where(mine);
    if (!found) return 'unknown';
    const holder = holderOf(found);
    if (holder) await lockCart(tx, holder);
    const [order] = await tx.select().from(orders).where(mine).for('update');

    const { id: razorpayId, amountPaise, status, method, error } = payment;
    const [first] = await tx
      .insert(payments)
      .values({ orderId: order!.id, razorpayId, amountPaise, status, method, error })
      .onConflictDoUpdate({
        target: payments.razorpayId,
        set: { status, method, error, amountPaise, updatedAt: sql`now()` },
        setWhere: sql`${payments.status} = 'failed'`,
      })
      .returning({ id: payments.id });
    if (!first) return 'known';
    if (status === 'failed') return 'failed';

    const isRight = payment.currency === 'INR' && amountPaise === onlinePrice(order!);
    const isCash = order!.method === 'cash';
    /** What changes when an order in cash is paid online: the charge for cash goes. */
    const online = isCash
      ? { method: 'online' as const, cashFeePaise: 0, totalPaise: onlinePrice(order!), confirmBy: null }
      : {};
    if (order!.status === 'awaiting_payment') {
      if (!isRight) {
        await move(tx, order!, 'held', 'wrong_amount');
        const values = {
          number: order!.number,
          paid: formatRupees(amountPaise),
          total: formatRupees(order!.totalPaise),
        };
        const key = `held:${order!.id}`;
        await tellOwners(tx, key, t('owner.heldSubject', values), t('owner.heldText', values));
        return 'held';
      }
      await move(tx, order!, 'confirmed', 'paid');
      await emptyCart(tx, holder, order!.id);
      await giveInvoice(tx, order!.id);
      return 'confirmed';
    }

    if (isCash && isRight && order!.status === 'awaiting_confirmation') {
      await move(tx, order!, 'confirmed', 'paid', online);
      await giveInvoice(tx, order!.id);
      return 'confirmed';
    }
    if (isCash && isRight && order!.status === 'confirmed') {
      // The courier must not ask for the money again.
      await tx
        .update(orders)
        .set({ ...online, checkAt: null })
        .where(eq(orders.id, order!.id));
      await record(tx, order!.id, 'confirmed', 'paid');
      await giveInvoice(tx, order!.id, true);
      return 'confirmed';
    }

    // A cash order that gets here has been packed, and its label asks for the money.
    let reason: RefundReason = !isCash ? 'paid_twice' : isRight ? 'already_packed' : 'wrong_amount';
    if (order!.status === 'cancelled' && (await isCancelledByPerson(tx, order!.id))) {
      reason = 'cancelled';
    } else if (order!.status === 'expired' || order!.status === 'cancelled') {
      const again = await hasOrderedAgain(tx, order!);
      if (isRight && !again && (await reserveAgain(tx, order!.id))) {
        await move(tx, order!, 'confirmed', 'paid_late', online);
        // The shopper paid the lower price, so the coupon counts as used, even beyond its limit.
        await tx.execute(sql`
          insert into coupon_uses (order_id, coupon_id, user_id, email)
          select o.id, c.id, o.user_id, o.email from orders o join coupons c on c.code = o.coupon_code
          where o.id = ${order!.id}`);
        // The cart was emptied when a cash order was placed. What is in it now is something new.
        if (!isCash) await emptyCart(tx, holder, order!.id);
        await giveInvoice(tx, order!.id);
        return 'confirmed';
      }
      reason = !isRight ? 'wrong_amount' : again ? 'ordered_again' : 'sold_out';
    }
    await giveBack(tx, { orderId: order!.id, paymentId: first.id, amountPaise, reason });
    return 'refund';
  });
}

const byPerson = ['cancelled_by_customer', 'cancelled_by_store'] as const satisfies OrderReason[];
const isByPerson = (reason: OrderReason) => (byPerson as readonly OrderReason[]).includes(reason);
/** Then a late payment does not bring the order back. */
const isCancelledByPerson = async (tx: Db, orderId: string): Promise<boolean> =>
  (await tx.$count(
    orderEvents,
    and(eq(orderEvents.orderId, orderId), inArray(orderEvents.reason, [...byPerson])),
  )) > 0;

/** Someone who has bought again since does not want both, so the late payment goes back. */
async function hasOrderedAgain(tx: Db, order: Order): Promise<boolean> {
  const holder = holderOf(order);
  if (!holder) return false;
  const [later] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        placedBy(holder),
        sql`${orders.createdAt} > ${order.createdAt}`,
        sql`${orders.status} not in ('awaiting_payment', 'expired', 'cancelled', 'came_back')`,
      ),
    )
    .limit(1);
  return Boolean(later);
}

async function reserveAgain(tx: Db, orderId: string): Promise<boolean> {
  await lockStock(tx, sql`select variant_id from order_items where order_id = ${orderId}`);
  const { rows } = await tx.execute<{ enough: boolean }>(sql`
    select coalesce(bool_and(coalesce(s.on_hand - s.reserved, 0) >= i.quantity), false) as enough
    from order_items i left join stock s on s.variant_id = i.variant_id where i.order_id = ${orderId}`);
  if (!rows[0]!.enough) return false;
  await reserve(tx, orderId);
  return true;
}

/* Orders that wait for something */

/** Orders to look at now: to ask Razorpay about, to remind someone of, or to close. */
export async function dueOrders(db: Db, most: number): Promise<Order[]> {
  return db
    .select()
    .from(orders)
    .where(sql`${orders.checkAt} <= now()`)
    .orderBy(orders.checkAt)
    .limit(most);
}

export const setCheck = (db: Db, id: string, checkAt: Date | null) =>
  db.update(orders).set({ checkAt }).where(eq(orders.id, id));

/** Nobody paid for these or wanted them, so there is no reason to keep someone's name and address. */
export async function deleteOldOrders(db: Db): Promise<number> {
  const deleted = await db.execute(sql`
    with old as (
      select id from orders where status in ('expired', 'cancelled') and updated_at < now() - interval '90 days'
      and not exists (select from payments p where p.order_id = orders.id and p.status = 'paid')
      and not exists (select from invoices i where i.order_id = orders.id)
    ), tries as (delete from payments using old where payments.order_id = old.id)
    delete from orders using old where orders.id = old.id`);
  await db.execute(sql`delete from payment_events where created_at < now() - interval '90 days'`);
  return deleted.rowCount ?? 0;
}

/* Reading */

/** Who is asking. A guest is known by the token in the browser. */
export type Visitor = { userId: string; email: string } | { tokenHash: string };

/**
 * Whose orders someone may open: their own, those placed with the email they have signed in with,
 * and for one day those placed in this browser. Knowing the number alone opens nothing.
 */
const openTo = (visitor: Visitor): SQL =>
  'userId' in visitor
    ? or(eq(orders.userId, visitor.userId), eq(orders.email, visitor.email.toLowerCase()))!
    : and(
        eq(orders.tokenHash, visitor.tokenHash),
        sql`${orders.createdAt} > now() - make_interval(hours => ${guestOrderHours})`,
      )!;

export async function readOrder(db: Db, id: string): Promise<Order | null> {
  const [order] = await db.select().from(orders).where(eq(orders.id, id));
  return order ?? null;
}

/** For whoever has the link from the email. The key in it must be checked. */
export async function findOrderByNumber(db: Db, number: string): Promise<Order | null> {
  const [order] = await db.select().from(orders).where(eq(orders.number, number));
  return order ?? null;
}

export async function findOrder(db: Db, visitor: Visitor, number: string): Promise<Order | null> {
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.number, number), openTo(visitor)));
  return order ?? null;
}

export type OrderLine = {
  sku: string;
  slug: string;
  name: string;
  options: Options;
  picture: { source: string; alt: string } | null;
  pricePaise: number;
  quantity: number;
};
export async function readOrderDetails(
  db: Db,
  id: string,
): Promise<{ lines: OrderLine[]; refund: OrderRefund | null }> {
  const { rows } = await db.execute<OrderLine>(sql`
    select v.sku, p.slug, i.name, i.options, i.price_paise as "pricePaise", i.quantity::int,
      (select json_build_object('source', m.source, 'alt', m.alt_en) from images m
        where m.product_id = p.id
        order by (m.variant_id = v.id) is true desc, m.variant_id is null desc, m.position limit 1) as picture
    from ${orderItems} i join variants v on v.id = i.variant_id join products p on p.id = v.product_id
    where i.order_id = ${id} order by i.position`);
  return { lines: rows, refund: await readOrderRefund(db, id) };
}

export type OrderSummary = {
  number: string;
  status: OrderStatus;
  totalPaise: number;
  placedAt: Date;
  firstName: string;
  count: number;
};

/** Newest first. Orders that were never paid are left out, unless money is on its way back. */
export async function listOrders(db: Db, visitor: Visitor, most = 50): Promise<OrderSummary[]> {
  return db
    .select({
      number: orders.number,
      status: orders.status,
      totalPaise: orders.totalPaise,
      placedAt: orders.createdAt,
      firstName: sql<string>`(select name from order_items i where i.order_id = orders.id order by position limit 1)`,
      count: sql<number>`(select sum(quantity)::int from order_items i where i.order_id = orders.id)`,
    })
    .from(orders)
    .where(
      and(
        openTo(visitor),
        sql`(${orders.status} <> 'expired' or exists (select from refunds r where r.order_id = orders.id))`,
      ),
    )
    .orderBy(desc(orders.createdAt))
    .limit(most);
}
