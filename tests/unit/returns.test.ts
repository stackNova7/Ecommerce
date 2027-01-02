import { describe, expect, it } from 'vitest';
import {
  CheckInput,
  expectedBy,
  paidFor,
  PaidInput,
  refundBy,
  returnBy,
  ReturnInput,
  returnProblem,
  UpiInput,
  upiLink,
  workingDays,
} from '../../src/domain/returns.ts';
import { lock, unlock } from '../../src/services/locked-text.ts';

const india = (time: string) => new Date(`${time}+05:30`).getTime();
const lastMoment = (day: string) => india(`${day}T23:59:59.999`);

describe('days', () => {
  it('count the whole seventh day after delivery, as it is in India', () => {
    expect(returnBy(india('2027-01-04T00:10:00'))).toBe(lastMoment('2027-01-11'));
    expect(returnBy(india('2027-01-04T23:50:00'))).toBe(lastMoment('2027-01-11'));
  });
  it('leave out Saturdays and Sundays before a refund is due', () => {
    expect(refundBy(india('2027-01-04T10:00:00'))).toBe(lastMoment('2027-01-06')); // Monday
    expect(refundBy(india('2027-01-07T10:00:00'))).toBe(lastMoment('2027-01-11')); // Thursday
    expect(refundBy(india('2027-01-08T10:00:00'))).toBe(lastMoment('2027-01-12')); // Friday
    expect(refundBy(india('2027-01-09T10:00:00'))).toBe(lastMoment('2027-01-12')); // Saturday
    expect(refundBy(india('2027-01-10T23:00:00'))).toBe(lastMoment('2027-01-12')); // Sunday
  });
  it('give the bank seven working days', () => {
    expect(expectedBy(india('2027-01-04T10:00:00'))).toBe(lastMoment('2027-01-13'));
    expect(workingDays(india('2027-01-04T10:00:00'), 1)).toBe(lastMoment('2027-01-05'));
  });
});

describe('what is paid back', () => {
  it('is the price after the share of the coupon', () => {
    expect(paidFor({ pricePaise: 10000, quantity: 1, discountPaise: 1234 }, 1)).toBe(8766);
    expect(paidFor({ pricePaise: 10000, quantity: 2, discountPaise: 20000 }, 2)).toBe(0);
  });
  it('adds up to exactly what was paid, in whatever parts things come back', () => {
    let seed = 7;
    const random = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
    for (let round = 0; round < 2000; round++) {
      const quantity = 1 + random(9);
      const pricePaise = 1 + random(500_000);
      const line = { pricePaise, quantity, discountPaise: random(pricePaise * quantity + 1) };
      let before = 0;
      let total = 0;
      while (before < quantity) {
        const count = 1 + random(quantity - before);
        const part = paidFor(line, count, before);
        expect(part).toBeGreaterThanOrEqual(0);
        total += part;
        before += count;
      }
      expect(total).toBe(pricePaise * quantity - line.discountPaise);
    }
  });
});

