import { describe, expect, it } from 'vitest';
import { workOutCart, type CartItem } from '../../src/domain/cart.ts';
import {
  couponDiscount,
  couponOffer,
  couponProblem,
  couponText,
  splitDiscount,
  type Coupon,
} from '../../src/domain/coupon.ts';
import { CouponCode, CouponInput, dayEnds, dayOf, dayStarts } from '../../src/domain/coupon-input.ts';
import { fieldProblems } from '../../src/domain/fields.ts';

const now = Date.parse('2027-01-10T12:00:00+05:30');
const coupon = (part: Partial<Coupon> = {}): Coupon => ({
  code: 'WELCOME10',
  kind: 'percent',
  value: 10,
  minimumPaise: 0,
  capPaise: null,
  startsAt: dayStarts('2027-01-01').getTime(),
  endsAt: dayEnds('2027-01-31').getTime(),
  maxUses: null,
  maxPerPerson: null,
  isActive: true,
  uses: 0,
  usesByPerson: null,
  ...part,
});

describe('when a coupon works', () => {
  const reason = (part: Partial<Coupon>, items = 100000, at = now) =>
    couponProblem(coupon(part), items, at)?.kind ?? 'works';
  it.each([
    [{}, 'works'],
    [{ isActive: false }, 'unknown'],
    [{ maxUses: 5, uses: 4 }, 'works'],
    [{ maxUses: 5, uses: 5 }, 'used_up'],
    [{ maxPerPerson: 1, usesByPerson: 0 }, 'works'],
    [{ maxPerPerson: 1, usesByPerson: 1 }, 'used_by_you'],
    [{ maxPerPerson: 1, usesByPerson: null }, 'works'],
    [{ minimumPaise: 100000 }, 'works'],
    [{ minimumPaise: 100001 }, 'minimum'],
    [{ endsAt: null }, 'works'],
  ])('%j: %s', (part, expected) => expect(reason(part)).toBe(expected));

  it('starts and ends with the day in India', () => {
    const at = (time: string) => reason({}, 100000, Date.parse(time));
    expect(at('2026-12-31T23:59:59+05:30')).toBe('not_started');
    expect(at('2027-01-01T00:00:00+05:30')).toBe('works');
    expect(at('2027-01-31T23:59:59+05:30')).toBe('works');
    expect(at('2027-02-01T00:00:00+05:30')).toBe('ended');
  });
  it('tells the shopper why', () => {
    const text = (part: Partial<Coupon>, items = 100000, at = now) =>
      couponText(couponProblem(coupon(part), items, at)!, 'WELCOME10');
    expect(text({ minimumPaise: 120000 })).toBe('Add ₹200 more to your cart to use WELCOME10.');
    expect(text({}, 0, Date.parse('2027-03-01'))).toBe('WELCOME10 ended on 31 Jan.');
    expect(text({}, 0, Date.parse('2026-12-01'))).toBe('WELCOME10 works from 1 Jan.');
  });
});

describe('what a coupon takes off', () => {
  it.each([
    [{}, 129900, 12990],
    [{ value: 15 }, 99999, 15000], // 14999.85 paise, to the nearest one.
    [{ capPaise: 10000 }, 129900, 10000],
    [{ capPaise: 10000 }, 50000, 5000],
    [{ value: 100 }, 129900, 129900],
    [{ kind: 'amount', value: 10000 }, 129900, 10000],
    [{ kind: 'amount', value: 10000 }, 4000, 4000],
    [{ kind: 'amount', value: 10000, capPaise: 10 }, 129900, 10000],
    [{}, 0, 0],
  ] as [Partial<Coupon>, number, number][])('%j on %i paise: %i', (part, items, off) =>
    expect(couponDiscount(coupon(part), items)).toBe(off),
  );
  it('is written for people', () => {
    expect(couponOffer(coupon())).toBe('10% off');
    expect(couponOffer(coupon({ kind: 'amount', value: 25000 }))).toBe('₹250 off');
  });
});

