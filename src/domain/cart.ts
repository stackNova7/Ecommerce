import { couponDiscount, couponProblem, type Coupon, type CouponProblem } from './coupon.ts';
import { findDelivery, lowestCharge, type Zone } from './delivery.ts';
import type { Options } from './options.ts';

export const mostPerItem = 10;
export const mostItems = 50;

/** What the database knows about one thing in a cart. */
export type CartItem = {
  sku: string;
  slug: string;
  name: string;
  options: Options;
  picture: { source: string; alt: string } | null;
  pricePaise: number;
  /** The price when it was added. */
  addedPaise: number;
  wanted: number;
  /** Pieces nobody else has reserved. */
  available: number;
  onSale: boolean;
};

export type CartLine = Pick<CartItem, 'sku' | 'slug' | 'name' | 'options' | 'pricePaise' | 'onSale'> & {
  picture: CartItem['picture'];
  /** Pieces that can be bought now. Zero when it is sold out or no longer sold. */
  quantity: number;
  /** What the shopper asked for, when that is more than there is. */
  wanted: number | null;
  /** The most that can be chosen. */
  max: number;
  /** The earlier price, when it has changed since it was added. */
  wasPaise: number | null;
};

export type CartDelivery =
  | { status: 'unknown'; fromPaise: number }
  | { status: 'not_served' }
  | { status: 'served'; chargePaise: number; daysMin: number; daysMax: number; cashAllowed: boolean };

export type Cart = {
  /** What can be bought now. */
  lines: CartLine[];
  /** Sold out or no longer sold. Shown apart and never counted. */
  unavailable: CartLine[];
  /** Pieces that can be bought now. */
  count: number;
  pincode: string | null;
  delivery: CartDelivery;
  itemsPaise: number;
  /** A coupon stays in the cart while it does not work yet, so the shopper sees what is missing. */
  coupon: { code: string; discountPaise: number; problem: CouponProblem | null } | null;
  /** Items, less the coupon, plus one delivery charge. */
  totalPaise: number;
};

export const mostOf = (available: number) => Math.max(0, Math.min(mostPerItem, available));

/** Works out a cart from prices and stock in the database. Nothing the browser says about money is used. */
export function workOutCart(
  items: CartItem[],
  pincode: string | null,
  zones: Zone[],
  coupon: Coupon | null = null,
  now = Date.now(),
): Cart {
  const all = items.map(({ available, addedPaise, wanted, ...item }): CartLine => {
    const max = item.onSale ? mostOf(available) : 0;
    const quantity = Math.min(wanted, max);
    return {
      ...item,
      quantity,
      max,
      wanted: quantity < wanted ? wanted : null,
      wasPaise: addedPaise === item.pricePaise ? null : addedPaise,
    };
  });
  const lines = all.filter((line) => line.quantity > 0);
  const itemsPaise = lines.reduce((sum, line) => sum + line.pricePaise * line.quantity, 0);
  const problem = coupon && couponProblem(coupon, itemsPaise, now);
  const discountPaise = coupon && !problem ? couponDiscount(coupon, itemsPaise) : 0;
  const delivery = cartDelivery(pincode, zones);
  // One delivery charge for the whole cart, however many things are in it.
  const charge =
    delivery.status === 'served'
      ? delivery.chargePaise
      : delivery.status === 'unknown'
        ? delivery.fromPaise
        : 0;
  return {
    lines,
    unavailable: all.filter((line) => line.quantity === 0),
    count: lines.reduce((sum, line) => sum + line.quantity, 0),
    pincode,
    delivery,
    itemsPaise,
    coupon: coupon && { code: coupon.code, discountPaise, problem },
    totalPaise: lines.length ? itemsPaise - discountPaise + charge : 0,
  };
}

function cartDelivery(pincode: string | null, zones: Zone[]): CartDelivery {
  if (!pincode) return { status: 'unknown', fromPaise: lowestCharge(zones) ?? 0 };
  const answer = findDelivery(pincode, zones);
  if (answer.status !== 'served') return { status: 'not_served' };
  const { chargePaise, daysMin, daysMax, cashAllowed } = answer.zone;
  return { status: 'served', chargePaise, daysMin, daysMax, cashAllowed };
}
