import { formatRupees } from '../domain/money.ts';
import type { PaymentResult } from '../domain/checkout-input.ts';
import { t } from '../i18n/index.ts';
import { post } from './api.ts';
import './laptop-payment.css';
import type { WindowOptions } from './payment.ts';

/** Stands in for Razorpay's window on a laptop without keys. Loaded only there. */
export class LaptopPayment {
  private readonly options: WindowOptions;
  constructor(options: WindowOptions) {
    this.options = options;
  }

  open() {
    const { amount, order_id: orderId, handler, modal } = this.options;
    const dialog = document.createElement('dialog');
    dialog.className = 'laptop-payment';
    dialog.setAttribute('aria-labelledby', 'laptop-payment-title');
    const add = <Tag extends keyof HTMLElementTagNameMap>(tag: Tag, text: string, className = '') => {
      const element = document.createElement(tag);
      element.textContent = text;
      element.className = className;
      dialog.appendChild(element);
      return element;
    };
    const button = (text: string, className: string, press: () => void) => {
      const element = add('button', text, className);
      element.type = 'button';
      element.addEventListener('click', press);
    };
    add('h2', t('laptop.payTitle', { amount: formatRupees(amount) })).id = 'laptop-payment-title';
    add('p', t('laptop.payText'), 'soft');
    const message = add('p', '', 'problem');
    message.setAttribute('role', 'alert');

    const finish = (then: () => void) => {
      dialog.close();
      dialog.remove();
      then();
    };
    const attempt = async (succeeds: boolean) => {
      message.textContent = '';
      type Answer = { paid: boolean; result: PaymentResult };
      const answer = await post<Answer>('/api/laptop-razorpay/pay', { orderId, succeeds });
      if (!answer.ok) message.textContent = answer.message;
      else if (!answer.data.paid) message.textContent = t('laptop.payFailed');
      else {
        const { paymentId, signature } = answer.data.result;
        finish(() => handler({ razorpay_payment_id: paymentId, razorpay_signature: signature }));
      }
    };
    button(t('laptop.payYes'), 'button', () => void attempt(true));
    button(t('laptop.payNo'), 'button quiet', () => void attempt(false));
    button(t('laptop.payClose'), 'text-button', () => finish(modal.ondismiss));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(modal.ondismiss);
    });
    document.body.appendChild(dialog);
    dialog.showModal();
  }
}
