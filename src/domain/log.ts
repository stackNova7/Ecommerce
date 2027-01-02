import { dayStarts } from './coupon-input.ts';
import { fullDate } from './dates.ts';
import { formatRupees } from './money.ts';
import { t, type TextKey } from '../i18n/index.ts';

/* The change log: who changed what in the store, and when */

export const logKinds = [
  'product',
  'department',
  'coupon',
  'delivery_rule',
  'cash_rule',
  'zone',
  'business',
  'staff',
  'review',
] as const;
export type LogKind = (typeof logKinds)[number];
export type LogAction = 'added' | 'changed' | 'removed';

export type Fact = string | number | boolean | null;
/** What something is like: "name", or "pricePaise|MUG-1" for one version of a product. */
export type Facts = Record<string, Fact>;
export type About = { name: string; facts: Facts };
export type Change = { field: string; of: string | null; was: Fact; now: Fact };

const filled = (fact: Fact | undefined): Fact => (fact === '' ? null : (fact ?? null));
/** Only what is different, in the order of the facts. */
export function changesBetween(before: Facts, after: Facts): Change[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) => {
    const [was, now] = [filled(before[key]), filled(after[key])];
    const [field = key, of = null] = key.split('|');
    return was === now ? [] : [{ field, of, was, now }];
  });
}

/** "Price of MUG-1" */
export function fieldText({ field, of }: Change): string {
  const name = t(`log.field.${field}` as TextKey);
  return of ? t('log.of', { field: name, version: of }) : name;
}

const named: Record<string, string> = {
  status: 'admin.status',
  role: 'staff.role',
  hidden: 'staffReviews.reason',
};
/** A value as people write it. */
export function factText(field: string, value: Fact): string {
  if (value === null) return t('log.nothing');
  if (typeof value === 'boolean') return t(value ? 'log.yes' : 'log.no');
  if (typeof value === 'number') return field.endsWith('Paise') ? formatRupees(value) : String(value);
  if (field.endsWith('Day')) return fullDate(dayStarts(value).getTime());
  return field in named ? t(`${named[field]}.${value}` as TextKey) : value;
}
