import { sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { z } from 'zod';
import { findViewer } from '../auth/viewer.ts';
import { withDb } from '../db/client.ts';
import { useLimit } from '../db/queries/limits.ts';
import { deleteAddress, listAddresses, saveAddress } from '../db/queries/addresses.ts';
import { savedSlugs, setSaved } from '../db/queries/saved.ts';
import { AddressInput } from '../domain/address.ts';
import { fieldProblems } from '../domain/fields.ts';
import { problem } from './errors.ts';
import { body, Email, idOf, visitorAddress } from './input.ts';
import type { ApiEnv } from './types.ts';

export const signedIn = defineMiddleware<ApiEnv>(async (c, next) => {
  const viewer = await findViewer(c.env, c.req.raw.headers);
  if (!viewer) return problem(c, 401, 'signIn');
  c.set('viewer', viewer);
  return next();
});

export const shopper = new Hono<ApiEnv>();

shopper.get('/wishlist', signedIn, async (c) =>
  c.json({ slugs: await withDb(c.env.DB, (db) => savedSlugs(db, c.var.viewer.id)) }),
);

const Saving = z.object({ slug: z.string().min(1).max(200), saved: z.boolean() });

shopper.post('/wishlist', signedIn, async (c) => {
  const input = Saving.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'request');
  const { slug, saved } = input.data;
  const done = await withDb(c.env.DB, (db) => setSaved(db, c.var.viewer.id, slug, saved));
  return done ? c.json({ saved }) : problem(c, 404, 'notFound');
});

/* Addresses. Every answer is the whole list, because saving one can change which is used first. */

const addressesOf = async (c: Context<ApiEnv>) =>
  c.json({ addresses: await withDb(c.env.DB, (db) => listAddresses(db, c.var.viewer.id)) });

const storeAddress = async (c: Context<ApiEnv>, existing?: string) => {
  const input = AddressInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  const result = await withDb(c.env.DB, (db) => saveAddress(db, c.var.viewer.id, input.data, existing));
  if (result === 'missing') return problem(c, 404, 'notFound');
  if (result === 'full') return problem(c, 409, 'addressFull');
  return addressesOf(c);
};

shopper.get('/addresses', signedIn, addressesOf);
shopper.post('/addresses', signedIn, (c) => storeAddress(c));
shopper.put('/addresses/:id', signedIn, async (c) => {
  const wanted = idOf(c);
  return wanted ? storeAddress(c, wanted) : problem(c, 404, 'notFound');
});
shopper.delete('/addresses/:id', signedIn, async (c) => {
  const wanted = idOf(c);
  const gone = wanted && (await withDb(c.env.DB, (db) => deleteAddress(db, c.var.viewer.id, wanted)));
  return gone ? addressesOf(c) : problem(c, 404, 'notFound');
});

const Alert = z.object({ sku: z.string().min(1).max(80), email: Email });

shopper.post('/stock-alerts', async (c) => {
  const input = Alert.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'email');
  const { sku, email } = input.data;
  return withDb(c.env.DB, async (db) => {
    for (const key of [`alert:ip:${visitorAddress(c)}`, `alert:email:${email}`]) {
      const limit = await useLimit(db, key, 20, 60);
      if (!limit.allowed) return problem(c, 429, 'tooMany', { minutes: limit.retryMinutes });
    }
    const found = await db.execute(sql`
      select from variants v join products p on p.id = v.product_id
      where v.sku = ${sku} and v.is_active and p.status = 'live'`);
    if (!found.rowCount) return problem(c, 404, 'notFound');
    await db.execute(sql`
      insert into stock_alerts (variant_id, email) select id, ${email} from variants where sku = ${sku}
      on conflict do nothing`);
    // The same answer whether or not this address had already asked, so nobody can check others.
    return c.json({ saved: true });
  });
});
