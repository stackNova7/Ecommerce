import { sql } from 'drizzle-orm';
import {
  readRows,
  type KnownSku,
  type ReadProduct,
  type RowProblem,
  type SheetRow,
} from '../../domain/import.ts';
import { t } from '../../i18n/index.ts';
import type { Db } from '../client.ts';
import { aboutProducts } from './about.ts';
import { note } from './audit.ts';
import { freeSlugs, readDepartments, readProducts, Refused, writeVersions } from './products.ts';
import { sellerId } from './seller.ts';

export type ImportAnswer = {
  added: number;
  changed: number;
  problems: RowProblem[];
  /** Every row of a product with a problem. */
  leftOut: number[];
};

/**
 * Checks one part of a spreadsheet and, when asked, saves the products that have no problem.
 * However many products there are, it takes the same few steps in the database.
 */
export async function importRows(
  db: Db,
  rows: SheetRow[],
  staffId: string,
  save: boolean,
): Promise<ImportAnswer> {
  try {
    return await db.transaction(async (tx) => {
      const wanted = rows.map((row) => row.cells['sku']?.toUpperCase() ?? '');
      const { rows: skus } = await tx.execute<KnownSku>(sql`
        select v.sku, v.product_id as "productId", coalesce(s.on_hand, 0) as "onHand",
          coalesce(s.reserved, 0) as reserved
        from variants v left join stock s on s.variant_id = v.id
        where v.sku = any(${sql.param(wanted)})`);
      const ids = [...new Set(skus.map((item) => item.productId))];
      if (save && ids.length) {
        // Two saves of the same product wait for each other.
        await tx.execute(
          sql`select from products where id = any(${sql.param(ids)}::uuid[]) order by id for update`,
        );
      }
      const known = { skus, products: await readProducts(tx, ids), departments: await readDepartments(tx) };
      const { products, problems, leftOut } = readRows(rows, known);
      const changed = products.filter((product) => product.existing).length;
      if (save && products.length) {
        const before = await aboutProducts(tx, ids);
        const saved = await write(tx, products, staffId);
        const after = await aboutProducts(tx, saved);
        const pairs = saved.map((id) => ({ before: before.get(id) ?? null, after: after.get(id) ?? null }));
        await note(tx, staffId, 'product', pairs);
      }
      return { added: products.length - changed, changed, problems, leftOut };
    });
  } catch (error) {
    // An order took stock, or another product took a SKU, in the moment since the check.
    if (error instanceof Refused && 'skus' in error.result) {
      const { kind, skus } = error.result;
      const message = t(kind === 'sku_taken' ? 'input.skuTaken' : 'input.belowReserved');
      const column = t(kind === 'sku_taken' ? 'column.sku' : 'column.stock');
      const problems = rows
        .filter((row) => skus.includes(row.cells['sku']?.toUpperCase() ?? ''))
        .map(({ row }) => ({ row, column, message }));
      return { added: 0, changed: 0, problems, leftOut: rows.map(({ row }) => row) };
    }
    throw error;
  }
}

/** Answers with the ids of the products. */
async function write(tx: Db, list: ReadProduct[], staffId: string): Promise<string[]> {
  const added = list.filter((product) => !product.existing);
  const slugs = await freeSlugs(
    tx,
    added.map((product) => product.input.name),
  );
  const records = list.map((product) => {
    const { versions: _versions, pictures: _pictures, ...fields } = product.input;
    return {
      ...fields,
      id: product.existing?.id ?? crypto.randomUUID(),
      slug: product.existing?.slug ?? slugs[added.indexOf(product)]!,
    };
  });
  // Existing products have an id that is already there, so they are updated.
  await tx.execute(sql`
    insert into products as p (id, slug, seller_id, category_id, name_en, name_hi, description_en, description_hi,
      attributes, country_of_origin, hsn_code, is_returnable, status)
    select id, slug, ${await sellerId(tx)}, "departmentId", name, "nameHi", description, "descriptionHi",
      attributes, "countryOfOrigin", "hsnCode", "isReturnable", status::product_status
    from jsonb_to_recordset(${JSON.stringify(records)}::jsonb) as r(id uuid, slug text, "departmentId" uuid,
      name text, "nameHi" text, description text, "descriptionHi" text, attributes jsonb,
      "countryOfOrigin" text, "hsnCode" text, "isReturnable" boolean, status text)
    on conflict (id) do update set category_id = excluded.category_id, name_en = excluded.name_en,
      name_hi = excluded.name_hi, description_en = excluded.description_en,
      description_hi = excluded.description_hi, attributes = excluded.attributes,
      country_of_origin = excluded.country_of_origin, hsn_code = excluded.hsn_code,
      is_returnable = excluded.is_returnable, status = excluded.status, updated_at = now()`);

  const versions = list.flatMap(({ input, skus }, index) =>
    input.versions.flatMap((version, position) =>
      skus.includes(version.sku)
        ? [
            {
              product: records[index]!.id,
              position,
              sku: version.sku,
              options: version.options,
              swatch: version.swatch,
              price: version.pricePaise,
              mrp: version.mrpPaise,
              weight: version.weightGrams,
              change: version.onHand - version.onHandBefore,
            },
          ]
        : [],
    ),
  );
  await writeVersions(tx, versions, staffId);
  return records.map((record) => record.id);
}
