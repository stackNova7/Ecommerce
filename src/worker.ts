import { cf } from '@astrojs/cloudflare/hono';
import { middleware, pages } from 'astro/hono';
import { Hono, type MiddlewareHandler } from 'hono';
import { api } from './api/index.ts';
import type { ApiEnv } from './api/types.ts';
import { everyMinute } from './jobs.ts';
import { keepPages } from './services/page-store.ts';
import type { Settings } from './settings.ts';

const app = new Hono<ApiEnv>();

app.use(async (c, next) => {
  await next();
  c.header('x-content-type-options', 'nosniff');
  c.header('x-frame-options', 'DENY');
  c.header('referrer-policy', 'strict-origin-when-cross-origin');
  c.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  // The test copy must never appear in search results.
  if (c.env.APP_ENV !== 'live') c.header('x-robots-tag', 'noindex, nofollow');
});

/** A laptop has no clock for the timed jobs, so requests start them there, once a minute at most. */
let lastRun = 0;
app.use(async (c, next) => {
  if (c.env.APP_ENV === 'local' && Date.now() - lastRun > 60_000) {
    lastRun = Date.now();
    c.executionCtx.waitUntil(everyMinute(c.env, new Date(lastRun)));
  }
  return next();
});

app.use(keepPages);
app.route('/api', api);

// The adapter types its settings from cloudflare.config.ts; ours are the same values, named by hand.
app.use(cf() as unknown as MiddlewareHandler<ApiEnv>);
app.use(middleware());
app.use(pages());

export default {
  fetch: app.fetch,
  scheduled: (event: { scheduledTime: number }, env: Settings) =>
    everyMinute(env, new Date(event.scheduledTime)),
};
