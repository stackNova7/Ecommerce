import { describe, expect, it } from 'vitest';
import { workOutCart, type CartItem } from '../../src/domain/cart.ts';
import type { Zone } from '../../src/domain/delivery.ts';

const near: Zone = {
  prefixes: ['56'],
  chargePaise: 4900,
  daysMin: 2,
  daysMax: 3,
  cashAllowed: true,
  isActive: true,
};
const far: Zone = { ...near, prefixes: ['57'], chargePaise: 6900 };
const item = (part: Partial<CartItem> = {}): CartItem => ({
  sku: 'A',
  slug: 'a',
  name: 'A',
  options: {},
  picture: null,
  pricePaise: 10000,
  addedPaise: 10000,
  wanted: 1,
  available: 20,
  onSale: true,
  ...part,
});

describe('a cart', () => {
  it('charges delivery once, however many things are in it', () => {
    const cart = workOutCart([item({ wanted: 3 }), item({ sku: 'B', pricePaise: 25050 })], '560001', [
      near,
      far,
    ]);
    expect(cart.itemsPaise).toBe(55050);
    expect(cart.totalPaise).toBe(59950);
    expect(cart.count).toBe(4);
    expect(cart.delivery).toEqual({
      status: 'served',
      chargePaise: 4900,
      daysMin: 2,
      daysMax: 3,
      cashAllowed: true,
    });
  });
  it('shows the lowest charge until a pincode is known', () => {
    const cart = workOutCart([item()], null, [far, near]);
    expect(cart.delivery).toEqual({ status: 'unknown', fromPaise: 4900 });
    expect(cart.totalPaise).toBe(14900);
  });
  it('adds no charge where nothing is delivered', () => {
    const cart = workOutCart([item()], '110001', [near]);
    expect(cart.delivery).toEqual({ status: 'not_served' });
    expect(cart.totalPaise).toBe(10000);
  });
  it('is free when empty', () => {
    expect(workOutCart([], '560001', [near])).toMatchObject({ count: 0, itemsPaise: 0, totalPaise: 0 });
  });
  it('sets sold-out and ended products apart and never counts them', () => {
    const cart = workOutCart(
      [item(), item({ sku: 'B', available: 0 }), item({ sku: 'C', onSale: false })],
      '560001',
      [near],
    );
    expect(cart.lines.map((line) => line.sku)).toEqual(['A']);
    expect(cart.unavailable.map((line) => line.sku)).toEqual(['B', 'C']);
    expect(cart.itemsPaise).toBe(10000);
  });
  it('counts only what there is, and says so', () => {
    const [line] = workOutCart([item({ wanted: 5, available: 3 })], null, [near]).lines;
    expect(line).toMatchObject({ quantity: 3, wanted: 5, max: 3 });
    expect(workOutCart([item({ wanted: 3 })], null, [near]).lines[0]).toMatchObject({
      wanted: null,
      max: 10,
    });
  });
  it('uses the price of today and mentions the earlier one', () => {
    const cart = workOutCart([item({ addedPaise: 12000 })], null, [near]);
    expect(cart.lines[0]!.wasPaise).toBe(12000);
    expect(cart.itemsPaise).toBe(10000);
    expect(workOutCart([item()], null, [near]).lines[0]!.wasPaise).toBeNull();
  });
  it('never tells the browser how many pieces there are', () => {
    expect(JSON.stringify(workOutCart([item({ available: 37 })], null, [near]))).not.toContain('37');
  });
});
