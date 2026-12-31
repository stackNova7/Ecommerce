import { and, asc, eq, sql } from 'drizzle-orm';
import { mayShowGst } from '../../domain/price.ts';
import type { Options } from '../../domain/options.ts';
import type { PricePeriod } from '../../domain/price-history.ts';
import { stockState, type StockState } from '../../domain/stock.ts';
import type { Zone } from '../../domain/delivery.ts';
import type { Db } from '../client.ts';
import {
  categories,
  deliveryPrefixes,
  deliveryZones,
  images,
  products,
  sellers,
  stock,
  variants,
} from '../schema.ts';

export type Picture = { source: string; alt: string };

export type ProductVersion = {
  id: string;
  sku: string;
  options: Options;
  swatch: string | null;
  pricePaise: number;
  mrpPaise: number | null;
  stock: StockState;
  picture: number;
  /** Prices of the last 90 days, oldest first. */
  history: PricePeriod[];
};

export type ProductPage = {
  slug: string;
  name: string;
  description: string;
  countryOfOrigin: string;
  isReturnable: boolean;
  showGst: boolean;
  department: { slug: string; name: string };
  pictures: Picture[];
  versions: ProductVersion[];
};

type ImageRow = Picture & { variant: string | null };
type VariantRow = {
  id: string;
  sku: string;
  options: Options;
  swatch: string | null;
  price: number;
  mrp: number | null;
  available: number | null;
  low: number | null;
  history: [price: number, from: number, to: number | null][];
};

/** One product with everything its page shows, read in a single query to keep the page quick. */
export async function findProduct(db: Db, slug: string): Promise<ProductPage | null> {
  const [row] = await db
    .select({
      slug: products.slug,
      name: products.nameEn,
      description: products.descriptionEn,
      countryOfOrigin: products.countryOfOrigin,
      isReturnable: products.isReturnable,
      gstin: sellers.gstin,
      department: { slug: categories.slug, name: categories.nameEn },
      images: sql<ImageRow[]>`(
        select coalesce(json_agg(json_build_object('source', i.source, 'alt', i.alt_en, 'variant', i.variant_id)
          order by i.position), '[]')
        from ${images} i where i.product_id = ${products.id})`,
      versions: sql<VariantRow[]>`(
        select coalesce(json_agg(json_build_object('id', v.id, 'sku', v.sku, 'options', v.options,
          'swatch', v.swatch, 'price', v.price_paise, 'mrp', v.mrp_paise,
          'available', s.on_hand - s.reserved, 'low', s.low_at,
          'history', (select coalesce(json_agg(json_build_array(h.price_paise,
              round(extract(epoch from h.starts_at) * 1000), round(extract(epoch from h.ends_at) * 1000))
              order by h.starts_at), '[]')
            from price_history h
            where h.variant_id = v.id and (h.ends_at is null or h.ends_at > now() - interval '90 days'))
          ) order by v.position), '[]')
        from ${variants} v left join ${stock} s on s.variant_id = v.id
        where v.product_id = ${products.id} and v.is_active)`,
    })
    .from(products)
    .innerJoin(sellers, eq(sellers.id, products.sellerId))
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(and(eq(products.slug, slug), eq(products.status, 'live')));
  if (!row || row.versions.length === 0) return null;

  const { gstin, images: pictures, versions, ...product } = row;
  return {
    ...product,
    showGst: mayShowGst(gstin),
    pictures: pictures.map(({ source, alt }) => ({ source, alt })),
    versions: versions.map((version) => ({
      id: version.id,
      sku: version.sku,
      options: version.options,
      swatch: version.swatch,
      pricePaise: version.price,
      mrpPaise: version.mrp,
      stock: stockState(version.available ?? 0, version.low ?? 0),
      picture: Math.max(
        0,
        pictures.findIndex((picture) => picture.variant === version.id),
      ),
      history: version.history.map(([pricePaise, from, to]) => ({ pricePaise, from, to })),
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
      productId: products.id,
      product: products.nameEn,
      slug: products.slug,
      status: products.status,
      sku: variants.sku,
      options: sql<Options>`${variants.options}`,
      pricePaise: variants.pricePaise,
      onHand: sql<number>`coalesce(${stock.onHand}, 0)`.mapWith(Number),
      reserved: sql<number>`coalesce(${stock.reserved}, 0)`.mapWith(Number),
      lowAt: sql<number>`coalesce(${stock.lowAt}, 0)`.mapWith(Number),
    })
    .from(variants)
    .innerJoin(products, eq(products.id, variants.productId))
    .leftJoin(stock, eq(stock.variantId, variants.id))
    .where(eq(variants.isActive, true))
    .orderBy(asc(products.nameEn), asc(variants.position));
}

export type StockRow = Awaited<ReturnType<typeof listStock>>[number];
