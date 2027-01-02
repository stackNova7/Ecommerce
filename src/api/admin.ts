import { and, eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { z } from 'zod';
import { findViewer, isFresh, staffAccess, type StaffRole } from '../auth/viewer.ts';
import { withDb } from '../db/client.ts';
import { aboutDepartment, aboutProduct } from '../db/queries/about.ts';
import { logged } from '../db/queries/audit.ts';
import { listStock } from '../db/queries/catalogue.ts';
import {
  readDepartments,
  readProducts,
  saveDepartment,
  saveProduct,
  type SaveResult,
} from '../db/queries/products.ts';
import { importRows } from '../db/queries/import.ts';
import { devPhotos } from '../db/schema.ts';
import { largestBatch } from '../domain/import.ts';
import { fieldProblems } from '../domain/fields.ts';
import { checkDetails, DepartmentInput, ProductInput } from '../domain/product-input.ts';
import { t } from '../i18n/index.ts';
import { logError } from '../services/log.ts';
import { pictureType, planUpload, type PrivateFolder } from '../services/photos.ts';
import { sendStockAlerts } from '../services/stock-alerts.ts';
import { problem } from './errors.ts';
import { body, idOf } from './input.ts';
import type { ApiEnv } from './types.ts';

/** Every admin route names the roles that may use it. The page hiding a button is not enough. */
export const staffOnly = (...roles: StaffRole[]) => guard(roles, false);
/** For money that leaves the store: the owner must have signed in within the last hour. */
export const ownerJustNow = () => guard(['owner'], true);

const guard = (roles: StaffRole[], needsFresh: boolean) =>
  defineMiddleware<ApiEnv>(async (c, next) => {
    const viewer = await findViewer(c.env, c.req.raw.headers);
    const access = staffAccess(viewer);
    if (access === 'sign_in' || access === 'sign_in_again') return problem(c, 401, 'signIn');
    if (access === 'not_staff' || !viewer?.role || !roles.includes(viewer.role)) {
      return problem(c, 403, 'staffOnly');
    }
    if (needsFresh && !isFresh(viewer)) return problem(c, 401, 'signInAgain');
    c.set('viewer', viewer);
    return next();
  });

export const admin = new Hono<ApiEnv>();
const owner = staffOnly('owner');

admin.get('/stock', staffOnly('owner', 'packer', 'support'), async (c) =>
  c.json({ items: await withDb(c.env.DB, listStock) }),
);

/* Products */

admin.get('/products/:id', owner, async (c) => {
  const wanted = idOf(c);
  const [product] = wanted ? await withDb(c.env.DB, (db) => readProducts(db, [wanted])) : [];
  return product ? c.json({ product }) : problem(c, 404, 'notFound');
});

const save = async (c: Context<ApiEnv>, existing?: { id: string; changedAt: string }, sent?: unknown) => {
  const input = ProductInput.safeParse(sent);
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  const product = input.data;

  const result = await withDb(
    c.env.DB,
    async (db): Promise<SaveResult | { kind: 'fields'; fields: Record<string, string> }> => {
      const department = (await readDepartments(db)).find((item) => item.id === product.departmentId);
      if (!department) return { kind: 'fields', fields: fieldOf('departmentId', 'input.department') };
      const { kept, problems } = checkDetails(product.attributes, department.details);
      if (Object.keys(problems).length) return { kind: 'fields', fields: problems };
      return logged(
        db,
        c.var.viewer.id,
        'product',
        aboutProduct,
        existing?.id ?? null,
        (tx) => saveProduct(tx, { ...product, attributes: kept }, c.var.viewer.id, existing),
        (saved) => (saved.kind === 'saved' ? saved.id : null),
      );
    },
  );

  switch (result.kind) {
    case 'saved':
      c.executionCtx.waitUntil(alertNow(c.env));
      return c.json({ id: result.id, slug: result.slug });
    case 'missing':
      return problem(c, 404, 'notFound');
    case 'changed':
      return problem(c, 409, 'changed');
    case 'fields':
      return problem(c, 400, 'fields', {}, result.fields);
    default: {
      const text = result.kind === 'sku_taken' ? 'input.skuTaken' : 'input.belowReserved';
      const field = result.kind === 'sku_taken' ? 'sku' : 'onHand';
      const fields: Record<string, string> = {};
      product.versions.forEach((version, index) => {
        if (result.skus.includes(version.sku))
          Object.assign(fields, fieldOf(`versions.${index}.${field}`, text));
      });
      return problem(c, 409, 'fields', {}, fields);
    }
  }
};

admin.post('/products', owner, async (c) => save(c, undefined, await body(c)));

const Change = z.object({ changedAt: z.string(), product: z.unknown() });
admin.put('/products/:id', owner, async (c) => {
  const input = Change.safeParse(await body(c));
  const wanted = idOf(c);
  if (!wanted) return problem(c, 404, 'notFound');
  if (!input.success) return problem(c, 400, 'request');
  return save(c, { id: wanted, changedAt: input.data.changedAt }, input.data.product);
});

/** People waiting for a version hear at once. The timed job sends the rest. */
async function alertNow(env: ApiEnv['Bindings']) {
  try {
    await withDb(env.DB, (db) => sendStockAlerts(db, env));
  } catch (error) {
    logError('Stock alerts failed', error);
  }
}

/* Spreadsheet */

const Part = z.object({
  rows: z
    .array(z.object({ row: z.number().int(), cells: z.record(z.string().max(100), z.string().max(5000)) }))
    .min(1)
    .max(largestBatch),
  save: z.boolean(),
});
admin.post('/import', owner, async (c) => {
  const input = Part.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'request');
  const { rows, save } = input.data;
  const answer = await withDb(c.env.DB, (db) => importRows(db, rows, c.var.viewer.id, save));
  if (save) c.executionCtx.waitUntil(alertNow(c.env));
  return c.json(answer);
});

