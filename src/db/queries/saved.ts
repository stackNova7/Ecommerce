import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../client.ts';
import { products, wishlistItems } from '../schema.ts';
import type { ShopItem } from './shop.ts';

export async function savedSlugs(db: Db, userId: string): Promise<string[]> {
  const rows = await db
    .select({ slug: products.slug })
    .from(wishlistItems)
    .innerJoin(products, eq(products.id, wishlistItems.productId))
    .where(eq(wishlistItems.userId, userId));
  return rows.map((row) => row.slug);
}

/** Saves or removes a product. Returns false when there is no such product on sale. */
export async function setSaved(db: Db, userId: string, slug: string, saved: boolean): Promise<boolean> {
  const [product] = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.slug, slug), saved ? eq(products.status, 'live') : undefined));
  if (!product) return false;
  const productId = product.id;
  if (saved) await db.insert(wishlistItems).values({ userId, productId }).onConflictDoNothing();
  else {
    await db
      .delete(wishlistItems)
      .where(and(eq(wishlistItems.userId, userId), eq(wishlistItems.productId, productId)));
  }
  return true;
}

export async function listSaved(db: Db, userId: string): Promise<ShopItem[]> {
  return db
    .select({
      slug: products.slug,
      name: products.nameEn,
      pricePaise: sql<number>`(select min(v.price_paise) from variants v
        where v.product_id = ${products.id} and v.is_active)`,
      sku: sql<null>`null`,
      picture: sql<ShopItem['picture']>`(
        select json_build_object('source', i.source, 'alt', i.alt_en) from images i
        where i.product_id = ${products.id} order by i.position limit 1)`,
    })
    .from(wishlistItems)
    .innerJoin(products, and(eq(products.id, wishlistItems.productId), eq(products.status, 'live')))
    .where(
      and(
        eq(wishlistItems.userId, userId),
        sql`exists (select from variants v where v.product_id = ${products.id} and v.is_active)`,
      ),
    )
    .orderBy(desc(wishlistItems.createdAt));
}
