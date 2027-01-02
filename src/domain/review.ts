import { z } from 'zod';
import { t } from '../i18n/index.ts';
import { needed, optional } from './fields.ts';
import type { ReturnReason } from './returns.ts';

/* What buyers say about a product */

/** One product of one order. The name is shown with the review, so the buyer chooses it. */
export const ReviewInput = z.object({
  rating: z
    .number({ error: t('input.rating') })
    .int()
    .min(1, t('input.rating'))
    .max(5),
  text: optional(1500),
  name: needed(40),
});
export type ReviewInput = z.infer<typeof ReviewInput>;

/** All that buyers see of someone is what they call themselves. At first that is the first name. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0]!.slice(0, 40);

/**
 * The only reasons to hide a review. That somebody does not like a product is none of them: the
 * law forbids holding back bad reviews.
 */
export const hideReasons = ['insult', 'personal', 'off_topic', 'advert'] as const;
export type HideReason = (typeof hideReasons)[number];
export const HideInput = z.object({ reason: z.enum(hideReasons, { error: t('input.hideReason') }) });
/** Empty takes the reply away. */
export const ReplyInput = z.object({ reply: optional(1000) });

/** The lists on the reviews page of admin. */
export const reviewGroups = ['all', 'low', 'hidden'] as const;
export type ReviewGroup = (typeof reviewGroups)[number];

/** How many reviews gave one star, two stars, and so on. */
export type Ratings = [number, number, number, number, number];
export function ratingOf(ratings: Ratings): { count: number; average: number } | null {
  const count = ratings.reduce((sum, one) => sum + one, 0);
  const stars = ratings.reduce((sum, one, index) => sum + one * (index + 1), 0);
  return count ? { count, average: Math.round((stars / count) * 10) / 10 } : null;
}

/* How often a product comes back */

export type ReturnFacts = {
  /** Pieces that arrived so long ago that they can no longer be sent back. */
  sold: number;
  /** For how many of them each reason was given. */
  reasons: Partial<Record<ReturnReason, number>>;
};
/** With fewer pieces, one unhappy buyer would change the number too much. */
export const leastSold = 30;
const leastReturned = 3;

/** One honest sentence, or null while there is too little to go by. */
export function returnFactsText({ sold, reasons }: ReturnFacts): string | null {
  if (sold < leastSold) return null;
  const list = Object.entries(reasons) as [ReturnReason, number][];
  const returned = list.reduce((sum, [, count]) => sum + count, 0);
  if (!returned) return t('facts.none', { sold });
  const share = Math.round((returned * 100) / sold);
  const often = share ? t('facts.share', { share }) : t('facts.fewer');
  const [reason, count] = list.toSorted((a, b) => b[1] - a[1])[0]!;
  const isClear = returned >= leastReturned && count * 2 > returned;
  return isClear ? t('facts.mostly', { often, reason: t(`facts.reason.${reason}`) }) : `${often}.`;
}
