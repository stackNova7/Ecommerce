import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import { perPage, searchWords, type Detail, type ShopQuery } from '../../domain/shop.ts';
import type { Db } from '../client.ts';
import { categories, categoryAttributes } from '../schema.ts';
import type { Picture } from './catalogue.ts';

export type Department = { slug: string; name: string };

/** Departments with something on sale. */
export async function listDepartments(db: Db): Promise<Department[]> {
  return db
    .select({ slug: categories.slug, name: categories.nameEn })
    .from(categories)
    .where(sql`exists (select from products p where p.category_id = ${categories.id} and p.status = 'live')`)
    .orderBy(asc(categories.position), asc(categories.nameEn));
}

/** The details a department can be filtered by. */
export async function listFilters(db: Db, department: string): Promise<Detail[]> {
  return db
    .select({
      key: categoryAttributes.key,
      label: categoryAttributes.labelEn,
      type: categoryAttributes.type,
      unit: categoryAttributes.unit,
      choices: categoryAttributes.choices,
    })
    .from(categoryAttributes)
    .innerJoin(categories, eq(categories.id, categoryAttributes.categoryId))
    .where(and(eq(categories.slug, department), eq(categoryAttributes.isFilter, true)))
    .orderBy(asc(categoryAttributes.position), asc(categoryAttributes.labelEn));
}

/** Colours and countries that would find something, so no filter leads to an empty page. */
export async function listChoices(db: Db, department: string | null) {
  const result = await db.execute<{ colours: string[] | null; origins: string[] | null }>(sql`
    select array_agg(distinct v.options->>'colour' order by v.options->>'colour')
             filter (where v.options->>'colour' <> '') as colours,
           array_agg(distinct p.country_of_origin order by p.country_of_origin) as origins
    from products p
    join categories c on c.id = p.category_id
    join variants v on v.product_id = p.id and v.is_active
    where p.status = 'live' and (${department}::text is null or c.slug = ${department})`);
  const row = result.rows[0];
  return { colours: row?.colours ?? [], origins: row?.origins ?? [] };
}

export type ShopItem = {
  slug: string;
  name: string;
  pricePaise: number;
  /** Set when the filters chose one version, so its picture, price and link agree. */
  sku: string | null;
  picture: Picture | null;
};
export type ShopResults = { items: ShopItem[]; total: number; exact: boolean };

// How alike a word must be to count, from 0 to 1, and how close to the best result a product must
// come. "botle" and "bottle" score 0.63, "botle" and "kettle" 0.33.
const likeEnough = 0.4;
const nearBest = 0.6;

/** Products on sale that fit the query. A product fits when one of its versions fits every filter. */
export async function findProducts(
  db: Db,
  department: string | null,
  query: ShopQuery,
): Promise<ShopResults> {
  const version: SQL[] = [sql`v.product_id = p.id`, sql`v.is_active`];
  if (query.minPaise !== null) version.push(sql`v.price_paise >= ${query.minPaise}`);
  if (query.maxPaise !== null) version.push(sql`v.price_paise <= ${query.maxPaise}`);
  if (query.inStock) version.push(sql`s.on_hand > s.reserved`);
  if (query.colours.length) version.push(sql`v.options->>'colour' = any(${sql.param(query.colours)})`);
  const chosen = version.length > 2;

  const product: SQL[] = [sql`p.status = 'live'`];
  if (department) product.push(sql`c.slug = ${department}`);
  if (query.origins.length) product.push(sql`p.country_of_origin = any(${sql.param(query.origins)})`);
  for (const filter of query.details) {
    const value = sql`p.attributes->>${filter.key}::text`;
    if (filter.type === 'choice') product.push(sql`${value} = any(${sql.param(filter.anyOf)})`);
    if (filter.type === 'yes_no') product.push(sql`${value} = 'true'`);
    if (filter.type === 'number') {
      const number = sql`case when jsonb_typeof(p.attributes->${filter.key}::text) = 'number' then (${value})::numeric end`;
      if (filter.min !== null) product.push(sql`${number} >= ${filter.min}`);
      if (filter.max !== null) product.push(sql`${number} <= ${filter.max}`);
    }
  }

  const words = searchWords(query.search);
  // Each word scores how well it matches somewhere in the product's text. The product gets the average.
  const score = words.length
    ? sql`(${sql.join(
        words.map(
          (word) =>
            sql`case when strpos(p.search_text, ${word}) > 0 then 1 else word_similarity(${word}, p.search_text) end`,
        ),
        sql` + `,
      )}) / ${words.length}::real`
    : sql`1::real`;

  const order = {
    best: sql`score desc, name`,
    newest: sql`created_at desc, name`,
    price_low: sql`price_paise, name`,
    price_high: sql`price_paise desc, name`,
  }[query.sort];

  const result = await db.execute<{
    slug: string;
    name: string;
    price_paise: number;
    sku: string;
    picture: Picture | null;
    total: number;
    best: number;
  }>(sql`
    with found as (
      select p.id, p.slug, p.name_en as name, p.created_at, v.id as version, v.sku, v.price_paise, ${score} as score
      from products p
      join categories c on c.id = p.category_id
      cross join lateral (
        select v.id, v.sku, v.price_paise from variants v left join stock s on s.variant_id = v.id
        where ${sql.join(version, sql` and `)} order by v.price_paise, v.position limit 1) v
      where ${sql.join(product, sql` and `)}
    ), scored as (select *, max(score) over () as best from found)
    select slug, name, price_paise, sku, best, count(*) over ()::int as total,
      (select json_build_object('source', i.source, 'alt', i.alt_en) from images i
        where i.product_id = scored.id
        order by (${chosen} and i.variant_id = scored.version) is true desc, i.position limit 1) as picture
    from scored
    where score >= ${likeEnough} and score >= best * ${nearBest}
    order by ${order} limit ${perPage} offset ${(query.page - 1) * perPage}`);

  return {
    items: result.rows.map((row) => ({
      slug: row.slug,
      name: row.name,
      pricePaise: row.price_paise,
      sku: chosen ? row.sku : null,
      picture: row.picture,
    })),
    total: result.rows[0]?.total ?? 0,
    exact: (result.rows[0]?.best ?? 1) >= 1,
  };
}
