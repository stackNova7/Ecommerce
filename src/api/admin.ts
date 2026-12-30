import { Hono } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { findViewer, staffAccess, type StaffRole } from '../auth/viewer.ts';
import { withDb } from '../db/client.ts';
import { listStock } from '../db/queries/catalogue.ts';
import { problem } from './errors.ts';
import type { ApiEnv } from './types.ts';

/** Every admin route names the roles that may use it. The page hiding a button is not enough. */
export const staffOnly = (...roles: StaffRole[]) =>
  defineMiddleware<ApiEnv>(async (c, next) => {
    const viewer = await withDb(c.env.DB, (db) => findViewer(db, c.env, c.req.raw.headers));
    const access = staffAccess(viewer);
    if (access === 'sign_in' || access === 'sign_in_again') return problem(c, 401, 'signIn');
    if (access === 'not_staff' || !viewer?.role || !roles.includes(viewer.role)) {
      return problem(c, 403, 'staffOnly');
    }
    c.set('viewer', viewer);
    return next();
  });

export const admin = new Hono<ApiEnv>();

admin.get('/stock', staffOnly('owner', 'packer', 'support'), async (c) =>
  c.json({ items: await withDb(c.env.DB, listStock) }),
);
