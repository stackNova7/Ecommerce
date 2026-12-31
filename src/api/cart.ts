import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { viewerFrom } from '../auth/viewer.ts';
import { withDb, type Db } from '../db/client.ts';
import {
  addToCart,
  guestCartDays,
  mergeCart,
  readCart,
  setCoupon,
  setPincode,
  setQuantity,
  type CartChange,
  type Holder,
} from '../db/queries/cart.ts';
import { findCoupon, readCartCoupon } from '../db/queries/coupons.ts';
import { listZones } from '../db/queries/delivery.ts';
import { isUsedUp, useLimit } from '../db/queries/limits.ts';
import { mostPerItem, workOutCart, type Cart } from '../domain/cart.ts';
import { couponProblem, couponText } from '../domain/coupon.ts';
import { CouponCode } from '../domain/coupon-input.ts';
import { cleanPincode } from '../domain/delivery.ts';
import { pictureUrl } from '../domain/pictures.ts';
import { t } from '../i18n/index.ts';
import { problem } from './errors.ts';
import { body, visitorAddress } from './input.ts';
import type { ApiEnv } from './types.ts';

const cookie = 'zuno.cart';
/** Many phones share one address in India, so this only stops floods. */
const newCarts = { max: 300, minutes: 60 };
/** Stops someone from trying codes until one works. Right codes are not counted. */
const wrongCodes = { max: 30, minutes: 60 };

const Sku = z.string().min(1).max(40);
const Pincode = z.string().max(20).transform(cleanPincode);
const Adding = z.object({
  sku: Sku,
  quantity: z.number().int().min(1).max(mostPerItem).default(1),
  pincode: Pincode.nullable().default(null),
});
const Changing = z.object({ quantity: z.number().int().min(0).max(mostPerItem) });
const Choosing = z.object({ pincode: Pincode });

export const cart = new Hono<ApiEnv>();

type Visitor = { db: Db; holder: Holder | null };

/** Finds whose cart this is. The first request after signing in brings the browser's cart along. */
function forVisitor(c: Context<ApiEnv>, work: (visitor: Visitor) => Promise<Response>) {
  return withDb(c.env.DB, async (db) => {
    const token = getCookie(c, cookie);
    const tokenHash = token && /^[\w-]{43}$/.test(token) ? await hash(token) : null;
    const viewer = await viewerFrom(db, c.env, c.req.raw.headers);
    if (!viewer) return work({ db, holder: tokenHash ? { tokenHash } : null });
    if (tokenHash) await mergeCart(db, viewer.id, tokenHash);
    if (token) deleteCookie(c, cookie, { path: '/' });
    return work({ db, holder: { userId: viewer.id } });
  });
}

async function hash(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Buffer.from(bytes).toString('hex');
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

/** Gives the browser a token if it needs one, or null when one address asks for too many. */
async function holderFor(c: Context<ApiEnv>, { db, holder }: Visitor): Promise<Holder | null> {
  if (holder) {
    if ('tokenHash' in holder) remember(c, getCookie(c, cookie)!);
    return holder;
  }
  const limit = await useLimit(db, `cart-new:ip:${visitorAddress(c)}`, newCarts.max, newCarts.minutes);
  if (!limit.allowed) return null;
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  remember(c, token);
  return { tokenHash: await hash(token) };
}

const personOf = (holder: Holder | null) => (holder && 'userId' in holder ? holder.userId : null);

async function answer(c: Context<ApiEnv>, db: Db, holder: Holder | null) {
  const held = holder && (await readCart(db, holder));
  const coupon = held?.couponId ? await readCartCoupon(db, held.couponId, personOf(holder)) : null;
  const cart = workOutCart(held?.items ?? [], held?.pincode ?? null, await listZones(db), coupon);
  const shown = (lines: Cart['lines']) =>
    lines.map((line) => ({
      ...line,
      picture: line.picture && {
        ...line.picture,
        source: pictureUrl(line.picture.source, 400, c.env.CLOUDINARY_CLOUD),
      },
    }));
  return c.json({ cart: { ...cart, lines: shown(cart.lines), unavailable: shown(cart.unavailable) } });
}

async function finish(c: Context<ApiEnv>, db: Db, holder: Holder, change: CartChange) {
  switch (change.kind) {
    case 'done':
      return answer(c, db, holder);
    case 'missing':
      return problem(c, 404, 'notFound');
    case 'sold_out':
      return problem(c, 409, 'soldOut');
    case 'full':
      return problem(c, 409, 'cartFull');
    case 'too_many':
      return change.max === mostPerItem
        ? problem(c, 409, 'mostPerItem', { max: change.max })
        : problem(c, 409, 'onlyLeft', { max: change.max });
  }
}

cart.get('/', (c) => forVisitor(c, ({ db, holder }) => answer(c, db, holder)));

cart.post('/items', async (c) => {
  const input = Adding.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'request');
  return forVisitor(c, async (visitor) => {
    const holder = await holderFor(c, visitor);
    if (!holder) return problem(c, 429, 'tooMany', { minutes: newCarts.minutes });
    return finish(c, visitor.db, holder, await addToCart(visitor.db, holder, input.data));
  });
});

cart.put('/items/:sku', async (c) => {
  const input = Changing.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'request');
  return forVisitor(c, async (visitor) => {
    if (!visitor.holder) return problem(c, 404, 'notFound');
    const change = await setQuantity(visitor.db, visitor.holder, c.req.param('sku'), input.data.quantity);
    return finish(c, visitor.db, visitor.holder, change);
  });
});

cart.put('/pincode', async (c) => {
  const pincode = Choosing.safeParse(await body(c)).data?.pincode;
  if (!pincode) return problem(c, 400, 'pincode');
  return forVisitor(c, async (visitor) => {
    // Someone with nothing in the cart gets no cart, so nothing is stored about them.
    if (visitor.holder) await setPincode(visitor.db, visitor.holder, pincode);
    return answer(c, visitor.db, visitor.holder);
  });
});

cart.put('/coupon', async (c) => {
  const code = z.object({ code: CouponCode }).safeParse(await body(c)).data?.code;
  if (!code) return refuseCode(c, t('coupon.unknown'));
  return forVisitor(c, async ({ db, holder }) => {
    const held = holder && (await readCart(db, holder));
    if (!holder || !held?.items.length) return problem(c, 409, 'cartEmpty');

    const key = `coupon:ip:${visitorAddress(c)}`;
    const { usedUp, retryMinutes } = await isUsedUp(db, key, wrongCodes.max, wrongCodes.minutes);
    if (usedUp) return problem(c, 429, 'tooMany', { minutes: retryMinutes });
    const coupon = await findCoupon(db, code, personOf(holder));
    const wrong = coupon ? couponProblem(coupon, Infinity, Date.now()) : ({ kind: 'unknown' } as const);
    if (wrong?.kind === 'unknown') await useLimit(db, key, wrongCodes.max, wrongCodes.minutes);
    if (!coupon || wrong) return refuseCode(c, couponText(wrong ?? { kind: 'unknown' }, code));
    await setCoupon(db, holder, coupon.id);
    return answer(c, db, holder);
  });
});

cart.delete('/coupon', (c) =>
  forVisitor(c, async ({ db, holder }) => {
    if (holder) await setCoupon(db, holder, null);
    return answer(c, db, holder);
  }),
);

/** The reason belongs beside the field, in the same shape as every other form. */
const refuseCode = (c: Context<ApiEnv>, text: string) => problem(c, 400, 'fields', {}, { code: text });
