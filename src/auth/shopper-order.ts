import type { AstroGlobal } from 'astro';
import { linkFrom, pageVisitor } from '../api/visitor.ts';
import { withDb, type Db } from '../db/client.ts';
import { settings } from '../server.ts';
import { findFor, type Found } from '../services/order-page.ts';

/**
 * Pages about one order start here. It opens for whoever may open the order: by being signed in,
 * by the link in an email, or in the browser that placed it. Answers with what the page reads, or
 * with the page to show instead.
 */
export async function openShopperOrder<T>(
  astro: AstroGlobal,
  read: (db: Db, found: Found) => Promise<T>,
): Promise<{ number: string; data: T } | Response> {
  const number = astro.params.number!;
  const { headers } = astro.request;
  astro.response.headers.set('cache-control', 'private, no-store');
  return withDb(settings.DB, async (db) => {
    const visitor = await pageVisitor(db, settings, headers);
    const found = await findFor(db, settings, { visitor, link: linkFrom(headers) }, number);
    if (found) return { number, data: await read(db, found) };
    // The number alone opens nothing. Signing in with the email of the order does.
    if (visitor && 'userId' in visitor) return astro.rewrite('/404');
    return astro.redirect(`/login?next=${encodeURIComponent(astro.url.pathname)}`);
  });
}
