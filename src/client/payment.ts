import type { PaymentResult } from '../domain/checkout-input.ts';
import { t } from '../i18n/index.ts';
import type { PaymentWindow } from '../services/payments.ts';

/** The part of Razorpay's window that the store uses. The laptop's own window is made to fit it. */
export type WindowOptions = {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill: { name: string; email: string; contact: string };
  theme: { color: string };
  /** In seconds. The window closes by itself when the pieces are given back. */
  timeout: number;
  modal: { confirm_close: boolean; ondismiss: () => void };
  handler: (answer: { razorpay_payment_id: string; razorpay_signature: string }) => void;
};
type RazorpayWindow = new (options: WindowOptions) => { open: () => void };

const address = 'https://checkout.razorpay.com/v1/checkout.js';
let loading: Promise<RazorpayWindow> | null = null;

function loadRazorpay(): Promise<RazorpayWindow> {
  loading ??= new Promise<RazorpayWindow>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = address;
    script.onload = () => {
      const loaded = (window as unknown as { Razorpay?: RazorpayWindow }).Razorpay;
      if (loaded) resolve(loaded);
      else reject(new Error('Razorpay did not start'));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('Razorpay did not load'));
    };
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    loading = null; // The next press tries again.
    throw error;
  });
  return loading;
}

export type PaymentEnd =
  | { kind: 'paid'; result: PaymentResult }
  /** Closed without paying, as far as the browser knows. */
  | { kind: 'closed' }
  | { kind: 'blocked' };

/** Opens the payment window and waits until the shopper is done with it. */
export async function openPayment(payment: PaymentWindow): Promise<PaymentEnd> {
  let Window: RazorpayWindow;
  try {
    Window = payment.isLaptop ? (await import('./laptop-payment.ts')).LaptopPayment : await loadRazorpay();
  } catch {
    return { kind: 'blocked' };
  }
  return new Promise((resolve) => {
    let timer = 0;
    const end = (how: PaymentEnd) => {
      clearInterval(timer);
      resolve(how);
    };
    new Window({
      key: payment.keyId,
      amount: payment.amountPaise,
      currency: 'INR',
      name: t('brand.name'),
      description: t('order.title', { number: payment.number }),
      order_id: payment.razorpayOrderId,
      prefill: { name: payment.name, email: payment.email, contact: `+91${payment.phone}` },
      theme: { color: getComputedStyle(document.documentElement).getPropertyValue('--ground').trim() },
      timeout: Math.max(30, Math.floor((payment.payBy - Date.now()) / 1000)),
      modal: { confirm_close: true, ondismiss: () => end({ kind: 'closed' }) },
      handler: (answer) =>
        end({
          kind: 'paid',
          result: { paymentId: answer.razorpay_payment_id, signature: answer.razorpay_signature },
        }),
    }).open();
    timer = watchClosing(() => end({ kind: 'closed' }));
  });
}

/**
 * When Razorpay cannot show its form, its window goes away without telling the page (seen in
 * December 2026). Without this the shopper would be left in front of a button that never wakes up.
 */
function watchClosing(closed: () => void) {
  let wasOpen = false;
  let hiddenFor = 0;
  return window.setInterval(() => {
    const frame = document.querySelector<HTMLElement>('.razorpay-container');
    const isOpen = Boolean(frame && frame.style.display !== 'none');
    wasOpen ||= isOpen;
    hiddenFor = isOpen ? 0 : hiddenFor + 1;
    // A payment also hides it, a moment before its result arrives, so this waits a little.
    if (wasOpen && hiddenFor === 3) closed();
  }, 500);
}
