import { z } from 'zod';
import { t } from '../i18n/index.ts';
import { cleanPincode } from './delivery.ts';
import { needed, optional } from './fields.ts';
import { stateNames } from './states.ts';

export const mostAddresses = 10;

/** "+91 98765-43210" → "9876543210". Null when it is not an Indian mobile number. */
export function cleanPhone(input: string): string | null {
  const digits = input.replace(/[\s()+.-]/g, '').replace(/^(0091|91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

/** Keeps the cleaned value, or says what is wrong with the field. */
const cleaned = (clean: (text: string) => string | null, message: string) =>
  z
    .string()
    .max(40, message)
    .transform((text, context) => {
      const value = clean(text);
      if (value === null) context.addIssue({ code: 'custom', message });
      return value ?? '';
    });

export const AddressInput = z.object({
  name: needed(80),
  phone: cleaned(cleanPhone, t('input.phone')),
  line1: needed(120),
  line2: optional(120),
  city: needed(60),
  state: z.enum(stateNames, { error: t('input.state') }),
  pincode: cleaned(cleanPincode, t('error.pincode')),
  isDefault: z.boolean().default(false),
});
export type AddressInput = z.infer<typeof AddressInput>;
export type Address = AddressInput & { id: string };
