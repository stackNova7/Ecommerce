import type { Cart } from '../domain/cart.ts';
import type { CashOffer } from '../domain/cash.ts';
import { get } from './api.ts';
import { isSignedIn } from './person.ts';

/**
 * How many pieces are in the cart, noted in this browser so the header can show it on pages that
 * are kept for everyone. The cart itself always comes from the server.
 */
const place = 'zuno.cartCount';
const asked = 'zuno.cartAsked';

export type CartAnswer = { cart: Cart; cash: CashOffer };

export function cartCount(): number {
  try {
    return Math.max(0, Math.floor(Number(localStorage.getItem(place)))) || 0;
  } catch {
    return 0;
  }
}

export function setCartCount(count: number) {
  try {
    localStorage.setItem(place, String(count));
  } catch {
    // The browser blocks storage. The cart page still shows everything.
  }
  dispatchEvent(new CustomEvent<number>('zuno:cart', { detail: count }));
}

/** Once in each tab, because the cart may have changed on another device. */
export async function refreshCartCount() {
  try {
    if (sessionStorage.getItem(asked) || (!isSignedIn() && !cartCount())) return;
    sessionStorage.setItem(asked, '1');
  } catch {
    return;
  }
  const answer = await get<CartAnswer>('/api/cart');
  if (answer.ok) setCartCount(answer.data.cart.count);
}

/** After signing in, the next page asks again: the person may have a cart from before. */
export function forgetCartCount() {
  try {
    sessionStorage.removeItem(asked);
  } catch {
    // Nothing was noted.
  }
}
