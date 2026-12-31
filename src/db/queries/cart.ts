import { eq, sql, type SQL } from 'drizzle-orm';
import { mostItems, mostOf, type CartItem } from '../../domain/cart.ts';
import type { Db } from '../client.ts';
import { carts, orders } from '../schema.ts';

/** Whose cart it is: a signed-in person, or the browser that holds a token. */
export type Holder = { userId: string } | { tokenHash: string };

export const heldBy = (holder: Holder): SQL =>
  'userId' in holder ? eq(carts.userId, holder.userId) : eq(carts.tokenHash, holder.tokenHash);

/** Whose order it is, in the same way. */
export const placedBy = (holder: Holder): SQL =>
  'userId' in holder ? eq(orders.userId, holder.userId) : eq(orders.tokenHash, holder.tokenHash);

/**
 * Pieces this shopper could buy. What their own unpaid order keeps counts too, because a new order
 * takes its place. Otherwise going back to the cart would show less than there is for them.
 */
const availableTo = (holder: Holder) => sql`greatest(0, coalesce(s.on_hand - s.reserved, 0) + coalesce((
  select sum(kept.quantity) from order_items kept join orders on orders.id = kept.order_id
  where kept.variant_id = v.id and orders.status = 'awaiting_payment' and ${placedBy(holder)}), 0))::int`;

export async function readCart(
  db: Db,
  holder: Holder,
): Promise<{ items: CartItem[]; pincode: string | null; couponId: string | null } | null> {
  const [cart] = await db
    .select({
      pincode: carts.pincode,
      couponId: carts.couponId,
      items: sql<CartItem[]>`(
        select coalesce(json_agg(json_build_object(
          'sku', v.sku, 'slug', p.slug, 'name', p.name_en, 'options', v.options,
          'picture', (
            select json_build_object('source', i.source, 'alt', i.alt_en) from images i
            where i.product_id = p.id
            order by (i.variant_id = v.id) is true desc, i.variant_id is null desc, i.position limit 1),
          'pricePaise', v.price_paise, 'addedPaise', item.price_paise, 'wanted', item.quantity,
          'available', ${availableTo(holder)}, 'onSale', v.is_active and p.status = 'live'
        ) order by item.created_at, v.sku), '[]')
        from cart_items item
        join variants v on v.id = item.variant_id
        join products p on p.id = v.product_id
        left join stock s on s.variant_id = v.id
        where item.cart_id = carts.id)`,
    })
    .from(carts)
    .where(heldBy(holder));
  return cart ?? null;
}

/** Finds or makes the cart. It stays locked until the change is done, so two changes never mix. */
async function openCart(tx: Db, holder: Holder, pincode: string | null = null): Promise<string> {
  const [cart] = await tx
    .insert(carts)
    .values({ ...holder, pincode })
    .onConflictDoUpdate({
      target: 'userId' in holder ? carts.userId : carts.tokenHash,
      set: { updatedAt: sql`now()`, pincode: sql`coalesce(${pincode}, ${carts.pincode})` },
    })
    .returning({ id: carts.id });
  return cart!.id;
}

export type CartChange =
  | { kind: 'done' }
  | { kind: 'missing' | 'sold_out' | 'full' }
  /** More than one cart may hold, or more than there is. */
  | { kind: 'too_many'; max: number };

async function findVersion(db: Db, holder: Holder, sku: string) {
  const { rows } = await db.execute<{ id: string; price: number; available: number }>(sql`
    select v.id, v.price_paise as price, ${availableTo(holder)} as available
    from variants v
    join products p on p.id = v.product_id
    left join stock s on s.variant_id = v.id
    where v.sku = ${sku} and v.is_active and p.status = 'live'`);
  return rows[0];
}

