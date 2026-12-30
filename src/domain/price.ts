/** What one item costs when bought alone. The cart charges delivery once for the whole order. */
export function priceWithDelivery(itemPaise: number, deliveryPaise: number): number {
  return itemPaise + deliveryPaise;
}

/** A seller without a GST number may not charge GST, so the store must not mention it. */
export function mayShowGst(gstin: string | null): boolean {
  return Boolean(gstin?.trim());
}
