import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Options } from '../../domain/options.ts';
import { toSlug, type DepartmentInput, type ProductInput } from '../../domain/product-input.ts';
import { isDuplicate } from '../../services/log.ts';
import type { Db } from '../client.ts';
import { categories, categoryAttributes, images, products, sellers } from '../schema.ts';

type VersionFields = {
  sku: string;
  options: Options;
  swatch: string | null;
  pricePaise: number;
  mrpPaise: number | null;
  weightGrams: number | null;
  onHand: number;
  reserved: number;
};
type PictureFields = { source: string; alt: string; sku: string | null };

/** Everything the product editor shows. */
export async function readProducts(db: Db, ids: string[]) {
  if (!ids.length) return [];
  const rows = await db
    .select({
      product: products,
      versions: sql<VersionFields[]>`(
        select coalesce(json_agg(json_build_object('sku', v.sku, 'options', v.options, 'swatch', v.swatch,
          'pricePaise', v.price_paise, 'mrpPaise', v.mrp_paise, 'weightGrams', v.weight_grams,
          'onHand', coalesce(s.on_hand, 0), 'reserved', coalesce(s.reserved, 0)) order by v.position), '[]')
        from variants v left join stock s on s.variant_id = v.id
        where v.product_id = products.id and v.is_active)`,
      pictures: sql<PictureFields[]>`(
        select coalesce(json_agg(json_build_object('source', i.source, 'alt', i.alt_en, 'sku', v.sku)
          order by i.position), '[]')
        from images i left join variants v on v.id = i.variant_id and v.is_active
        where i.product_id = products.id)`,
    })
    .from(products)
    .where(inArray(products.id, ids));
  return rows.map(({ product, versions, pictures }) => ({
    id: product.id,
    slug: product.slug,
    name: product.nameEn,
    nameHi: product.nameHi,
    departmentId: product.categoryId,
    description: product.descriptionEn,
    descriptionHi: product.descriptionHi,
    countryOfOrigin: product.countryOfOrigin,
    hsnCode: product.hsnCode,
    isReturnable: product.isReturnable,
    status: product.status,
    attributes: product.attributes ?? {},
    versions,
    pictures,
    changedAt: product.updatedAt.toISOString(),
  }));
}
export type EditorProduct = Awaited<ReturnType<typeof readProducts>>[number];

export type SaveResult =
  | { kind: 'saved'; id: string; slug: string }
  | { kind: 'missing' }
  | { kind: 'changed' }
  | { kind: 'sku_taken'; skus: string[] }
  | { kind: 'below_reserved'; skus: string[] };

/** Undoes everything done so far in a transaction and reports why. */
export class Refused extends Error {
  constructor(readonly result: SaveResult) {
    super(result.kind);
  }
}

/** A web address that is not taken: "table-lamp", then "table-lamp-2". */
export async function freeSlugs(db: Db, names: string[]): Promise<string[]> {
  const bases = names.map(toSlug);
  const { rows } = await db.execute<{ slug: string }>(sql`
    select p.slug from products p
    where exists (select from unnest(${sql.param([...new Set(bases)])}::text[]) b
      where p.slug = b or (starts_with(p.slug, b || '-') and substr(p.slug, length(b) + 2) ~ '^[0-9]+$'))`);
  const taken = new Set(rows.map((row) => row.slug));
  return bases.map((base) => freeName(base, taken));
}

/** Adds a number when the name is taken, and takes the result. */
function freeName(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  taken.add(name);
  return name;
}

/** Numbers the SKUs the owner did not type, so they never clash with another product. */
async function finishSkus(db: Db, input: ProductInput): Promise<ProductInput> {
  const bases = input.versions.filter((version) => version.suggested).map((version) => version.sku);
  if (!bases.length) return input;
  const { rows } = await db.execute<{ sku: string }>(sql`
    select v.sku from variants v
    where exists (select from unnest(${sql.param(bases)}::text[]) b where v.sku = b or starts_with(v.sku, b || '-'))`);
  const typed = input.versions.filter((version) => !version.suggested).map((version) => version.sku);
  const taken = new Set([...typed, ...rows.map((row) => row.sku)]);
  const names = new Map(bases.map((base) => [base, freeName(base, taken)]));
  return {
    ...input,
    versions: input.versions.map((version) =>
      version.suggested ? { ...version, sku: names.get(version.sku)! } : version,
    ),
    pictures: input.pictures.map((picture) => ({
      ...picture,
      sku: picture.sku && (names.get(picture.sku) ?? picture.sku),
    })),
  };
}

export async function sellerId(db: Db): Promise<string> {
  const [seller] = await db.select({ id: sellers.id }).from(sellers).orderBy(asc(sellers.createdAt)).limit(1);
  if (seller) return seller.id;
  const [added] = await db.insert(sellers).values({ name: 'ZUNO' }).returning({ id: sellers.id });
  return added!.id;
}

