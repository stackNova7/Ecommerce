import { dayOf, dayStarts } from './coupon-input.ts';
import { financialYear } from './invoice.ts';

/* What the owner reads about the store */

export const reportPeriods = ['7', '30', '90', 'year'] as const;
export type ReportPeriod = (typeof reportPeriods)[number];

/** Where the period starts, and its days or months, oldest first: "2027-01-04" or "2027-01". */
export type Period = { from: Date; by: 'day' | 'month'; columns: string[] };

export function periodOf(name: ReportPeriod, now: number): Period {
  const today = dayOf(now);
  if (name !== 'year') {
    const start = dayStarts(today).getTime();
    const days = Number(name);
    const columns = Array.from({ length: days }, (_, index) =>
      dayOf(start - (days - 1 - index) * 86_400_000),
    );
    return { from: dayStarts(columns[0]!), by: 'day', columns };
  }
  // India's financial year starts on 1 April.
  const first = 2000 + Number(financialYear(now).slice(0, 2));
  const columns: string[] = [];
  for (let month = 3; ; month++) {
    const column = `${first + Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, '0')}`;
    columns.push(column);
    if (today.startsWith(column)) break;
  }
  return { from: dayStarts(`${first}-04-01`), by: 'month', columns };
}

/** The top of a chart: the next round number, such as 1,000, 2,000 or 5,000 rupees. */
export function roundTop(paise: number): number {
  if (paise <= 0) return 0;
  const size = 10 ** Math.floor(Math.log10(paise));
  return [1, 2, 5, 10].map((step) => step * size).find((top) => top >= paise)!;
}
