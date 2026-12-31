import { useEffect, useRef, useState } from 'react';
import { get, post } from '../../client/api.ts';
import { setCartCount, type CartAnswer } from '../../client/cart.ts';
import { keepDraft } from '../../client/checkout-draft.ts';
import { openPayment } from '../../client/payment.ts';
import type { PaymentResult } from '../../domain/checkout-input.ts';
import { formatRupees } from '../../domain/money.ts';
import { nameWithOptions } from '../../domain/options.ts';
import { shortDate } from '../../domain/price-history.ts';
import { t } from '../../i18n/index.ts';
import type { OrderView } from '../../services/payments.ts';
import { AddressText } from '../account/AddressFields.tsx';
import { Totals } from '../cart/Totals.tsx';
import './checkout.css';

type OrderAnswer = { order: OrderView };

const clock = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

type Props = {
  first: OrderView;
  /** How the payment window on the checkout page ended: "paid", "blocked", or nothing to say. */
  ended: string | null;
};

export default function OrderScreen({ first, ended }: Props) {
  const [order, setOrder] = useState(first);
  /** Razorpay's window said "paid", and the money is not confirmed yet. */
  const [isChecking, setChecking] = useState(ended === 'paid');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(ended === 'blocked' ? t('order.windowBlocked') : '');
  const news = useRef<HTMLHeadingElement>(null);
  /** What the payment window gave us, until the store has it. */
  const proof = useRef<PaymentResult | null>(null);
  const page = `/api/orders/${order.number}`;
  const isWaiting = order.status === 'awaiting_payment';

  // It counts once. After a reload the shopper can pay again.
  useEffect(() => {
    if (ended) history.replaceState(null, '', location.pathname);
  }, []);

  // The answer from the bank can arrive after this page has opened, so it asks until it knows.
  useEffect(() => {
    if (!isWaiting || busy) return;
    const started = Date.now();
    let timer = 0;
    let left = false;
    const ask = async () => {
      if (document.visibilityState === 'visible') {
        const { current } = proof;
        const answer = current
          ? await post<OrderAnswer>(`${page}/payment`, current)
          : await get<OrderAnswer>(page);
        if (answer.ok) setOrder(answer.data.order);
        else if (current && answer.status) setMessage(answer.message);
        // Without any answer the connection was lost, so the next round sends it again.
        if (answer.ok || answer.status) proof.current = null;
      }
      again();
    };
    const again = () => {
      if (left || Date.now() > order.payBy + 120_000) return;
      const isNew = Date.now() - started < 60_000;
      timer = window.setTimeout(() => void ask(), isNew ? 3000 : 15_000);
    };
    if (proof.current) void ask();
    else again();
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [isWaiting, busy]);

  useEffect(() => {
    if (order.status !== 'confirmed') return;
    setMessage('');
    keepDraft(null);
    // What was bought has left the cart, so the number beside it changes.
    void get<CartAnswer>('/api/cart').then((answer) => {
      if (answer.ok) setCartCount(answer.data.cart.count);
    });
  }, [order.status]);

  async function pay() {
    if (busy || !order.payment) return;
    setBusy(true);
    setMessage('');
    const end = await openPayment(order.payment);
    if (end.kind === 'blocked') setMessage(t('order.windowBlocked'));
    if (end.kind === 'paid') {
      proof.current = end.result;
      setChecking(true);
      news.current?.focus(); // The button that was pressed goes away.
    }
    setBusy(false);
  }

  const { status, refund } = order;
  const amount = refund && formatRupees(refund.amountPaise);
  const refundTitle =
    refund &&
    (refund.sentAt
      ? t('order.refundSent', { amount: amount!, date: shortDate(refund.sentAt) })
      : t('order.refundWaiting', { amount: amount! }));
  const refundText = refund && `${t(`refund.${refund.reason}`)} ${t('order.refundText')}`;
  const [title, text] = {
    awaiting_payment: isChecking
      ? [t('order.checking'), t('order.checkingText')]
      : [
          t('order.waiting'),
          order.payment ? t('order.waitingText', { time: clock.format(order.payBy) }) : t('order.cannotPay'),
        ],
    confirmed: [t('order.confirmed'), t('order.confirmedText', { min: order.daysMin, max: order.daysMax })],
    expired: refund ? [refundTitle, refundText] : [t('order.expired'), t('order.expiredText')],
    held: [t('order.held'), t('order.heldText', { email: order.email })],
  }[status];

  return (
    <div className="order">
      <div className="news" role="status">
        <h2 ref={news} tabIndex={-1}>
          {title}
        </h2>
        <p>{text}</p>
      </div>
      {message && (
        <p className="problem" role="alert">
          {message}
        </p>
      )}
      {isWaiting && !isChecking && (
        <div className="buttons">
          {order.payment && (
            <button type="button" className="button" aria-busy={busy} onClick={() => void pay()}>
              {busy ? t('checkout.opening') : t('checkout.pay', { amount: formatRupees(order.totalPaise) })}
            </button>
          )}
          <a href="/cart">{t('checkout.change')}</a>
        </div>
      )}
      {status === 'expired' && !refund && (
        <a className="button" href="/cart">
          {t('order.toCart')}
        </a>
      )}
      {status === 'confirmed' && refund && (
        <p>
          {refundTitle}. {refundText}
        </p>
      )}
      <div className="columns">
        <section aria-labelledby="items-title">
          <h2 id="items-title">{t('order.items')}</h2>
          <ul className="bought">
            {order.lines.map((line) => (
              <li key={line.sku}>
                {line.picture ? (
                  <img src={line.picture.source} alt={line.picture.alt} width="88" height="110" />
                ) : (
                  <span className="no-picture" />
                )}
                <div>
                  <a href={`/p/${line.slug}?v=${encodeURIComponent(line.sku)}`}>{nameWithOptions(line)}</a>
                  <p className="soft small">{t('order.quantity', { count: line.quantity })}</p>
                </div>
                <span className="numbers">{formatRupees(line.pricePaise * line.quantity)}</span>
              </li>
            ))}
          </ul>
        </section>
        <aside aria-labelledby="to-title">
          <h2 id="to-title">{t('order.deliverTo')}</h2>
          <address>
            <AddressText address={order.address} />
          </address>
          <Totals
            count={order.lines.reduce((sum, line) => sum + line.quantity, 0)}
            itemsPaise={order.itemsPaise}
            coupon={order.couponCode ? { code: order.couponCode, discountPaise: order.discountPaise } : null}
            delivery={{ label: t('cart.delivery'), text: formatRupees(order.deliveryPaise) }}
            total={{ label: t('order.total'), paise: order.totalPaise }}
          />
        </aside>
      </div>
    </div>
  );
}
