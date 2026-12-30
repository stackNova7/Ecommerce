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
