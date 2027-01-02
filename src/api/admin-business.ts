import { Hono } from 'hono';
import { withDb } from '../db/client.ts';
import { aboutBusiness } from '../db/queries/about.ts';
import { loggedOnly } from '../db/queries/audit.ts';
import { readSeller, saveSeller } from '../db/queries/seller.ts';
import { fieldProblems } from '../domain/fields.ts';
import { SellerInput } from '../domain/invoice.ts';
import { staffOnly } from './admin.ts';
import { problem } from './errors.ts';
import { body } from './input.ts';
import type { ApiEnv } from './types.ts';

export const adminBusiness = new Hono<ApiEnv>();
const owner = staffOnly('owner');

adminBusiness.get('/business', owner, async (c) => c.json({ business: await withDb(c.env.DB, readSeller) }));

adminBusiness.put('/business', owner, async (c) => {
  const input = SellerInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  await withDb(c.env.DB, (db) =>
    loggedOnly(db, c.var.viewer.id, 'business', aboutBusiness, (tx) => saveSeller(tx, input.data)),
  );
  return c.json({ saved: true });
});
