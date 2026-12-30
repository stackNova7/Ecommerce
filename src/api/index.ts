import { Hono } from 'hono';
import { withDb } from '../db/client.ts';
import { listZones } from '../db/queries/catalogue.ts';
import { logError } from '../services/log.ts';
import { admin } from './admin.ts';
import { problem } from './errors.ts';
import { login } from './login.ts';
import type { ApiEnv } from './types.ts';

export const api = new Hono<ApiEnv>();

api.use(async (c, next) => {
  // Changes are accepted only from our own pages, so another site cannot act for a signed-in user.
  if (!['GET', 'HEAD'].includes(c.req.method)) {
    const sameSite = c.req.header('origin') === new URL(c.req.url).origin;
    const json = c.req.header('content-type')?.startsWith('application/json');
    if (!sameSite || !json) return problem(c, 403, 'request');
  }
  await next();
  if (!c.res.headers.has('cache-control')) c.header('cache-control', 'private, no-store');
  return;
});

api.get('/delivery/zones', async (c) => {
  const zones = await withDb(c.env.DB_CACHED, listZones);
  c.header('cache-control', c.env.APP_ENV === 'local' ? 'no-store' : 'public, max-age=3600');
  return c.json({ zones });
});

api.route('/login', login);
api.route('/admin', admin);

api.all('*', (c) => problem(c, 404, 'notFoundTitle'));
api.onError((error, c) => {
  logError(`API error ${c.req.method} ${new URL(c.req.url).pathname}`, error);
  return problem(c, 500, 'title');
});
