/** What a shopper asked the shop page for. It lives in the address, so every result can be shared. */
export const sorts = ['best', 'newest', 'price_low', 'price_high'] as const;
export type Sort = (typeof sorts)[number];

export type Detail = {
  key: string;
  label: string;
  type: 'text' | 'number' | 'choice' | 'yes_no';
  unit: string | null;
  choices: string[] | null;
};
export type DetailFilter =
  | { key: string; type: 'choice'; anyOf: string[] }
  | { key: string; type: 'number'; min: number | null; max: number | null }
  | { key: string; type: 'yes_no' };

export type ShopQuery = {
  search: string;
  sort: Sort;
  page: number;
  minPaise: number | null;
  maxPaise: number | null;
  inStock: boolean;
  origins: string[];
  colours: string[];
  details: DetailFilter[];
};

export const perPage = 24;
const mostChoices = 20;

const amount = (value: string | null): number | null => {
  const number = Number(value?.trim() || Number.NaN);
  return Number.isFinite(number) && number >= 0 && number <= 10_000_000 ? number : null;
};
const paise = (value: string | null) => {
  const rupees = amount(value);
  return rupees === null ? null : Math.round(rupees * 100);
};
const several = (params: URLSearchParams, name: string) =>
  [...new Set(params.getAll(name).map((value) => value.trim().slice(0, 60)))]
    .filter(Boolean)
    .slice(0, mostChoices);

/** Reads the address. Anything unknown or badly formed is left out, never an error. */
export function readShopQuery(params: URLSearchParams, details: Detail[]): ShopQuery {
  const search = (params.get('q') ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const sort = sorts.find((name) => name === params.get('sort'));
  const page = Math.trunc(amount(params.get('page')) ?? 1);
  return {
    search,
    sort: sort && (sort !== 'best' || search) ? sort : search ? 'best' : 'newest',
    page: Math.min(Math.max(page, 1), 1000),
    minPaise: paise(params.get('min')),
    maxPaise: paise(params.get('max')),
    inStock: params.get('stock') === '1',
    origins: several(params, 'from'),
    colours: several(params, 'colour'),
    details: details.flatMap((detail): DetailFilter[] => {
      const { key } = detail;
      if (detail.type === 'choice') {
        const anyOf = several(params, `d.${key}`).filter((choice) => detail.choices?.includes(choice));
        return anyOf.length ? [{ key, type: 'choice', anyOf }] : [];
      }
      if (detail.type === 'number') {
        const min = amount(params.get(`d.${key}.min`));
        const max = amount(params.get(`d.${key}.max`));
        return min === null && max === null ? [] : [{ key, type: 'number', min, max }];
      }
      return detail.type === 'yes_no' && params.get(`d.${key}`) === '1' ? [{ key, type: 'yes_no' }] : [];
    }),
  };
}

/** Joining words would only hide good results, so they do not take part in a search. */
const joining = new Set(['a', 'an', 'and', 'the', 'of', 'for', 'in', 'on', 'to', 'with', 'or']);

export function searchWords(search: string): string[] {
  const words = search.toLowerCase().match(/[\p{L}\p{M}\p{N}-]+/gu) ?? [];
  const useful = words.filter((word) => !joining.has(word));
  return [...new Set(useful.length ? useful : words)].slice(0, 6);
}

/** The filters in use, each with the address that would remove it. */
export function activeFilters(params: URLSearchParams, details: Detail[], say: Say) {
  const list: { text: string; without: string }[] = [];
  const query = readShopQuery(params, details);
  const without = (name: string, value?: string) => {
    const left = new URLSearchParams(params);
    if (value === undefined) left.delete(name);
    else left.delete(name, value);
    left.delete('page');
    return left.toString();
  };
  if (query.minPaise !== null) list.push({ text: say.from(query.minPaise), without: without('min') });
  if (query.maxPaise !== null) list.push({ text: say.upTo(query.maxPaise), without: without('max') });
  if (query.inStock) list.push({ text: say.inStock, without: without('stock') });
  for (const colour of query.colours) list.push({ text: colour, without: without('colour', colour) });
  for (const origin of query.origins)
    list.push({ text: say.madeIn(origin), without: without('from', origin) });
  for (const filter of query.details) {
    const detail = details.find((item) => item.key === filter.key)!;
    const name = `d.${filter.key}`;
    if (filter.type === 'choice') {
      for (const choice of filter.anyOf) {
        list.push({ text: `${detail.label}: ${choice}`, without: without(name, choice) });
      }
    } else if (filter.type === 'yes_no') {
      list.push({ text: detail.label, without: without(name) });
    } else {
      const unit = detail.unit ? ` ${detail.unit}` : '';
      if (filter.min !== null) {
        list.push({
          text: `${detail.label}: ${say.least} ${filter.min}${unit}`,
          without: without(`${name}.min`),
        });
      }
      if (filter.max !== null) {
        list.push({
          text: `${detail.label}: ${say.most} ${filter.max}${unit}`,
          without: without(`${name}.max`),
        });
      }
    }
  }
  return list;
}

type Say = {
  from: (paise: number) => string;
  upTo: (paise: number) => string;
  madeIn: (country: string) => string;
  inStock: string;
  least: string;
  most: string;
};
