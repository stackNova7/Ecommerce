import { defineMiddleware } from 'hono/handler';
import type { ApiEnv } from '../api/types.ts';
import { pageKey } from '../domain/page-key.ts';

const seconds = 60;

/**
 * Keeps finished catalogue pages for a minute, so a busy page is built once and not for each
 * visitor. Building needs the database and much more processor time than handing out a copy.
 */
export const keepPages = defineMiddleware<ApiEnv>(async (c, next) => {
  const release = c.env.RELEASE?.id;
  const key = release && !import.meta.env.DEV ? pageKey(c.req.method, c.req.url, release) : null;
  if (!key) return next();

  const store = (caches as unknown as { default: Cache }).default;
  const kept = await store.match(key);
  if (kept) {
    const page = new Response(kept.body, kept);
    page.headers.set('cache-control', page.headers.get('x-browser-cache') ?? 'no-cache');
    page.headers.delete('x-browser-cache');
    page.headers.set('x-page', 'kept');
    return page;
  }

  await next();
  if (c.res.status !== 200 || c.res.headers.has('set-cookie')) return;
  const browserCache = c.res.headers.get('cache-control') ?? 'no-cache';
  const copy = new Response(c.res.clone().body, c.res);
  copy.headers.set('cache-control', `public, max-age=${seconds}`);
  copy.headers.set('x-browser-cache', browserCache);
  c.executionCtx.waitUntil(store.put(key, copy));
  c.header('cache-control', browserCache);
  c.header('x-page', 'new');
  return;
});
