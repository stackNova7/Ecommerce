import { orderLinkDays } from '../domain/order.ts';
import { isSigned, sign } from './signature.ts';

/** Opens one order without signing in. It is only ever sent to the email of that order. */
export type OrderLink = { number: string; key: string };

/** Worked out from the order, so every email has the same link and nothing has to be stored. */
const about = (id: string) => `order link ${id}`;

export async function orderLink(
  settings: { AUTH_SECRET: string; SITE_URL: string },
  order: { id: string; number: string },
): Promise<string> {
  const key = await sign(about(order.id), settings.AUTH_SECRET);
  return new URL(`/orders/${order.number}?key=${key}`, settings.SITE_URL).href;
}

export async function isOrderKey(
  secret: string,
  order: { id: string; createdAt: Date },
  key: string,
  now = Date.now(),
): Promise<boolean> {
  return (
    now < order.createdAt.getTime() + orderLinkDays * 86_400_000 && isSigned(about(order.id), key, secret)
  );
}