/* Departments */

admin.get('/departments', owner, async (c) =>
  c.json({ departments: await withDb(c.env.DB, readDepartments) }),
);

const storeDepartment = async (c: Context<ApiEnv>, wanted?: string) => {
  const input = DepartmentInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  const saved = await withDb(c.env.DB, (db) =>
    logged(
      db,
      c.var.viewer.id,
      'department',
      aboutDepartment,
      wanted ?? null,
      (tx) => saveDepartment(tx, input.data, wanted),
      (id) => id,
    ),
  );
  return saved ? c.json({ id: saved }) : problem(c, 404, 'notFound');
};
admin.post('/departments', owner, (c) => storeDepartment(c));
admin.put('/departments/:id', owner, async (c) => {
  const wanted = idOf(c);
  return wanted ? storeDepartment(c, wanted) : problem(c, 404, 'notFound');
});

/* Photos */

admin.post('/photos', owner, async (c) => {
  const plan = await planUpload(c.env, '/api/admin/photos/laptop');
  return plan ? c.json(plan) : problem(c, 503, 'photosOff');
});

const largestPhoto = 8_000_000;

/** On the laptop there is no Cloudinary, so the photo is kept in the database. */
export async function keepOnLaptop(c: Context<ApiEnv>, folder?: PrivateFolder) {
  if (c.env.APP_ENV !== 'local') return problem(c, 404, 'notFound');
  const content = new Uint8Array(await c.req.arrayBuffer());
  const type = content.length <= largestPhoto ? pictureType(content) : null;
  if (!type) return problem(c, 400, 'photo');
  const [photo] = await withDb(c.env.DB, (db) =>
    db
      .insert(devPhotos)
      .values({ type, content, isPrivate: Boolean(folder) })
      .returning({ id: devPhotos.id }),
  );
  return c.json({ source: `${folder ? `zuno/${folder}` : '/api/photos'}/${photo!.id}` });
}
admin.post('/photos/laptop', owner, (c) => keepOnLaptop(c));

export const laptopPhotos = new Hono<ApiEnv>().get('/:id', async (c) => {
  const wanted = c.env.APP_ENV === 'local' ? idOf(c) : null;
  const [photo] = wanted
    ? await withDb(c.env.DB, (db) =>
        db
          .select()
          .from(devPhotos)
          .where(and(eq(devPhotos.id, wanted), eq(devPhotos.isPrivate, false))),
      )
    : [];
  if (!photo) return problem(c, 404, 'notFound');
  return c.body(new Uint8Array(photo.content), 200, {
    'content-type': photo.type,
    'cache-control': 'public, max-age=31536000, immutable',
  });
});

const fieldOf = (name: string, text: 'input.department' | 'input.skuTaken' | 'input.belowReserved') => ({
  [name]: t(text),
});
