import { z } from 'zod';
import type { OrderAddress } from '../db/schema.ts';
import { needed } from './fields.ts';
import type { Options } from './options.ts';
import type { PayMethod } from './order.ts';

/** What the owner types once, and every invoice from then on carries. */
export const SellerInput = z.object({ legalName: needed(120), address: needed(400) });
export type SellerInput = z.infer<typeof SellerInput>;

/**
 * Everything that is printed, kept as it was on the day. Later changes to a product, an address or
 * the business never change an invoice that somebody already has.
 */
export type InvoiceContent = {
  /** The legal name and address are empty until the owner has typed them. */
  seller: { name: string; legalName: string | null; address: string | null };
  order: { number: string; placedAt: number };
  buyer: { email: string; address: OrderAddress };
  lines: {
    sku: string;
    name: string;
    options: Options;
    pricePaise: number;
    quantity: number;
    /** Its share of the coupon, for the whole line. */
    discountPaise: number;
  }[];
  itemsPaise: number;
  discountPaise: number;
  couponCode: string | null;
  deliveryPaise: number;
  cashFeePaise: number;
  totalPaise: number;
  method: PayMethod;
};
export type Invoice = { number: string; issuedAt: number; content: InvoiceContent };

/** What came back, and what the customer gets for it. */
export type CreditNoteContent = Pick<InvoiceContent, 'seller' | 'order' | 'buyer'> & {
  invoice: { number: string; issuedAt: number };
  lines: {
    sku: string;
    name: string;
    options: Options;
    quantity: number;
    /** What was paid for these pieces, after the coupon. */
    paidPaise: number;
  }[];
  /** Delivery and the charge for cash, when the store was at fault. */
  extrasPaise: number;
  totalPaise: number;
};
export type CreditNote = { number: string; issuedAt: number; content: CreditNoteContent };

const indiaAhead = 5.5 * 3_600_000;
/** "26-27" from 1 April 2026 to 31 March 2027, as the day is in India. */
export function financialYear(time: number): string {
  const day = new Date(time + indiaAhead);
  const start = day.getUTCFullYear() - (day.getUTCMonth() < 3 ? 1 : 0);
  return [start, start + 1].map((year) => String(year % 100).padStart(2, '0')).join('-');
}

/**
 * "ZN/26-27/000123". Tax rules ask for numbers without gaps that start again each financial year,
 * of at most 16 characters, with only letters, digits, hyphens and slashes. Credit notes have their
 * own series: ZC.
 */
export const invoiceNumber = (year: string, count: number, series: 'ZN' | 'ZC' = 'ZN') =>
  `${series}/${year}/${String(count).padStart(6, '0')}`;
