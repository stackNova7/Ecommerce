export type StockState = { kind: 'in_stock' } | { kind: 'few'; left: number } | { kind: 'sold_out' };

/** The number is always the real count. It is shown only when stock is low. */
export function stockState(available: number, lowAt: number): StockState {
  if (available <= 0) return { kind: 'sold_out' };
  return available <= lowAt ? { kind: 'few', left: available } : { kind: 'in_stock' };
}
