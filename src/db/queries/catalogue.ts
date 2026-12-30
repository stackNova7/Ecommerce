import { and, asc, eq, sql } from 'drizzle-orm';
import { mayShowGst } from '../../domain/price.ts';
import { stockState, type StockState } from '../../domain/stock.ts';
import type { Zone } from '../../domain/delivery.ts';
import type { Db } from '../client.ts';
import { deliveryPrefixes, deliveryZones, images, products, stock, variants } from '../schema.ts';

export type Picture = { source: string; alt: string };

export type ProductCard = { slug: string; name: string; pricePaise: number; picture: Picture | null };

export type ProductVersion = {
  id: string;
  sku: string;
  colour: string | null;
  swatch: string | null;
  pricePaise: number;
  mrpPaise: number | null;
  stock: StockState;
  picture: number;
};

export type ProductPage = {
  slug: string;
  name: string;
  description: string;
  countryOfOrigin: string;
  isReturnable: boolean;
  showGst: boolean;
  pictures: Picture[];
  versions: ProductVersion[];
};

/** Products on sale, with the price of their cheapest version. */
export async function listProducts(db: Db): Promise<ProductCard[]> {
  const rows = await db
    .select({
      slug: products.slug,
      name: products.nameEn,
      pricePaise: sql<number>`min(${variants.pricePaise})`.mapWith(Number),
      picture: sql<Picture | null>`(
        select json_build_object('source', i.source, 'alt', i.alt_en) from ${images} i
        where i.product_id = ${products.id} order by i.position limit 1)`,
    })
    .from(products)
    .innerJoin(variants, and(eq(variants.productId, products.id), eq(variants.isActive, true)))
    .where(eq(products.status, 'live'))
    .groupBy(products.id)
    .orderBy(asc(products.createdAt), asc(products.nameEn));
  return rows;
}

export async function findProduct(db: Db, slug: string): Promise<ProductPage | null> {
  const row = await db.query.products.findFirst({
    where: and(eq(products.slug, slug), eq(products.status, 'live')),
    with: {
      seller: { columns: { gstin: true } },
      images: { orderBy: asc(images.position) },
      variants: {
        where: eq(variants.isActive, true),
        orderBy: asc(variants.position),
        with: { stock: true },
      },
    },
  });
  if (!row || row.variants.length === 0) return null;

  return {
    slug: row.slug,
    name: row.nameEn,
    description: row.descriptionEn,
    countryOfOrigin: row.countryOfOrigin,
    isReturnable: row.isReturnable,
    showGst: mayShowGst(row.seller.gstin),
    pictures: row.images.map((image) => ({ source: image.source, alt: image.altEn })),
    versions: row.variants.map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      colour: variant.options['colour'] ?? null,
      swatch: variant.swatch,
      pricePaise: variant.pricePaise,
      mrpPaise: variant.mrpPaise,
      stock: stockState(
        (variant.stock?.onHand ?? 0) - (variant.stock?.reserved ?? 0),
        variant.stock?.lowAt ?? 0,
      ),
      picture: Math.max(
        0,
        row.images.findIndex((image) => image.variantId === variant.id),
      ),
    })),
  };
}

export async function listZones(db: Db): Promise<Zone[]> {
  return db
    .select({
      prefixes: sql<string[]>`array_agg(${deliveryPrefixes.prefix} order by ${deliveryPrefixes.prefix})`,
      chargePaise: deliveryZones.chargePaise,
      daysMin: deliveryZones.daysMin,
      daysMax: deliveryZones.daysMax,
      cashAllowed: deliveryZones.cashAllowed,
    })
    .from(deliveryZones)
    .innerJoin(deliveryPrefixes, eq(deliveryPrefixes.zoneId, deliveryZones.id))
    .where(eq(deliveryZones.isActive, true))
    .groupBy(deliveryZones.id)
    .orderBy(asc(deliveryZones.chargePaise));
}

/** Every version with its exact stock, for staff. */
export async function listStock(db: Db) {
  return db
    .select({
      id: variants.id,
      product: products.nameEn,
      slug: products.slug,
      status: products.status,
      sku: variants.sku,
      options: variants.options,
      pricePaise: variants.pricePaise,
      onHand: sql<number>`coalesce(${stock.onHand}, 0)`.mapWith(Number),
      reserved: sql<number>`coalesce(${stock.reserved}, 0)`.mapWith(Number),
      lowAt: sql<number>`coalesce(${stock.lowAt}, 0)`.mapWith(Number),
    })
    .from(variants)
    .innerJoin(products, eq(products.id, variants.productId))
    .leftJoin(stock, eq(stock.variantId, variants.id))
    .orderBy(asc(products.nameEn), asc(variants.position));
}

export type StockRow = Awaited<ReturnType<typeof listStock>>[number];