export async function addToCart(
  db: Db,
  holder: Holder,
  { sku, quantity, pincode }: { sku: string; quantity: number; pincode: string | null },
): Promise<CartChange> {
  const version = await findVersion(db, holder, sku);
  if (!version) return { kind: 'missing' };
  const max = mostOf(version.available);
  if (max === 0) return { kind: 'sold_out' };
  if (quantity > max) return { kind: 'too_many', max };

  return db.transaction(async (tx) => {
    const cart = await openCart(tx, holder, pincode);
    const { rows } = await tx.execute<{ held: number; others: number }>(sql`
      select coalesce(sum(quantity) filter (where variant_id = ${version.id}), 0)::int as held,
        count(*) filter (where variant_id <> ${version.id})::int as others
      from cart_items where cart_id = ${cart}`);
    const { held, others } = rows[0]!;
    if (held + quantity > max) return { kind: 'too_many', max };
    if (others >= mostItems) return { kind: 'full' };
    await tx.execute(sql`
      insert into cart_items as item (cart_id, variant_id, quantity, price_paise)
      values (${cart}, ${version.id}, ${quantity}, ${version.price})
      on conflict (cart_id, variant_id) do update
      set quantity = item.quantity + excluded.quantity, price_paise = excluded.price_paise`);
    return { kind: 'done' };
  });
}

/** Sets how many are wanted. Zero takes it out, also when it is no longer sold. */
export async function setQuantity(
  db: Db,
  holder: Holder,
  sku: string,
  quantity: number,
): Promise<CartChange> {
  if (quantity === 0) {
    await db.execute(sql`
      delete from cart_items where cart_id = (select id from carts where ${heldBy(holder)})
      and variant_id = (select id from variants where sku = ${sku})`);
    return { kind: 'done' };
  }
  const version = await findVersion(db, holder, sku);
  if (!version) return { kind: 'missing' };
  const max = mostOf(version.available);
  if (max === 0) return { kind: 'sold_out' };
  if (quantity > max) return { kind: 'too_many', max };
  const changed = await db.execute(sql`
    update cart_items set quantity = ${quantity}, price_paise = ${version.price}
    where cart_id = (select id from carts where ${heldBy(holder)}) and variant_id = ${version.id}`);
  return { kind: changed.rowCount ? 'done' : 'missing' };
}

export async function setPincode(db: Db, holder: Holder, pincode: string) {
  await openCart(db, holder, pincode);
}

export async function setCoupon(db: Db, holder: Holder, couponId: string | null) {
  const cart = await openCart(db, holder);
  await db.update(carts).set({ couponId }).where(eq(carts.id, cart));
}

/**
 * Moves a browser's cart into the cart of the person who has just signed in. When both hold the
 * same thing, the larger number is kept: adding them up would surprise someone who had put the
 * same things in twice.
 */
export async function mergeCart(db: Db, userId: string, tokenHash: string) {
  await db.transaction(async (tx) => {
    // A second request that arrives at the same moment waits here and then finds nothing to move.
    const [guest] = await tx
      .select({ id: carts.id, pincode: carts.pincode, couponId: carts.couponId })
      .from(carts)
      .where(eq(carts.tokenHash, tokenHash))
      .for('update');
    if (!guest) return;
    const cart = await openCart(tx, { userId }, guest.pincode);
    await tx.execute(sql`
      insert into cart_items as item (cart_id, variant_id, quantity, price_paise, created_at)
      select ${cart}, variant_id, quantity, price_paise, created_at from cart_items where cart_id = ${guest.id}
      on conflict (cart_id, variant_id) do update
      set quantity = greatest(item.quantity, excluded.quantity), price_paise = excluded.price_paise`);
    if (guest.couponId) await tx.update(carts).set({ couponId: guest.couponId }).where(eq(carts.id, cart));
    await tx.delete(carts).where(eq(carts.id, guest.id));
  });
}

/** A browser keeps its token for this long after the last change. Older carts can never be opened. */
export const guestCartDays = 60;

export async function deleteOldCarts(db: Db): Promise<number> {
  const deleted = await db.execute(sql`
    delete from carts where user_id is null
    and updated_at < now() - make_interval(days => ${guestCartDays})`);
  return deleted.rowCount ?? 0;
}
