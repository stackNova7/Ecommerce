export const orderStatuses = [
  'awaiting_payment',
  /** To be paid in cash, and nobody has pressed the link in the email yet. */
  'awaiting_confirmation',
  'confirmed',
  'packed',
  'shipped',
  'delivered',
  /** Nobody took the parcel, and it is here again. */
  'came_back',
  'expired',
  'cancelled',
  'held',
] as const;
export type OrderStatus = (typeof orderStatuses)[number];

export const payMethods = ['online', 'cash'] as const;
export type PayMethod = (typeof payMethods)[number];

/** Why an order has the status it has. */
export const orderReasons = [
  'placed',
  'paid',
  /** A coupon paid for everything, so there was nothing left to pay. */
  'nothing_to_pay',
  /** Paid after the time had run out, while the pieces were still there. */
  'paid_late',
  'not_paid',
  /** The shopper placed another order instead. */
  'replaced',
  'payment_not_started',
  'cash_confirmed',
  /** Nobody pressed the link in time. */
  'not_confirmed',
  'wrong_amount',
  'packed',
  'shipped',
  'delivered',
  'came_back',
  'cancelled_by_customer',
  'cancelled_by_store',
] as const;
export type OrderReason = (typeof orderReasons)[number];

export const refundReasons = [
  'sold_out',
  'ordered_again',
  'paid_twice',
  'wrong_amount',
  /** A cash order was paid online too late: its parcel already asked for cash. */
  'already_packed',
  'cancelled',
  'store_cancelled',
  'came_back',
  'returned',
] as const;
export type RefundReason = (typeof refundReasons)[number];

/** The only moves there are. A paid order never goes back to unpaid. */
const moves: Record<OrderStatus, readonly OrderStatus[]> = {
  awaiting_payment: ['confirmed', 'expired', 'held'],
  awaiting_confirmation: ['confirmed', 'cancelled'],
  expired: ['confirmed'],
  cancelled: ['confirmed'],
  held: ['cancelled'],
  confirmed: ['packed', 'cancelled'],
  packed: ['shipped', 'cancelled'],
  shipped: ['delivered', 'came_back'],
  delivered: [],
  came_back: [],
};
export const canMove = (from: OrderStatus, to: OrderStatus) => moves[from].includes(to);

/**
 * Until the parcel leaves. An order that waits for an online payment is not on the list, because it
 * closes by itself within minutes.
 */
export const canCancel = (status: OrderStatus) =>
  status === 'awaiting_confirmation' || status === 'confirmed' || status === 'packed';

/** How long pieces are kept while someone pays, and when Razorpay is asked about it first. */
export const holdMinutes = 15;
export const firstCheckMinutes = 5;
/** A bank can answer this long after the shopper has paid. Razorpay sends anything later back. */
export const latePaymentMinutes = 30;

/** Razorpay does not take less than this. */
export const leastPaymentPaise = 100;

/** Cash orders one person can have waiting, because each one keeps pieces from others for days. */
export const mostUnconfirmed = 3;

/** For how long the link in an email opens its order. After that, by emailed code. */
export const orderLinkDays = 30;

/** For how long the browser that placed a guest order can open it. After that, by emailed code. */
export const guestOrderHours = 24;

type Price = { method: PayMethod; totalPaise: number; cashFeePaise: number };
/** What an order costs when it is paid online. The charge for cash then goes. */
export const onlinePrice = (order: Price) => order.totalPaise - order.cashFeePaise;

/** What the courier asks for at the door. */
export const toCollect = (order: Price) => (order.method === 'cash' ? order.totalPaise : 0);

/** An order in cash can be paid online until it is packed, because then the label asks for cash. */
export const canSwitchToOnline = (order: Price & { status: OrderStatus }) =>
  order.method === 'cash' &&
  (order.status === 'awaiting_confirmation' || order.status === 'confirmed') &&
  onlinePrice(order) >= leastPaymentPaise;

export const orderNumber = /^ZN\d{8}$/;
