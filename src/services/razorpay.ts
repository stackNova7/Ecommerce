import { z } from 'zod';
import type { Payment } from '../db/queries/orders.ts';
import type { RazorpayRefund } from '../db/queries/refunds.ts';
import { latePaymentMinutes } from '../domain/order.ts';
import { isSigned } from './signature.ts';

export type RazorpaySettings = {
  APP_ENV: string;
  SITE_URL: string;
  /** Public. Starts with rzp_test_ or rzp_live_. */
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  /** Chosen by the owner when setting up notifications in Razorpay's dashboard. */
  RAZORPAY_WEBHOOK_SECRET?: string;
};

export type Razorpay = {
  api: string;
  keyId: string;
  secret: string;
  notificationSecret: string | null;
  /** The stand-in on a laptop, in src/api/laptop-razorpay.ts. No money and no internet needed. */
  isLaptop: boolean;
};

const laptop = { keyId: 'rzp_test_laptop', secret: 'laptop', notificationSecret: 'laptop', isLaptop: true };

/** Razorpay with the owner's keys, the stand-in on a laptop without keys, or null: no payments yet. */
export function razorpayFrom(settings: RazorpaySettings): Razorpay | null {
  const { RAZORPAY_KEY_ID: keyId, RAZORPAY_KEY_SECRET: secret } = settings;
  if (keyId && secret) {
    // Test keys on the live site would send goods nobody paid for. Live keys elsewhere would take
    // real money for orders that are not real.
    const right = settings.APP_ENV === 'live' ? 'rzp_live_' : 'rzp_test_';
    if (!keyId.startsWith(right)) {
      console.error(`Payments are off: this copy of the store needs a key that starts with ${right}`);
      return null;
    }
    return {
      api: 'https://api.razorpay.com/v1',
      keyId,
      secret,
      notificationSecret: settings.RAZORPAY_WEBHOOK_SECRET || null,
      isLaptop: false,
    };
  }
  if (settings.APP_ENV !== 'local') return null;
  return { api: new URL('/api/laptop-razorpay/v1', settings.SITE_URL).href, ...laptop };
}

/** Holds Razorpay's own description, which names the problem and no person. */
export class RazorpayError extends Error {
  override name = 'RazorpayError';
}

const Failure = z.object({ error: z.object({ description: z.string() }) });

async function ask<T>(
  razorpay: Razorpay,
  path: string,
  shape: z.ZodType<T>,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  const response = await fetch(`${razorpay.api}${path}`, {
    method: body ? 'POST' : 'GET',
    signal: AbortSignal.timeout(8000),
    headers: {
      authorization: `Basic ${btoa(`${razorpay.keyId}:${razorpay.secret}`)}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const description = Failure.safeParse(answer).data?.error.description ?? '';
    throw new RazorpayError(`Razorpay answered ${response.status} ${description}`.trim());
  }
  return shape.parse(answer);
}

const Made = z.object({ id: z.string().min(1).max(60) });

/** Starts a payment. Razorpay takes the money by itself, also when the bank answers late. */
export async function createRazorpayOrder(
  razorpay: Razorpay,
  { number, totalPaise }: { number: string; totalPaise: number },
): Promise<string> {
  const made = await ask(razorpay, '/orders', Made, {
    amount: totalPaise,
    currency: 'INR',
    // Razorpay refuses a receipt it has seen. A new ending lets a try that got lost be repeated.
    receipt: `${number}-${crypto.randomUUID().slice(0, 8)}`,
    notes: { order: number },
    payment: {
      capture: 'automatic',
      capture_options: {
        automatic_expiry_period: latePaymentMinutes,
        manual_expiry_period: latePaymentMinutes,
        refund_speed: 'normal',
      },
    },
  });
  return made.id;
}

/** A payment as Razorpay describes it, in answers and in notifications. */
export const PaymentEntity = z
  .object({
    id: z.string().min(1).max(60),
    order_id: z.string().max(60).nullish(),
    amount: z.number().int(),
    currency: z.string().max(3),
    status: z.string().max(30),
    method: z.string().max(30).nullish(),
    error_description: z.string().nullish(),
  })
  .transform((entity): Payment | null => {
    // Only "captured" means that the store has the money. The other states are still on their way.
    const status = { captured: 'paid', failed: 'failed' }[entity.status] as Payment['status'] | undefined;
    if (!status || !entity.order_id) return null;
    return {
      id: entity.id,
      orderId: entity.order_id,
      amountPaise: entity.amount,
      currency: entity.currency,
      status,
      method: entity.method ?? null,
      error: entity.error_description?.slice(0, 300) ?? null,
    };
  });

/** Every try to pay for an order that has ended, in one way or the other. */
export async function listRazorpayPayments(razorpay: Razorpay, razorpayOrderId: string): Promise<Payment[]> {
  const path = `/orders/${encodeURIComponent(razorpayOrderId)}/payments`;
  const { items } = await ask(razorpay, path, z.object({ items: z.array(PaymentEntity) }));
  return items.filter((payment) => payment !== null);
}

const BankNumber = z.string().max(60).nullish();
/** A refund as Razorpay describes it, in answers and in notifications. */
export const RefundEntity = z
  .object({
    id: z.string().min(1).max(60),
    status: z.string().max(30),
    /** Which of the three it is depends on how the customer paid. */
    acquirer_data: z.object({ arn: BankNumber, rrn: BankNumber, utr: BankNumber }).nullish().catch(null),
  })
  .transform(({ id, status, acquirer_data: bank }): RazorpayRefund => ({
    id,
    status: status === 'processed' ? 'arrived' : status === 'failed' ? 'failed' : 'on_its_way',
    reference: bank?.arn || bank?.rrn || bank?.utr || null,
  }));

/** Asking again with the same key never sends the money twice. */
export async function sendRazorpayRefund(
  razorpay: Razorpay,
  refund: { key: string; paymentId: string; amountPaise: number; number: string },
): Promise<RazorpayRefund> {
  return ask(
    razorpay,
    `/payments/${encodeURIComponent(refund.paymentId)}/refund`,
    RefundEntity,
    { amount: refund.amountPaise, speed: 'normal', receipt: refund.key, notes: { order: refund.number } },
    { 'x-refund-idempotency': refund.key },
  );
}

export const readRazorpayRefund = (razorpay: Razorpay, id: string): Promise<RazorpayRefund> =>
  ask(razorpay, `/refunds/${encodeURIComponent(id)}`, RefundEntity);

/** Whether what the browser brings back really comes from Razorpay, for this order. */
export const isPaidResult = (
  razorpay: Razorpay,
  razorpayOrderId: string,
  result: { paymentId: string; signature: string },
) => isSigned(`${razorpayOrderId}|${result.paymentId}`, result.signature, razorpay.secret);

/** `raw` must be the message exactly as it arrived. */
export const isNotification = (secret: string, raw: string, signature: string) =>
  isSigned(raw, signature, secret);