/**
 * Saves a whole product as the editor shows it: the product, its versions, pictures and stock.
 * `changedAt` is what the editor last read, so two people cannot overwrite each other unseen.
 */
export async function saveProduct(
  db: Db,
  sent: ProductInput,
  staffId: string,
  existing?: { id: string; changedAt: string },
): Promise<SaveResult> {
  let input = sent;
  try {
    return await db.transaction(async (tx) => {
      input = await finishSkus(tx, sent);
      const fields = {
        categoryId: input.departmentId,
        nameEn: input.name,
        nameHi: input.nameHi,
        descriptionEn: input.description,
        descriptionHi: input.descriptionHi,
        attributes: input.attributes,
        countryOfOrigin: input.countryOfOrigin,
        hsnCode: input.hsnCode,
        isReturnable: input.isReturnable,
        status: input.status,
      };
      let id: string;
      let slug: string;
      if (existing) {
        const [now] = await tx
          .select({ slug: products.slug, updatedAt: products.updatedAt })
          .from(products)
          .where(eq(products.id, existing.id))
          .for('update');
        if (!now) throw new Refused({ kind: 'missing' });
        if (now.updatedAt.toISOString() !== existing.changedAt) throw new Refused({ kind: 'changed' });
        await tx.update(products).set(fields).where(eq(products.id, existing.id));
        id = existing.id;
        slug = now.slug;
      } else {
        slug = (await freeSlugs(tx, [input.name]))[0]!;
        const [added] = await tx
          .insert(products)
          .values({ ...fields, slug, sellerId: await sellerId(tx) })
          .returning({ id: products.id });
        id = added!.id;
      }

      const skus = input.versions.map((version) => version.sku);
      for (const { sku, was } of input.versions) {
        if (was && was !== sku) {
          await tx.execute(sql`update variants set sku = ${sku} where product_id = ${id} and sku = ${was}`);
        }
      }
      // A removed version that comes back still has its old stock, which the editor did not show.
      const { rows: held } = await tx.execute<{ sku: string; onHand: number }>(sql`
        select v.sku, s.on_hand as "onHand" from variants v join stock s on s.variant_id = v.id
        where v.product_id = ${id} and v.sku = any(${sql.param(skus)})`);
      const before = (version: ProductInput['versions'][number]) =>
        version.was ? version.onHandBefore : (held.find((row) => row.sku === version.sku)?.onHand ?? 0);
      const versions = input.versions.map((version, position) => ({
        product: id,
        position,
        sku: version.sku,
        options: version.options,
        swatch: version.options.colour ? version.swatch : null,
        price: version.pricePaise,
        mrp: version.mrpPaise,
        weight: version.weightGrams,
        change: version.onHand - before(version),
      }));
      // Old orders still point at a removed version, so it is only switched off.
      await tx.execute(sql`
        update variants set is_active = false, updated_at = now()
        where product_id = ${id} and is_active and sku <> all(${sql.param(skus)})`);
      await writeVersions(tx, versions, staffId);

      await tx.delete(images).where(eq(images.productId, id));
      if (input.pictures.length) {
        await tx.execute(sql`
          insert into images (product_id, variant_id, source, alt_en, position)
          select ${id}, (select v.id from variants v where v.sku = r.sku and v.product_id = ${id}), r.source, r.alt, r.position
          from jsonb_to_recordset(${JSON.stringify(
            input.pictures.map((picture, position) => ({ ...picture, position })),
          )}::jsonb) as r(source text, alt text, sku text, position int)`);
      }
      return { kind: 'saved', id, slug };
    });
  } catch (error) {
    if (error instanceof Refused) return error.result;
    // Only a corrected SKU that is already in use can collide here.
    if (isDuplicate(error)) {
      const corrected = input.versions.filter(({ sku, was }) => was && was !== sku);
      return { kind: 'sku_taken', skus: corrected.map((version) => version.sku) };
    }
    throw error;
  }
}

export type VersionRow = {
  product: string;
  position: number | null;
  sku: string;
  options: Options;
  swatch: string | null;
  price: number;
  mrp: number | null;
  weight: number | null;
  /** Added to the stock on hand. */
  change: number;
};

