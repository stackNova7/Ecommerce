import { t } from '../i18n/index.ts';
import { formatRupees } from './money.ts';
import { shortDate } from './price-history.ts';

export type CouponKind = 'percent' | 'amount';

/** A coupon with how often it was used. Times are in milliseconds. */
export type Coupon = {
  code: string;
  kind: CouponKind;
  /** A whole percentage, or paise. */
  value: number;
  minimumPaise: number;
  /** The most a percentage may take off. */
  capPaise: number | null;
  startsAt: number;
  /** The first moment it no longer works. */
  endsAt: number | null;
  maxUses: number | null;
  maxPerPerson: number | null;
  isActive: boolean;
  uses: number;
  /** Null for a guest. Checkout checks the email of a guest before the order is placed. */
  usesByPerson: number | null;
};

export type CouponProblem =
  | { kind: 'unknown' | 'used_up' | 'used_by_you' }
  | { kind: 'not_started' | 'ended'; at: number }
  | { kind: 'minimum'; missingPaise: number };

/** Why a coupon gives nothing for these items at this moment, or null when it works. */
export function couponProblem(coupon: Coupon, itemsPaise: number, now: number): CouponProblem | null {
  if (!coupon.isActive) return { kind: 'unknown' };
  if (now < coupon.startsAt) return { kind: 'not_started', at: coupon.startsAt };
  if (coupon.endsAt !== null && now >= coupon.endsAt) return { kind: 'ended', at: coupon.endsAt - 1 };
  if (coupon.maxUses !== null && coupon.uses >= coupon.maxUses) return { kind: 'used_up' };
  if (coupon.maxPerPerson !== null && (coupon.usesByPerson ?? 0) >= coupon.maxPerPerson) {
    return { kind: 'used_by_you' };
  }
  if (itemsPaise < coupon.minimumPaise) {
    return { kind: 'minimum', missingPaise: coupon.minimumPaise - itemsPaise };
  }
  return null;
}

/** A coupon takes money off the items only, never off delivery, and never more than they cost. */
export function couponDiscount(coupon: Coupon, itemsPaise: number): number {
  const off = coupon.kind === 'percent' ? Math.round((itemsPaise * coupon.value) / 100) : coupon.value;
  return Math.min(off, itemsPaise, coupon.kind === 'percent' ? (coupon.capPaise ?? Infinity) : Infinity);
}

/**
 * Shares a discount over the lines of an order in proportion to what each costs, so a return gives
 * back what was really paid. Leftover paise go to the largest lines, so the shares always add up.
 */
export function splitDiscount(linePaise: number[], discountPaise: number): number[] {
  const total = linePaise.reduce((sum, paise) => sum + paise, 0);
  if (discountPaise < 0 || discountPaise > total) throw new Error('A discount must fit the items');
  if (total === 0) return linePaise.map(() => 0);
  const shares = linePaise.map((paise) =>
    // Whole-number arithmetic, because a large order times a large discount is beyond exact decimals.
    Number((BigInt(paise) * BigInt(discountPaise)) / BigInt(total)),
  );
  let left = discountPaise - shares.reduce((sum, share) => sum + share, 0);
  const largestFirst = linePaise.map((_, index) => index).sort((a, b) => linePaise[b]! - linePaise[a]!);
  for (const index of largestFirst) {
    if (left === 0) break;
    if (shares[index]! < linePaise[index]!) {
      shares[index]! += 1;
      left -= 1;
    }
  }
  return shares;
}

export function couponText(problem: CouponProblem, code: string): string {
  switch (problem.kind) {
    case 'unknown':
      return t('coupon.unknown');
    case 'used_up':
      return t('coupon.usedUp', { code });
    case 'used_by_you':
      return t('coupon.usedByYou', { code });
    case 'not_started':
      return t('coupon.notStarted', { code, date: shortDate(problem.at) });
    case 'ended':
      return t('coupon.ended', { code, date: shortDate(problem.at) });
    case 'minimum':
      return t('coupon.minimum', { code, amount: formatRupees(problem.missingPaise) });
  }
}

/** "10% off" or "₹100 off" */
export const couponOffer = ({ kind, value }: Pick<Coupon, 'kind' | 'value'>) =>
  t('coupon.off', { amount: kind === 'percent' ? `${value}%` : formatRupees(value) });