describe('sharing a discount over the lines', () => {
  it.each([
    [[100, 100, 100], 100, [34, 33, 33]],
    [[1, 200], 200, [0, 200]],
    [[129900, 89900], 21980, [12990, 8990]],
    [[500], 500, [500]],
    [[0, 100], 50, [0, 50]],
    [[0, 0], 0, [0, 0]],
    [[], 0, []],
  ])('%j less %i', (lines, off, shares) => expect(splitDiscount(lines, off)).toEqual(shares));

  it('always adds up and never exceeds a line', () => {
    let seed = 7;
    const random = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
    for (let round = 0; round < 2000; round++) {
      const lines = Array.from({ length: 1 + random(12) }, () => 1 + random(round % 2 ? 50 : 1_000_000_000));
      const total = lines.reduce((sum, line) => sum + line, 0);
      const off = random(total + 1);
      const shares = splitDiscount(lines, off);
      expect(shares.reduce((sum, share) => sum + share, 0)).toBe(off);
      expect(shares.every((share, index) => share >= 0 && share <= lines[index]!)).toBe(true);
    }
  });
  it('refuses a discount larger than the items', () => {
    expect(() => splitDiscount([100], 101)).toThrow();
    expect(() => splitDiscount([100], -1)).toThrow();
  });
});

describe('a cart with a coupon', () => {
  const zones = [
    { prefixes: ['56'], chargePaise: 4900, daysMin: 2, daysMax: 3, cashAllowed: true, isActive: true },
  ];
  const item: CartItem = {
    sku: 'A',
    slug: 'a',
    name: 'A',
    options: {},
    picture: null,
    pricePaise: 100000,
    addedPaise: 100000,
    wanted: 1,
    available: 9,
    onSale: true,
  };
  const cart = (part: Partial<Coupon>, items = [item]) =>
    workOutCart(items, '560001', zones, coupon(part), now);
  it('takes it off the items, never off delivery', () => {
    expect(cart({})).toMatchObject({ itemsPaise: 100000, totalPaise: 94900 });
    expect(cart({ value: 100 }).totalPaise).toBe(4900);
  });
  it('keeps a coupon that needs more, without counting it', () => {
    expect(cart({ minimumPaise: 150000 })).toMatchObject({
      totalPaise: 104900,
      coupon: { discountPaise: 0, problem: { kind: 'minimum', missingPaise: 50000 } },
    });
  });
  it('does not count sold-out things towards the smallest order', () => {
    const sold = { ...item, sku: 'B', available: 0 };
    expect(cart({ minimumPaise: 150000 }, [item, sold]).coupon!.problem?.kind).toBe('minimum');
  });
  it('costs nothing when nothing is left', () => {
    expect(cart({ kind: 'amount', value: 5000 }, []).totalPaise).toBe(0);
  });
});

describe('what the owner types', () => {
  it.each([
    ['welcome 10', 'WELCOME10'],
    ['DIWALI2027', 'DIWALI2027'],
    ['ABC', null],
    ['TOO-LONG?', null],
    ['A'.repeat(21), null],
  ])('reads the code "%s" as %s', (typed, code) =>
    expect(CouponCode.safeParse(typed).data ?? null).toBe(code),
  );

  const input = { kind: 'percent', value: 10, firstDay: '2027-01-01', isActive: true };
  const problems = (part: object) => {
    const checked = CouponInput.safeParse({ ...input, ...part });
    return checked.success ? [] : Object.keys(fieldProblems(checked.error));
  };
  it.each([
    [{}, []],
    [{ value: 0 }, ['value']],
    [{ value: 101 }, ['value']],
    [{ value: 7.5 }, ['value']],
    [{ value: NaN }, ['value']],
    [{ kind: 'amount', value: 10000 }, []],
    [{ kind: 'amount', value: 50 }, ['value']],
    [{ firstDay: '2027-02-30' }, ['firstDay']],
    [{ firstDay: '' }, ['firstDay']],
    [{ lastDay: '2026-12-31' }, ['lastDay']],
    [{ lastDay: '2027-01-01' }, []],
    [{ maxUses: 0 }, ['maxUses']],
    [{ maxPerPerson: 1.5 }, ['maxPerPerson']],
    [{ capPaise: 5 }, ['capPaise']],
    [{ minimumPaise: -5 }, ['minimumPaise']],
  ])('checks %j', (part, expected) => expect(problems(part)).toEqual(expected));
  it.each([
    ['percent', 'Enter a whole number from 1 to 100.'],
    ['amount', 'Enter a price in rupees, such as 1299 or 1299.50.'],
  ])('explains an empty %s', (kind, message) => {
    const checked = CouponInput.safeParse({ ...input, kind, value: NaN });
    expect(fieldProblems(checked.error!)['value']).toBe(message);
  });
  it('reads days as days in India', () => {
    expect(dayStarts('2027-01-01').toISOString()).toBe('2026-12-31T18:30:00.000Z');
    expect(dayOf(dayStarts('2027-01-01').getTime())).toBe('2027-01-01');
    expect(dayOf(dayEnds('2027-01-31').getTime() - 1)).toBe('2027-01-31');
  });
});
