import { z } from 'zod';
import { t } from '../i18n/index.ts';

const rupees = (least: number) =>
  z
    .number({ error: t('input.price') })
    .int(t('input.price'))
    .min(least, t('input.price'))
    .max(100_000_000, t('input.price'));
const count = (most: number) =>
  z
    .number({ error: t('input.countOne') })
    .int(t('input.countOne'))
    .min(1, t('input.countOne'))
    .max(most, t('input.countOne'));
const Day = z.iso.date(t('input.date'));

/** Capitals and digits, so a code can be read out over the phone. */
export const cleanCode = (text: string) => text.replace(/\s+/g, '').toUpperCase();
export const CouponCode = z
  .string()
  .max(60)
  .transform(cleanCode)
  .pipe(z.string().regex(/^[A-Z0-9]{4,20}$/, t('input.code')));

const percent = z
  .number({ error: t('input.percent') })
  .int(t('input.percent'))
  .min(1, t('input.percent'))
  .max(100, t('input.percent'));
const shared = {
  minimumPaise: rupees(0).default(0),
  capPaise: rupees(100).nullable().default(null),
  /** Days in India. The coupon works until the end of the last one. */
  firstDay: Day,
  lastDay: Day.nullable().default(null),
  maxUses: count(1_000_000).nullable().default(null),
  maxPerPerson: count(1000).nullable().default(null),
  isActive: z.boolean(),
};

/** `value` is a whole percentage, or paise. */
export const CouponInput = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('percent'), value: percent, ...shared }),
    z.object({ kind: z.literal('amount'), value: rupees(100), ...shared }),
  ])
  .refine((coupon) => !coupon.lastDay || coupon.lastDay >= coupon.firstDay, {
    path: ['lastDay'],
    message: t('input.lastDay'),
  })
  .transform((coupon) => (coupon.kind === 'percent' ? coupon : { ...coupon, capPaise: null }));
export type CouponInput = z.infer<typeof CouponInput>;

const dayLength = 86_400_000;
/** India has one time zone and no summer time, so a day always starts at the same moment. */
export const dayStarts = (day: string) => new Date(`${day}T00:00:00+05:30`);
export const dayEnds = (day: string) => new Date(dayStarts(day).getTime() + dayLength);
export const dayOf = (time: number) => new Date(time + 5.5 * 3_600_000).toISOString().slice(0, 10);
