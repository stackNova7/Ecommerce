import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  financialYear,
  invoiceNumber,
  type CreditNote,
  type CreditNoteContent,
  type Invoice,
  type InvoiceContent,
} from '../../domain/invoice.ts';
import type { Db } from '../client.ts';
import { counters, creditNotes, invoices, orderItems, orders } from '../schema.ts';

const valid = (orderId: string) => and(eq(invoices.orderId, orderId), isNull(invoices.cancelledAt));

/** The next number, with no gaps: when the change around it fails, the number is not used up. */
async function nextNumber(tx: Db, now: number, series: 'ZN' | 'ZC' = 'ZN'): Promise<string> {
  const year = financialYear(now);
  const name = `${series === 'ZN' ? 'invoice' : 'credit'}:${year}`;
  const [counter] = await tx
    .insert(counters)
    .values({ name, value: 1 })
    .onConflictDoUpdate({ target: counters.name, set: { value: sql`${counters.value} + 1` } })
    .returning({ value: counters.value });
  return invoiceNumber(year, counter!.value, series);
}

/**
 * Writes the invoice of an order as it is now. An order in cash that is paid online after all gets
 * a new one without the charge for cash, and the first is marked as cancelled. Call this last in a
 * change, because everyone else who needs a number waits until it is finished.
 */
export async function issueInvoice(tx: Db, orderId: string, now = Date.now()): Promise<void> {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId));
  const { rows } = await tx.execute<InvoiceContent['lines'][number] & { seller: InvoiceContent['seller'] }>(
    sql`select v.sku, i.name, i.options, i.price_paise as "pricePaise", i.quantity::int,
        i.discount_paise as "discountPaise",
        json_build_object('name', s.name, 'legalName', s.legal_name, 'address', s.address) as seller
      from ${orderItems} i join variants v on v.id = i.variant_id join products p on p.id = v.product_id
        join sellers s on s.id = p.seller_id
      where i.order_id = ${orderId} order by i.position`,
  );
  const content: InvoiceContent = {
    seller: rows[0]!.seller,
    order: { number: order!.number, placedAt: order!.createdAt.getTime() },
    buyer: { email: order!.email, address: order!.address },
    lines: rows.map(({ seller: _, ...line }) => line),
    itemsPaise: order!.itemsPaise,
    discountPaise: order!.discountPaise,
    couponCode: order!.couponCode,
    deliveryPaise: order!.deliveryPaise,
    cashFeePaise: order!.cashFeePaise,
    totalPaise: order!.totalPaise,
    method: order!.method,
  };
  await cancelInvoice(tx, orderId);
  await tx
    .insert(invoices)
    .values({ number: await nextNumber(tx, now), orderId, content, issuedAt: new Date(now) });
}

/** Nothing was delivered for it. It is kept, because its number is used. */
export const cancelInvoice = (tx: Db, orderId: string) =>
  tx
    .update(invoices)
    .set({ cancelledAt: sql`now()` })
    .where(valid(orderId));

/** The one that counts, or null while the order has none. */
export async function readInvoice(db: Db, orderId: string): Promise<Invoice | null> {
  const [found] = await db.select().from(invoices).where(valid(orderId));
  return found ? { number: found.number, issuedAt: found.issuedAt.getTime(), content: found.content } : null;
}

/* Credit notes */

/** Takes what came back off the invoice. Call it last in a change, like `issueInvoice`. */
export async function issueCreditNote(
  tx: Db,
  orderId: string,
  returnId: string,
  part: Pick<CreditNoteContent, 'lines' | 'extrasPaise' | 'totalPaise'>,
  now = Date.now(),
): Promise<void> {
  const [invoice] = await tx.select().from(invoices).where(valid(orderId));
  const { seller, order, buyer } = invoice!.content;
  const about = { number: invoice!.number, issuedAt: invoice!.issuedAt.getTime() };
  await tx.insert(creditNotes).values({
    number: await nextNumber(tx, now, 'ZC'),
    invoiceId: invoice!.id,
    returnId,
    content: { seller, order, buyer, invoice: about, ...part },
    issuedAt: new Date(now),
  });
}

export async function readCreditNote(db: Db, returnId: string): Promise<CreditNote | null> {
  const [found] = await db.select().from(creditNotes).where(eq(creditNotes.returnId, returnId));
  return found ? { number: found.number, issuedAt: found.issuedAt.getTime(), content: found.content } : null;
}
