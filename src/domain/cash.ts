import { t } from '../i18n/index.ts';
import type { CartDelivery } from './cart.ts';
import { formatRupees } from './money.ts';

/** What the owner decides about cash on delivery. */
export type CashRule = {
  isOn: boolean;
  /** Added to the order, because collecting cash costs the store money. */
  feePaise: number;
  /** For orders up to this, before the charge above. */
  mostPaise: number;
  /** An order that nobody confirms in this time is cancelled. */
  confirmHours: number;
};
export const firstCashRule: CashRule = {
  isOn: true,
  feePaise: 3000,
  mostPaise: 1_000_000,
  confirmHours: 48,
};

export type CashOffer = Omit<CashRule, 'isOn'> & {
  /** Why this order cannot be paid in cash, or null when it can. */
  problem: 'off' | 'nothing_to_pay' | 'area' | 'total' | null;
};

/** The only place that decides whether an order can be paid in cash. */
export function cashFor(
  { isOn, ...rule }: CashRule,
  { totalPaise, delivery }: { totalPaise: number; delivery: CartDelivery },
): CashOffer {
  const problem = !isOn
    ? 'off'
    : totalPaise === 0
      ? 'nothing_to_pay'
      : delivery.status === 'served' && !delivery.cashAllowed
        ? 'area'
        : totalPaise > rule.mostPaise
          ? 'total'
          : null;
  return { ...rule, problem };
}

/** One sentence for the shopper, or null when there is nothing to say. */
export function cashText({ problem, feePaise, mostPaise }: CashOffer): string | null {
  switch (problem) {
    case 'area':
      return t('cash.area');
    case 'total':
      return t('cash.total', { amount: formatRupees(mostPaise) });
    case null:
      return feePaise ? t('cash.extra', { amount: formatRupees(feePaise) }) : t('cash.free');
    default:
      return null;
  }
}
