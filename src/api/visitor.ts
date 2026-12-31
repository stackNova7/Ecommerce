import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { parse } from 'hono/utils/cookie';
import { viewerFrom, type Viewer } from '../auth/viewer.ts';
import type { Db } from '../db/client.ts';
import { guestCartDays, mergeCart, type Holder } from '../db/queries/cart.ts';
import type { Visitor } from '../db/queries/orders.ts';
import type { OrderLink } from '../services/order-link.ts';
import type { Settings } from '../settings.ts';
import type { ApiEnv } from './types.ts';

const cookie = 'zuno.cart';

const isToken = (token: string | undefined): token is string => /^[\w-]{43}$/.test(token ?? '');

async function hash(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Buffer.from(bytes).toString('hex');
}

/**
 * Whose cart and orders these are: a signed-in person's, or this browser's. The first request
 * after signing in brings the browser's cart along.
 */
export async function visitorFrom(
  c: Context<ApiEnv>,
  db: Db,
): Promise<{ holder: Holder | null; viewer: Viewer | null }> {
  const token = getCookie(c, cookie);
  const tokenHash = isToken(token) ? await hash(token) : null;
  const viewer = await viewerFrom(db, c.env, c.req.raw.headers);
  if (!viewer) return { holder: tokenHash ? { tokenHash } : null, viewer };
  if (tokenHash) await mergeCart(db, viewer.id, tokenHash);
  if (token) deleteCookie(c, cookie, { path: '/' });
  return { holder: { userId: viewer.id }, viewer };
}

/** The same question for a page, which changes nothing. */
export async function pageVisitor(db: Db, settings: Settings, headers: Headers): Promise<Visitor | null> {
  const viewer = await viewerFrom(db, settings, headers);
  if (viewer) return { userId: viewer.id, email: viewer.email };
  const token = parse(headers.get('cookie') ?? '', cookie)[cookie];
  return isToken(token) ? { tokenHash: await hash(token) } : null;
}

/**
 * The page behind the link in an email notes the order here and leaves the key out of its address,
 * so nobody passes the key on by sharing the page.
 */
export const linkCookie = {
  name: 'zuno.order',
  write: ({ number, key }: OrderLink) => `${number}.${key}`,
  settings: (siteUrl: string) =>
    ({
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: siteUrl.startsWith('https:'),
      maxAge: 86_400,
    }) as const,
};
export function linkFrom(headers: Headers): OrderLink | null {
  const [number, key] = (parse(headers.get('cookie') ?? '', linkCookie.name)[linkCookie.name] ?? '').split(
    '.',
  );
  return number && key ? { number, key } : null;
}

function remember(c: Context<ApiEnv>, token: string) {
  setCookie(c, cookie, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: c.env.SITE_URL.startsWith('https:'),
    maxAge: guestCartDays * 86_400,
  });
}

/** Keeps the browser's token for longer, because the cart is being used. */
export const rememberToken = (c: Context<ApiEnv>) => remember(c, getCookie(c, cookie)!);

/** Gives the browser a new token and answers with its hash. */
export async function newToken(c: Context<ApiEnv>): Promise<string> {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  remember(c, token);
  return hash(token);
}
