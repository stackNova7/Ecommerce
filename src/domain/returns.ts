import { z } from 'zod';
import { t } from '../i18n/index.ts';
import { needed, optional } from './fields.ts';
import type { PayMethod } from './order.ts';

/* Sending something back, and the money that follows */

export const returnStatuses = [
  'requested',
  /** The customer may send it, or someone comes for it. */
  'approved',
  'picked_up',
  /** It is here, and somebody has to look at it. */
  'checking',
  'refund_due',
  'refunded',
  'rejected',
  /** It did not pass the check, so the customer gets it again. */
  'sent_back',
] as const;
export type ReturnStatus = (typeof returnStatuses)[number];

/** The only moves there are. */
const moves: Record<ReturnStatus, readonly ReturnStatus[]> = {
  requested: ['approved', 'rejected'],
  // Customers can also bring it or post it themselves. What never arrives is closed.
  approved: ['picked_up', 'checking', 'rejected'],
  picked_up: ['checking'],
  checking: ['refund_due', 'refunded', 'sent_back'],
  refund_due: ['refunded'],
  // Razorpay can say a day later that the bank refused it.
  refunded: ['refund_due'],
  rejected: [],
  sent_back: [],
};
export const canMoveReturn = (from: ReturnStatus, to: ReturnStatus) => moves[from].includes(to);

/** The lists on the returns page of admin, in the order in which work is done. */
export const returnGroups = {
  new: ['requested'],
  coming: ['approved', 'picked_up'],
  to_check: ['checking'],
  to_refund: ['refund_due'],
  done: ['refunded', 'rejected', 'sent_back'],
} as const satisfies Record<string, readonly ReturnStatus[]>;
export type ReturnGroup = keyof typeof returnGroups;
export const returnGroupNames = Object.keys(returnGroups) as ReturnGroup[];

/** When one of these is true the store pays for the delivery too. */
export const faults = ['damaged', 'wrong_item', 'not_as_described'] as const;
export const returnReasons = [...faults, 'too_small', 'too_big', 'changed_mind'] as const;
export type ReturnReason = (typeof returnReasons)[number];
export const isFault = (reason: ReturnReason) => (faults as readonly ReturnReason[]).includes(reason);

export const returnDays = 7;
const day = 86_400_000;
const indiaAhead = 5.5 * 3_600_000;
/** The last moment of a day in India, some days after `time`. */
const endOfDay = (time: number, days: number) =>
  (Math.floor((time + indiaAhead) / day) + days + 1) * day - indiaAhead - 1;

/** Until when something can be sent back: the whole of the seventh day counts. */
export const returnBy = (deliveredAt: number) => endOfDay(deliveredAt, returnDays);

/**
 * The end of a working day, some working days after `from`. Saturdays and Sundays do not count.
 * Public holidays do, because they differ from state to state.
 */
