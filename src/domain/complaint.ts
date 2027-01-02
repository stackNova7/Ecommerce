import { z } from 'zod';
import { t } from '../i18n/index.ts';
import { endOfDay, indiaAhead } from './dates.ts';
import { most, needed, optional } from './fields.ts';
import { orderNumber } from './order.ts';

/* When something is wrong and the order page does not help */

export const complaintTopics = [
  'delivery',
  'product',
  'refund',
  'payment',
  'price',
  'privacy',
  'other',
] as const;
export type ComplaintTopic = (typeof complaintTopics)[number];
export const complaintStatuses = ['open', 'solved'] as const;
export type ComplaintStatus = (typeof complaintStatuses)[number];
export const complaintNumber = /^C\d{8}$/;

/** The lists on the complaints page of admin. Who wrote last decides whose turn it is. */
export const complaintGroups = ['to_answer', 'answered', 'solved'] as const;
export type ComplaintGroup = (typeof complaintGroups)[number];

/*
 * The E-Commerce Rules give the store 48 hours to say that it has the complaint, and one month to
 * solve it.
 */
export const acknowledgeHours = 48;
export const acknowledgeBy = (from: number) => from + acknowledgeHours * 3_600_000;

/** The end of the same day next month, in India. From 31 January that is the last of February. */
export function resolveBy(from: number): number {
  const start = new Date(from + indiaAhead);
  const [year, month] = [start.getUTCFullYear(), start.getUTCMonth()];
  const lastOfNext = new Date(Date.UTC(year, month + 2, 0)).getUTCDate();
  const day = Date.UTC(year, month + 1, Math.min(start.getUTCDate(), lastOfNext));
  return endOfDay(day - indiaAhead, 0);
}

/** Somebody who writes again after the answer is not late just because the month is over. */
const daysAgain = 7;
export const resolveAgainBy = (before: number, now: number) => Math.max(before, endOfDay(now, daysAgain));

const longest = 2000;
export const ComplaintInput = z.object({
  topic: z.enum(complaintTopics, { error: t('input.complaintTopic') }),
  order: optional(20).refine((number) => !number || orderNumber.test(number)),
  text: most(longest).min(1, t('input.complaintText')),
});
export type ComplaintInput = z.infer<typeof ComplaintInput>;

/** `seen` is how many messages were on the screen, so that nobody answers what they have not read. */
const seen = z.number().int().min(0).max(10_000);
export const ComplaintMessage = z.object({ text: needed(longest), seen });
export const ComplaintAnswer = z.object({ text: needed(longest), seen, isLast: z.boolean() });
export type ComplaintAnswer = z.infer<typeof ComplaintAnswer>;
export const ComplaintSeen = z.object({ seen });
