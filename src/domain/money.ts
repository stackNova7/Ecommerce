const whole = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});
const withPaise = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
});

/** 129900 → "₹1,299". Paise appear only when there are any. */
export function formatRupees(paise: number): string {
  if (!Number.isInteger(paise)) throw new Error(`Money must be whole paise, got ${paise}`);
  return (paise % 100 === 0 ? whole : withPaise).format(paise / 100);
}

/** "1,299.50" → 129950. Null when it is not a price. */
export function readRupees(text: string): number | null {
  const clean = text.replace(/[₹,\s]/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(clean)) return null;
  const [rupees, paise = ''] = clean.split('.');
  return Number(rupees) * 100 + Number(paise.padEnd(2, '0'));
}
