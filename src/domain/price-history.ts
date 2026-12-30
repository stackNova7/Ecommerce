/** One price a version had: when it began and ended, in milliseconds. No end means it is today's. */
export type PricePeriod = { pricePaise: number; from: number; to: number | null };

const day = 86_400_000;
export const chartDays = 90;
export const lawDays = 30;

const inLast = (days: number, now: number) => (period: PricePeriod) =>
  (period.to ?? now) > now - days * day && period.from <= now;

/** The lowest price of the last 30 days, which the law wants beside every discount. */
export function lowestPrice(periods: PricePeriod[], now: number): number | null {
  const prices = periods.filter(inLast(lawDays, now)).map((period) => period.pricePaise);
  return prices.length ? Math.min(...prices) : null;
}

export type PriceChart = {
  /** Oldest first. `at` is the place along the chart, from 0 to 100. */
  steps: { at: number; pricePaise: number; from: number; to: number | null }[];
  /** Drawn in a box of 100 by 100. */
  line: string;
  marks: { pricePaise: number; top: number }[];
  start: number;
  /** Where the last 30 days begin, from 0 to 100. */
  lawFrom: number;
};

/** Lays out the last 90 days, or null when the price never changed in that time. */
export function priceChart(periods: PricePeriod[], now: number): PriceChart | null {
  const start = now - chartDays * day;
  const steps: PriceChart['steps'] = [];
  for (const period of periods.filter(inLast(chartDays, now)).sort((a, b) => a.from - b.from)) {
    const last = steps.at(-1);
    if (last?.pricePaise === period.pricePaise) {
      last.to = period.to;
      continue;
    }
    const at = Math.max(0, ((period.from - start) / (chartDays * day)) * 100);
    steps.push({ at, pricePaise: period.pricePaise, from: Math.max(period.from, start), to: period.to });
  }
  if (steps.length < 2) return null;

  const prices = steps.map((step) => step.pricePaise);
  const high = Math.max(...prices);
  const low = Math.min(...prices);
  const top = (price: number) => 12 + ((high - price) / (high - low)) * 76;
  const place = (value: number) => Number(value.toFixed(2));
  const line = steps
    .map((step, index) =>
      index
        ? `H${place(step.at)}V${place(top(step.pricePaise))}`
        : `M${place(step.at)} ${place(top(step.pricePaise))}`,
    )
    .join('');
  return {
    steps,
    line: `${line}H100`,
    marks: [high, low].map((pricePaise) => ({ pricePaise, top: place(top(pricePaise)) })),
    start,
    lawFrom: 100 - (lawDays / chartDays) * 100,
  };
}

const dates = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
export const shortDate = (time: number) => dates.format(time);
