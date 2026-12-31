import { z } from 'zod';
import { AddressInput } from './address.ts';
import { payMethods } from './order.ts';

/** What the browser sends to place an order. No price in it is used, only compared. */
export const CheckoutInput = z.object({
  /** Made once for each press of the button. */
  key: z.string().regex(/^[0-9a-f]{32}$/),
  address: AddressInput.omit({ isDefault: true }),
  saveAddress: z.boolean().default(false),
  method: z.enum(payMethods).default('online'),
  totalPaise: z.number().int().min(0),
  /** Cloudflare's proof that this is a person. Empty while the check is off. */
  person: z.string().max(4096).default(''),
});
export type CheckoutInput = z.infer<typeof CheckoutInput>;

export const PaymentResult = z.object({
  paymentId: z.string().min(1).max(60),
  signature: z.string().max(100),
});
export type PaymentResult = z.infer<typeof PaymentResult>;
