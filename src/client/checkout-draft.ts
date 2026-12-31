import type { AddressDraft } from '../components/account/AddressFields.tsx';

/**
 * What a guest typed at checkout, kept in this tab only, so closing the payment window or changing
 * the cart does not mean typing it all again. It goes once the order is paid.
 */
const place = 'zuno.checkout';
export type CheckoutDraft = { email: string; address: AddressDraft };

export function readDraft(): Partial<CheckoutDraft> {
  try {
    return (JSON.parse(sessionStorage.getItem(place) ?? 'null') as CheckoutDraft | null) ?? {};
  } catch {
    return {};
  }
}

export function keepDraft(draft: CheckoutDraft | null) {
  try {
    if (draft) sessionStorage.setItem(place, JSON.stringify(draft));
    else sessionStorage.removeItem(place);
  } catch {
    // The browser blocks storage. Checkout still works.
  }
}
