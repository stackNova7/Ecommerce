import { z } from 'zod';
import { t } from '../i18n/index.ts';
import { needed, optional } from './fields.ts';
import type { OrderStatus } from './order.ts';

/* What happens to an order between the payment and the door */

/** The lists on the orders page of admin, in the order in which work is done. */
export const orderGroups = {
  to_pack: ['confirmed'],
  packed: ['packed'],
  sent: ['shipped'],
  delivered: ['delivered'],
  waiting: ['awaiting_payment', 'awaiting_confirmation'],
  held: ['held'],
  closed: ['cancelled', 'expired', 'came_back'],
} as const satisfies Record<string, readonly OrderStatus[]>;
export type OrderGroup = keyof typeof orderGroups;
export const groupNames = Object.keys(orderGroups) as OrderGroup[];

/** Packers see what they have to pack and send, and no list of everyone who ever bought something. */
export const packerGroups: readonly OrderGroup[] = ['to_pack', 'packed', 'sent'];
export const mayPackerSee = (status: OrderStatus) =>
  packerGroups.some((group) => (orderGroups[group] as readonly OrderStatus[]).includes(status));

/** The open box shows that the right things are inside, the closed one how it left. */
export const photoKinds = ['open', 'sealed'] as const;
export type PhotoKind = (typeof photoKinds)[number];
export const mostPackingPhotos = 6;
/** The name that the store gives to a packing photo before it is sent. */
export const packingPhoto = /^zuno\/packing\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const PhotoInput = z.object({
  kind: z.enum(photoKinds),
  source: z.string().regex(packingPhoto),
});

const https = (text: string) => URL.canParse(text) && new URL(text).protocol === 'https:';

/** Typed in by hand from the courier's receipt. */
export const ShipmentInput = z.object({
  courier: needed(60),
  /** Empty when the owner delivers it in person. */
  trackingNumber: optional(40).refine((text) => !text || /^[\w/-]+$/.test(text), t('input.trackingNumber')),
  trackingUrl: optional(300).refine((text) => !text || https(text), t('input.trackingUrl')),
});
export type ShipmentInput = z.infer<typeof ShipmentInput>;

/** What was in a parcel that nobody took. Good pieces are sold again, damaged ones written off. */
export const CameBackInput = z.object({
  items: z
    .array(
      z.object({
        sku: z.string().max(60),
        condition: z.enum(['good', 'damaged'], { error: t('input.needed') }),
      }),
    )
    .min(1),
});
export type CameBackInput = z.infer<typeof CameBackInput>;

const day = 86_400_000;
/** The last day on which it arrives in time, counted from when the order was confirmed. */
export const dueAt = (confirmedAt: number, daysMax: number) => confirmedAt + daysMax * day;