export function workingDays(from: number, count: number): number {
  let left = count;
  let days = 0;
  while (left) {
    days += 1;
    const weekday = new Date(from + indiaAhead + days * day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return endOfDay(from, days);
}
/** By when the money has to be sent. */
export const refundBy = (from: number) => workingDays(from, 2);
/** By when it should be there once it is sent. Razorpay says 5 to 7 working days. */
export const expectedBy = (sentAt: number) => workingDays(sentAt, 7);

/* Money */

type Line = { pricePaise: number; quantity: number; discountPaise: number };

/**
 * What was paid for `count` pieces of a line, after its share of the coupon. `before` is how many
 * pieces of it were paid back earlier. Returning a line in parts gives back exactly what all of it
 * cost.
 */
export function paidFor({ pricePaise, quantity, discountPaise }: Line, count: number, before = 0): number {
  const paid = pricePaise * quantity - discountPaise;
  const upTo = (pieces: number) => Math.floor((paid * pieces) / quantity);
  return upTo(before + count) - upTo(before);
}

/* What the customer sends */

export const mostReturnPhotos = 4;
/** The name that the store gives to a customer's photo before it is sent. */
export const returnPhoto = /^zuno\/returns\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const ReturnInput = z
  .object({
    items: z
      .array(z.object({ sku: z.string().min(1).max(60), quantity: z.number().int().min(1).max(1000) }))
      .min(1, t('input.returnItems'))
      .max(100)
      .refine((items) => new Set(items.map((item) => item.sku)).size === items.length),
    reason: z.enum(returnReasons, { error: t('input.returnReason') }),
    note: optional(500),
    photos: z.array(z.string().regex(returnPhoto)).max(mostReturnPhotos).default([]),
  })
  .refine((input) => !isFault(input.reason) || input.note, {
    path: ['note'],
    message: t('input.returnNote'),
  });
export type ReturnInput = z.infer<typeof ReturnInput>;

/** Something of an order that can still be sent back. */
export type Returnable = {
  sku: string;
  /** How many pieces are not part of a return yet. */
  left: number;
  /** It cannot be sent back just because someone does not like it. */
  onlyFaults: boolean;
};
/** Null when the request fits. */
export function returnProblem(input: ReturnInput, returnable: Returnable[]): 'tooMany' | 'onlyFaults' | null {
  for (const { sku, quantity } of input.items) {
    const item = returnable.find((one) => one.sku === sku);
    if (!item || quantity > item.left) return 'tooMany';
    if (item.onlyFaults && !isFault(input.reason)) return 'onlyFaults';
  }
  return null;
}

/* What staff say */

/** Goes to the customer, so a refusal always has a reason. */
export const AnswerInput = z.object({ answer: needed(500) });
export const ApproveInput = z.object({ answer: optional(500) });
export const PickupInput = z.object({ courier: needed(60), trackingNumber: optional(40) });

/** Good ones are sold again. Damaged ones are paid back and written off. Refused ones go back. */
export const conditions = ['good', 'damaged', 'refused'] as const;
export type Condition = (typeof conditions)[number];
export const CheckInput = z
  .object({
    items: z
      .array(
        z.object({ sku: z.string().max(60), condition: z.enum(conditions, { error: t('input.needed') }) }),
      )
      .min(1),
    answer: optional(500),
  })
  .refine((input) => input.answer || input.items.every((item) => item.condition !== 'refused'), {
    path: ['answer'],
    message: t('input.refusedWhy'),
  });
export type CheckInput = z.infer<typeof CheckInput>;

/** How the money gets back: the way it came, or by UPI when it came in cash. */
export const refundMethods = ['online', 'upi'] as const;
export type RefundMethod = (typeof refundMethods)[number];
export const refundMethodFor = (method: PayMethod): RefundMethod => (method === 'cash' ? 'upi' : 'online');

/* Money by UPI */

/** Such as asha@okicici. Spaces around it are a slip of the thumb. */
export const UpiInput = z.object({
  upi: z
    .string()
    .trim()
    .regex(/^[a-z0-9._-]{2,64}@[a-z][a-z0-9]{1,63}$/i, t('input.upi')),
});
/** Every UPI payment has a number of 12 digits. People copy it with spaces. */
export const PaidInput = z.object({
  reference: z
    .string()
    .transform((text) => text.replace(/\s/g, ''))
    .pipe(z.string().regex(/^\d{12}$/, t('input.upiReference'))),
});

/** Where a refund by UPI stands. Null for one that goes back online. */
export type UpiState = 'needed' | 'refused' | 'given' | 'done';

/** For how long the UPI ID is kept after the money is sent, in case the customer asks. */
export const upiDays = 30;

/** Opens the owner's UPI app with everything filled in. */
export function upiLink(pay: { upi: string; name: string; amountPaise: number; number: string }): string {
  const parts = {
    pa: pay.upi,
    pn: pay.name,
    am: (pay.amountPaise / 100).toFixed(2),
    cu: 'INR',
    tn: `ZUNO ${pay.number}`,
  };
  // Some UPI apps show a plus sign for a space, so spaces are written the long way.
  const text = Object.entries(parts).map(([name, value]) => `${name}=${encodeURIComponent(value)}`);
  return `upi://pay?${text.join('&')}`;
}
