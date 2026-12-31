import { describe, expect, it } from 'vitest';
import { cashFor, cashText, firstCashRule } from '../../src/domain/cash.ts';
import type { CartDelivery } from '../../src/domain/cart.ts';
import { CashInput } from '../../src/domain/delivery-input.ts';
import { canMove, canSwitchToOnline, onlinePrice, orderStatuses } from '../../src/domain/order.ts';
import { isOrderKey, orderLink } from '../../src/services/order-link.ts';

const served = (cashAllowed: boolean): CartDelivery => ({
  status: 'served',
  chargePaise: 4900,
  daysMin: 2,
  daysMax: 3,
  cashAllowed,
});
const offer = (part: object = {}, rule: object = {}) =>
  cashFor({ ...firstCashRule, ...rule }, { totalPaise: 100000, delivery: served(true), ...part });

describe('cash on delivery', () => {
  it('is possible up to and including the limit, before its own charge', () => {
    expect(offer({ totalPaise: 1_000_000 }).problem).toBeNull();
    expect(offer({ totalPaise: 1_000_001 }).problem).toBe('total');
  });
  it('is not offered where the owner left it out, and always explains itself', () => {
    expect(cashText(offer({ delivery: served(false) }))).toBe(
      'There is no cash on delivery to this pincode.',
    );
    expect(cashText(offer({ totalPaise: 2_000_000 }))).toBe('Cash on delivery is for orders up to ₹10,000.');
    expect(cashText(offer())).toBe('Cash on delivery costs ₹30 extra.');
    expect(cashText(offer({}, { feePaise: 0 }))).toBe('You can pay in cash on delivery.');
    expect(cashText(offer({}, { isOn: false }))).toBeNull();
    expect(cashText(offer({ totalPaise: 0 }))).toBeNull();
  });
  it('is offered before a pincode is known', () => {
    expect(offer({ delivery: { status: 'unknown', fromPaise: 4900 } }).problem).toBeNull();
  });
  it('has rules within reason', () => {
    expect(CashInput.safeParse(firstCashRule).success).toBe(true);
    for (const wrong of [{ feePaise: -1 }, { feePaise: 100_001 }, { mostPaise: 0 }, { confirmHours: 1 }]) {
      expect(CashInput.safeParse({ ...firstCashRule, ...wrong }).success).toBe(false);
    }
  });
});

describe('an order in cash', () => {
  const order = { method: 'cash', totalPaise: 137800, cashFeePaise: 3000 } as const;
  it('costs less when it is paid online, until it is sent', () => {
    expect(onlinePrice(order)).toBe(134800);
    const open = orderStatuses.filter((status) => canSwitchToOnline({ ...order, status }));
    expect(open).toEqual(['awaiting_confirmation', 'confirmed']);
    expect(canSwitchToOnline({ ...order, method: 'online', status: 'confirmed' })).toBe(false);
    // Razorpay does not take less than ₹1.
    expect(canSwitchToOnline({ ...order, totalPaise: 3099, status: 'confirmed' })).toBe(false);
  });
  it('is confirmed or cancelled, and never asks for a confirmation again', () => {
    expect(canMove('awaiting_confirmation', 'confirmed')).toBe(true);
    expect(canMove('awaiting_confirmation', 'cancelled')).toBe(true);
    expect(canMove('cancelled', 'confirmed')).toBe(true);
    for (const from of orderStatuses) expect(canMove(from, 'awaiting_confirmation')).toBe(false);
  });
});

describe('the link in an email', () => {
  const day = 86_400_000;
  const order = { id: 'a', number: 'ZN12345678', createdAt: new Date(0) };
  const site = { AUTH_SECRET: 'secret', SITE_URL: 'https://shop.example' };
  it('opens its own order for 30 days', async () => {
    const link = new URL(await orderLink(site, order));
    expect(link.origin + link.pathname).toBe('https://shop.example/orders/ZN12345678');
    const key = link.searchParams.get('key')!;
    expect(await isOrderKey('secret', order, key, 29 * day)).toBe(true);
    expect(await isOrderKey('secret', order, key, 30 * day)).toBe(false);
    expect(await isOrderKey('secret', { ...order, id: 'b' }, key, 0)).toBe(false);
    expect(await isOrderKey('other', order, key, 0)).toBe(false);
    for (const wrong of ['', 'x', key.slice(1)])
      expect(await isOrderKey('secret', order, wrong, 0)).toBe(false);
  });
});