/** Adds or updates many versions and their stock in a few steps, however many there are. */
export async function writeVersions(tx: Db, versions: VersionRow[], staffId: string) {
  const rows = sql`jsonb_to_recordset(${JSON.stringify(versions)}::jsonb) as r(product uuid, position int, sku text,
    options jsonb, swatch text, price int, mrp int, weight int, change int)`;
  const taken = await tx.execute<{ sku: string }>(sql`
    select v.sku from variants v join ${rows} on r.sku = v.sku where v.product_id <> r.product`);
  if (taken.rowCount) throw new Refused({ kind: 'sku_taken', skus: taken.rows.map((row) => row.sku) });

  await tx.execute(sql`
    insert into variants as v (product_id, sku, options, swatch, price_paise, mrp_paise, weight_grams, position)
    select r.product, r.sku, r.options, r.swatch, r.price, r.mrp, r.weight, coalesce(r.position, 0) from ${rows}
    on conflict (sku) do update set options = excluded.options, swatch = excluded.swatch,
      price_paise = excluded.price_paise, mrp_paise = excluded.mrp_paise, weight_grams = excluded.weight_grams,
      position = excluded.position, is_active = true, updated_at = now()
    where v.product_id = excluded.product_id`);
  await tx.execute(sql`
    insert into stock (variant_id) select v.id from variants v join ${rows} on r.sku = v.sku on conflict do nothing`);
  const short = await tx.execute<{ sku: string }>(sql`
    select v.sku from stock s join variants v on v.id = s.variant_id join ${rows} on r.sku = v.sku
    where r.change <> 0 and s.on_hand + r.change < s.reserved for update of s`);
  if (short.rowCount) throw new Refused({ kind: 'below_reserved', skus: short.rows.map((row) => row.sku) });
  await tx.execute(sql`
    with changed as (
      update stock s set on_hand = s.on_hand + r.change, updated_at = now()
      from variants v join ${rows} on r.sku = v.sku
      where v.id = s.variant_id and r.change <> 0
      returning s.variant_id, r.change
    )
    insert into stock_movements (variant_id, change, reason, user_id)
    select variant_id, change, case when change > 0 then 'received' else 'corrected' end, ${staffId} from changed`);
}

/* Departments */

export async function readDepartments(db: Db) {
  const departments = await db
    .select({
      id: categories.id,
      slug: categories.slug,
      name: categories.nameEn,
      nameHi: categories.nameHi,
      position: categories.position,
      products: sql<number>`(select count(*)::int from products p where p.category_id = categories.id)`,
    })
    .from(categories)
    .orderBy(asc(categories.position), asc(categories.nameEn));
  const details = await db
    .select({
      departmentId: categoryAttributes.categoryId,
      key: categoryAttributes.key,
      label: categoryAttributes.labelEn,
      type: categoryAttributes.type,
      unit: categoryAttributes.unit,
      choices: categoryAttributes.choices,
      isFilter: categoryAttributes.isFilter,
    })
    .from(categoryAttributes)
    .orderBy(asc(categoryAttributes.position));
  return departments.map((department) => ({
    ...department,
    details: details
      .filter((detail) => detail.departmentId === department.id)
      .map(({ departmentId: _, choices, ...detail }) => ({ ...detail, choices: choices ?? [] })),
  }));
}
export type EditorDepartment = Awaited<ReturnType<typeof readDepartments>>[number];

export async function saveDepartment(db: Db, input: DepartmentInput, id?: string): Promise<string | null> {
  return db.transaction(async (tx) => {
    const fields = { nameEn: input.name, nameHi: input.nameHi, position: input.position };
    if (id) {
      const changed = await tx.update(categories).set(fields).where(eq(categories.id, id));
      if (!changed.rowCount) return null;
    } else {
      const slug = toSlug(input.name);
      const { rows } = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from categories where slug = ${slug} or slug ~ ${`^${slug}-[0-9]+$`}`);
      const [added] = await tx
        .insert(categories)
        .values({ ...fields, slug: rows[0]!.n ? `${slug}-${rows[0]!.n + 1}` : slug })
        .returning({ id: categories.id });
      id = added!.id;
    }

    const before = await tx
      .select({ key: categoryAttributes.key })
      .from(categoryAttributes)
      .where(eq(categoryAttributes.categoryId, id));
    const keys = new Set(input.details.map((detail) => detail.key).filter((key) => key !== null));
    for (const { key } of before) {
      if (keys.has(key)) continue;
      await tx
        .delete(categoryAttributes)
        .where(and(eq(categoryAttributes.categoryId, id), eq(categoryAttributes.key, key)));
      await tx.execute(sql`update products set attributes = attributes - ${key}::text
        where category_id = ${id} and attributes ? ${key}::text`);
    }
    for (const [position, detail] of input.details.entries()) {
      const { key: known, label, choices, ...rest } = detail;
      let key = known && before.some((item) => item.key === known) ? known : null;
      if (!key) {
        const base = toSlug(label).replaceAll('-', '_').slice(0, 36);
        key = base;
        for (let n = 2; keys.has(key); n++) key = `${base}_${n}`;
        keys.add(key);
      }
      const values = {
        ...rest,
        labelEn: label,
        choices: detail.type === 'choice' ? choices : null,
        position,
      };
      await tx
        .insert(categoryAttributes)
        .values({ ...values, key, categoryId: id })
        .onConflictDoUpdate({ target: [categoryAttributes.categoryId, categoryAttributes.key], set: values });
    }
    return id;
  });
}
