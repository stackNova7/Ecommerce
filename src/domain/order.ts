export const orderStatuses = ['awaiting_payment', 'confirmed', 'expired', 'held'] as const;
export type OrderStatus = (typeof orderStatuses)[number];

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
  'wrong_amount',
] as const;
export type OrderReason = (typeof orderReasons)[number];

export const refundReasons = ['sold_out', 'ordered_again', 'paid_twice'] as const;
export type RefundReason = (typeof refundReasons)[number];

/** The only moves there are. A paid order never goes back to unpaid. */
const moves: Record<OrderStatus, readonly OrderStatus[]> = {
  awaiting_payment: ['confirmed', 'expired', 'held'],
  expired: ['confirmed'],
  held: [],
  confirmed: [],
};
export const canMove = (from: OrderStatus, to: OrderStatus) => moves[from].includes(to);

/** How long pieces are kept while someone pays, and when Razorpay is asked about it first. */
export const holdMinutes = 15;
export const firstCheckMinutes = 5;

/** Razorpay does not take less than this. */
export const leastPaymentPaise = 100;

/** For how long the browser that placed a guest order can open it. After that, by emailed code. */
export const guestOrderHours = 24;

export const orderNumber = /^ZN\d{8}$/;