describe('a request', () => {
  const good = { items: [{ sku: 'A', quantity: 1 }], reason: 'too_small', note: '', photos: [] };
  const check = (part: object) => ReturnInput.safeParse({ ...good, ...part });
  it('says what, how many and why', () => {
    expect(check({}).data).toMatchObject({ note: null, reason: 'too_small' });
    expect(check({ items: [] }).success).toBe(false);
    expect(check({ items: [{ sku: 'A', quantity: 0 }] }).success).toBe(false);
    expect(check({ items: [good.items[0], good.items[0]] }).success).toBe(false);
    expect(check({ reason: '' }).success).toBe(false);
  });
  it('says what is wrong when something is', () => {
    expect(check({ reason: 'damaged' }).error?.issues[0]?.path).toEqual(['note']);
    expect(check({ reason: 'damaged', note: 'The cap is cracked' }).success).toBe(true);
  });
  it('has only photos that the store has given a name', () => {
    const name = 'zuno/returns/0a1b2c3d-0000-4000-8000-000000000000';
    expect(check({ photos: [name] }).success).toBe(true);
    for (const wrong of ['https://example.com/a.jpg', name.replace('returns', 'packing'), `${name}/../b`]) {
      expect(check({ photos: [wrong] }).success).toBe(false);
    }
    expect(check({ photos: Array(5).fill(name) }).success).toBe(false);
  });
  it('fits what is left of the order', () => {
    const returnable = [
      { sku: 'A', left: 2, onlyFaults: false },
      { sku: 'B', left: 1, onlyFaults: true },
    ];
    const ask = (sku: string, quantity: number, reason = 'changed_mind') =>
      returnProblem(check({ items: [{ sku, quantity }], reason, note: 'x' }).data!, returnable);
    expect(ask('A', 2)).toBeNull();
    expect(ask('A', 3)).toBe('tooMany');
    expect(ask('C', 1)).toBe('tooMany');
    expect(ask('B', 1)).toBe('onlyFaults');
    expect(ask('B', 1, 'damaged')).toBeNull();
  });
});

it('a refusal after the check always has a reason', () => {
  const items = [{ sku: 'A', condition: 'refused' }];
  expect(CheckInput.safeParse({ items, answer: '' }).success).toBe(false);
  expect(CheckInput.safeParse({ items, answer: 'It was worn' }).success).toBe(true);
  expect(CheckInput.safeParse({ items: [{ sku: 'A', condition: 'good' }], answer: '' }).success).toBe(true);
  expect(CheckInput.safeParse({ items: [{ sku: 'A', condition: '' }], answer: '' }).success).toBe(false);
});

describe('money by UPI', () => {
  it('goes to something that looks like a UPI ID', () => {
    for (const upi of ['asha@okicici', ' asha.rao-1@ybl ', '9876543210@paytm', 'A_b@Axl']) {
      expect(UpiInput.safeParse({ upi }).data).toEqual({ upi: upi.trim() });
    }
    for (const upi of [
      '',
      'asha',
      'asha@',
      '@ybl',
      'asha@example.com',
      'a b@ybl',
      'asha@ybl?am=1',
      'asha@1',
    ]) {
      expect(UpiInput.safeParse({ upi }).success).toBe(false);
    }
  });
  it('is proven by a number of 12 digits', () => {
    expect(PaidInput.safeParse({ reference: ' 4123 4567 8901 ' }).data).toEqual({
      reference: '412345678901',
    });
    for (const reference of ['', '41234567890', '4123456789012', 'T41234567890']) {
      expect(PaidInput.safeParse({ reference }).success).toBe(false);
    }
  });
  it('opens in the app with the exact amount, whatever the name holds', () => {
    const link = upiLink({
      upi: 'asha@ybl',
      name: 'Asha & Ravi?am=1',
      amountPaise: 134805,
      number: 'ZN12345678',
    });
    expect(link).toBe(
      'upi://pay?pa=asha%40ybl&pn=Asha%20%26%20Ravi%3Fam%3D1&am=1348.05&cu=INR&tn=ZUNO%20ZN12345678',
    );
    expect(new URL(link).searchParams.getAll('am')).toEqual(['1348.05']);
  });
});

describe('a locked text', () => {
  it('opens only with the same secret and for the same row', async () => {
    const locked = await lock('asha@ybl', 'secret', 'row 1');
    expect(locked).not.toContain('asha');
    expect(await unlock(locked, 'secret', 'row 1')).toBe('asha@ybl');
    expect(await unlock(locked, 'secret', 'row 2')).toBeNull();
    expect(await unlock(locked, 'other', 'row 1')).toBeNull();
    for (const broken of ['', 'x', locked.slice(0, -4), `2${locked.slice(1)}`, 'asha@ybl']) {
      expect(await unlock(broken, 'secret', 'row 1')).toBeNull();
    }
    // The same text looks different each time, so equal ones cannot be found.
    expect(await lock('asha@ybl', 'secret', 'row 1')).not.toBe(locked);
  });
});
