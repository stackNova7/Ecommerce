import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canCancel, canMove, orderStatuses } from '../../src/domain/order.ts';
import {
  createRazorpayOrder,
  isPaidResult,
  isNotification,
  PaymentEntity,
  razorpayFrom,
} from '../../src/services/razorpay.ts';
import { sign } from '../../src/services/signature.ts';

const laptop = { APP_ENV: 'local', SITE_URL: 'http://localhost:4321' };
const keys = (id: string) => ({
  RAZORPAY_KEY_ID: id,
  RAZORPAY_KEY_SECRET: 'secret',
  RAZORPAY_WEBHOOK_SECRET: 'other secret',
});

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the steps of an order', () => {
  it('never lead from paid to unpaid', () => {
    const unpaid = ['awaiting_payment', 'awaiting_confirmation', 'expired'] as const;
    for (const from of ['held', 'confirmed', 'packed', 'shipped', 'delivered'] as const) {
      for (const to of unpaid) expect(canMove(from, to)).toBe(false);
    }
  });
  it('skip none of packing, sending and arriving, and never go back', () => {
    const way = ['confirmed', 'packed', 'shipped', 'delivered'] as const;
    for (const [index, from] of way.entries()) {
      const next = orderStatuses.filter(
        (to) => canMove(from, to) && !['cancelled', 'came_back'].includes(to),
      );
      expect(next).toEqual(way.slice(index + 1, index + 2));
    }
  });
  it('let an order be cancelled until its parcel leaves', () => {
    const open = orderStatuses.filter((from) => canMove(from, 'cancelled'));
    expect(open).toEqual(['awaiting_confirmation', 'confirmed', 'packed', 'held']);
    // What nobody took can only come back once it has left.
    expect(orderStatuses.filter((from) => canMove(from, 'came_back'))).toEqual(['shipped']);
    // A held order is for the owner to end.
    expect(orderStatuses.filter(canCancel)).toEqual(open.slice(0, 3));
  });
  it('let a late payment through', () => {
    expect(canMove('awaiting_payment', 'confirmed')).toBe(true);
    expect(canMove('expired', 'confirmed')).toBe(true);
    expect(canMove('expired', 'held')).toBe(false);
  });
});

describe('Razorpay keys', () => {
  it('are used only on the copy of the store they are meant for', () => {
    const live = { APP_ENV: 'live', SITE_URL: 'https://shop.example' };
    const test = { ...live, APP_ENV: 'test' };
    expect(razorpayFrom({ ...live, ...keys('rzp_live_1') })).toMatchObject({
      keyId: 'rzp_live_1',
      isLaptop: false,
    });
    expect(razorpayFrom({ ...test, ...keys('rzp_test_1') })).toMatchObject({
      keyId: 'rzp_test_1',
      isLaptop: false,
    });
    expect(razorpayFrom({ ...laptop, ...keys('rzp_test_1') })).toMatchObject({ isLaptop: false });
    expect(razorpayFrom({ ...live, ...keys('rzp_test_1') })).toBeNull();
    expect(razorpayFrom({ ...test, ...keys('rzp_live_1') })).toBeNull();
    expect(razorpayFrom({ ...laptop, ...keys('rzp_live_1') })).toBeNull();
  });
  it('are missing: payments are off online, and a laptop uses its own stand-in', () => {
    expect(razorpayFrom({ ...laptop, APP_ENV: 'live' })).toBeNull();
    expect(razorpayFrom({ ...laptop, APP_ENV: 'test' })).toBeNull();
    expect(razorpayFrom({ ...laptop, ...keys('') })).toMatchObject({
      isLaptop: true,
      api: 'http://localhost:4321/api/laptop-razorpay/v1',
    });
  });
});

describe('signatures', () => {
  const razorpay = { ...razorpayFrom(laptop)!, secret: 'EnLs21M47BllR3X8PSFtjtbd' };
  const signature = '0d4e745a1838664ad6c9c9902212a32d627d68e917290b0ad5f08ff4561bc50f';
  it("match the example in Razorpay's documentation", async () => {
    const result = { paymentId: 'pay_IH4NVgf4Dreq1l', signature };
    expect(await isPaidResult(razorpay, 'order_IEIaMR65cu6nz3', result)).toBe(true);
    expect(await isPaidResult(razorpay, 'order_IEIaMR65cu6nz4', result)).toBe(false);
    for (const wrong of [
      '',
      'x',
      signature.toUpperCase(),
      signature.slice(1),
      `${signature.slice(0, -1)}e`,
    ]) {
      expect(await isPaidResult(razorpay, 'order_IEIaMR65cu6nz3', { ...result, signature: wrong })).toBe(
        false,
      );
    }
  });
  it('of a notification cover every letter of it', async () => {
    const raw = '{"event":"payment.captured","name":"आशा"}';
    const right = await sign(raw, 'secret');
    expect(await isNotification('secret', raw, right)).toBe(true);
    expect(await isNotification('secret', `${raw}\n`, right)).toBe(false);
    expect(await isNotification('other', raw, right)).toBe(false);
  });
});

describe("Razorpay's description of a payment", () => {
  const entity = { id: 'pay_1', order_id: 'order_1', amount: 100, currency: 'INR', status: 'captured' };
  it('counts as paid only once the money is there', () => {
    expect(PaymentEntity.parse(entity)).toMatchObject({ status: 'paid', orderId: 'order_1', method: null });
    expect(PaymentEntity.parse({ ...entity, status: 'failed' })).toMatchObject({ status: 'failed' });
    for (const status of ['created', 'authorized', 'refunded', 'something new']) {
      expect(PaymentEntity.parse({ ...entity, status })).toBeNull();
    }
    expect(PaymentEntity.parse({ ...entity, order_id: null })).toBeNull();
    expect(PaymentEntity.safeParse({ ...entity, amount: '100' }).success).toBe(false);
  });
});

describe('a question to Razorpay', () => {
  it('carries the keys, the amount in paise and automatic capture', async () => {
    const ask = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ id: 'order_1' }));
    vi.stubGlobal('fetch', ask);
    const razorpay = razorpayFrom({ ...laptop, ...keys('rzp_test_1') })!;
    expect(await createRazorpayOrder(razorpay, { number: 'ZN12345678', totalPaise: 134800 })).toBe('order_1');
    const [url, options] = ask.mock.calls[0]!;
    expect(url).toBe('https://api.razorpay.com/v1/orders');
    expect(options.headers).toMatchObject({ authorization: `Basic ${btoa('rzp_test_1:secret')}` });
    const body = JSON.parse(String(options.body)) as { receipt: string };
    expect(body).toMatchObject({ amount: 134800, currency: 'INR', payment: { capture: 'automatic' } });
    expect(body.receipt.length).toBeLessThanOrEqual(40);
  });
  it("gives Razorpay's own reason when it is refused", async () => {
    const refusal = { error: { code: 'BAD_REQUEST_ERROR', description: 'Authentication failed' } };
    vi.stubGlobal('fetch', async () => Response.json(refusal, { status: 401 }));
    const razorpay = razorpayFrom({ ...laptop, ...keys('rzp_test_1') })!;
    await expect(createRazorpayOrder(razorpay, { number: 'ZN12345678', totalPaise: 100 })).rejects.toThrow(
      'Razorpay answered 401 Authentication failed',
    );
  });
});
