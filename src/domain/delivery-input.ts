import { z } from 'zod';
import { t } from '../i18n/index.ts';
import { needed } from './fields.ts';
import { stateNames } from './states.ts';

const Days = z
  .number({ error: t('input.days') })
  .int(t('input.days'))
  .min(0, t('input.days'))
  .max(60, t('input.days'));

export const ZoneInput = z
  .object({
    name: needed(60),
    chargePaise: z
      .number({ error: t('input.charge') })
      .int(t('input.charge'))
      .min(0, t('input.charge'))
      .max(1_000_000, t('input.charge')),
    daysMin: Days,
    daysMax: Days,
    cashAllowed: z.boolean(),
    isActive: z.boolean(),
    prefixes: z
      .array(z.string().regex(/^[1-9]\d{0,5}$/, t('input.prefix')))
      .min(1, t('input.prefixNeeded'))
      .max(1000)
      .transform((list) => [...new Set(list)].sort()),
  })
  .refine((zone) => zone.daysMax >= zone.daysMin, { path: ['daysMax'], message: t('input.daysOrder') });
export type ZoneInput = z.infer<typeof ZoneInput>;

/** Selling to another state needs GST registration first, so delivery starts inside the home state. */
export const DeliveryRule = z.object({ homeState: z.enum(stateNames), homeStateOnly: z.boolean() });
export type DeliveryRule = z.infer<typeof DeliveryRule>;
export const firstRule: DeliveryRule = { homeState: 'Karnataka', homeStateOnly: true };

const whole = (least: number, most: number, message: string) =>
  z.number({ error: message }).int(message).min(least, message).max(most, message);

export const CashInput = z.object({
  isOn: z.boolean(),
  feePaise: whole(0, 100_000, t('input.cashFee')),
  mostPaise: whole(10_000, 10_000_000, t('input.cashMost')),
  confirmHours: whole(2, 168, t('input.cashHours')),
});

/** "560, 561 57" → ["560", "561", "57"] */
export const readPrefixes = (text: string) => text.split(/[\s,;]+/).filter(Boolean);
