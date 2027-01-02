import { useEffect, useRef, useState } from 'react';
import { get, post, type Answer } from '../../client/api.ts';
import { setCartCount, type CartAnswer } from '../../client/cart.ts';
import { keepDraft } from '../../client/checkout-draft.ts';
import { openPayment } from '../../client/payment.ts';
import type { PaymentResult } from '../../domain/checkout-input.ts';
import { clockTime, exactTime, fullDate } from '../../domain/dates.ts';
import { formatRupees } from '../../domain/money.ts';
import { shortDate } from '../../domain/price-history.ts';
import { t } from '../../i18n/index.ts';
import type { OrderView } from '../../services/order-page.ts';
import './checkout.css';
import { CancelOrder } from './CancelOrder.tsx';
import { OrderDetails } from './OrderDetails.tsx';
import { Parcel } from './Parcel.tsx';
import { RefundFacts, ReturnCard } from './ReturnCard.tsx';

type OrderAnswer = { order: OrderView };

type Props = {
  first: OrderView;
  /** How the payment window on the checkout page ended: "paid", "blocked", or nothing to say. */
  ended: string | null;
  /** Emails are not sent there, so the page says where they are. */
  isLaptop: boolean;
};

export default function OrderScreen({ first, ended, isLaptop }: Props) {
  const [order, setOrder] = useState(first);
  /** Razorpay's window said "paid", and the money is not confirmed yet. */
  const [isChecking, setChecking] = useState(ended === 'paid');
  const [busy, setBusy] = useState<'pay' | 'confirm' | 'email' | 'cancel' | null>(null);
  const [message, setMessage] = useState(ended === 'blocked' ? t('order.windowBlocked') : '');
  const [isSentAgain, setSentAgain] = useState(false);
  const news = useRef<HTMLHeadingElement>(null);
  /** What the payment window gave us, until the store has it. */
  const proof = useRef<PaymentResult | null>(null);
  const page = `/api/orders/${order.number}`;
  const { status, refund, cash, cancelledBy } = order;
  const isUnpaid = status === 'awaiting_payment' || (isChecking && cash !== null);
  const isUnconfirmed = status === 'awaiting_confirmation';

  // It counts once. After a reload the shopper can pay again.
  useEffect(() => {
    if (ended) history.replaceState(null, '', location.pathname);
  }, []);

  // The bank can answer after this page has opened, and the link in the email may be opened on
  // another device, so the page asks until it knows.
  useEffect(() => {
    if ((!isUnpaid && !isUnconfirmed) || busy) return;
    const started = Date.now();
    const until = isUnpaid ? order.payBy + 120_000 : started + 15 * 60_000;
    let timer = 0;
    let left = false;
    const ask = async () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') {
        const { current } = proof;
        const answer = current
          ? await post<OrderAnswer>(`${page}/payment`, current)
          : await get<OrderAnswer>(page);
        if (left) return;
        if (answer.ok) setOrder(answer.data.order);
        else if (current && answer.status) setMessage(answer.message);
        // Without any answer the connection was lost, so the next round sends it again.
        if (answer.ok || answer.status) proof.current = null;
      }
      again();
    };
    const again = () => {
      if (left) return;
      if (Date.now() > until) {
        // A cash order goes on without that payment. If it does arrive later, it still counts.
        if (cash) setChecking(false);
        return;
      }
      const isSoon = isUnpaid && Date.now() - started < 60_000;
      clearTimeout(timer);
      timer = window.setTimeout(() => void ask(), isSoon ? 3000 : 15_000);
    };
    // Coming back from the email is the moment to look again.
    const comeBack = () => document.visibilityState === 'visible' && void ask();
    document.addEventListener('visibilitychange', comeBack);
    if (proof.current) void ask();
    else again();
    return () => {
      left = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', comeBack);
    };
  }, [isUnpaid, isUnconfirmed, busy]);

  // A parcel moves while the page lies open in another tab.
  const isMoving = status === 'confirmed' || status === 'packed' || status === 'shipped';
  useEffect(() => {
    if (!isMoving) return;
    const comeBack = async () => {
      if (document.visibilityState !== 'visible') return;
      const answer = await get<OrderAnswer>(page);
      if (answer.ok) setOrder(answer.data.order);
    };
    document.addEventListener('visibilitychange', comeBack);
    return () => document.removeEventListener('visibilitychange', comeBack);
  }, [isMoving]);

  useEffect(() => {
    if (status !== 'confirmed' && status !== 'awaiting_confirmation') return;
    setMessage('');
    keepDraft(null);
    // What was bought has left the cart, so the number beside it changes.
    void get<CartAnswer>('/api/cart').then((answer) => {
      if (answer.ok) setCartCount(answer.data.cart.count);
    });
  }, [status]);

  /** Sends one press to the store and shows the order as it is then. */
  async function change(what: NonNullable<typeof busy>, path: string): Promise<Answer<OrderAnswer>> {
    setBusy(what);
    setMessage('');
    setSentAgain(false);
    const answer = await post<OrderAnswer>(`${page}/${path}`);
    if (answer.ok) setOrder(answer.data.order);
    else setMessage(answer.message);
    return answer;
  }

  async function pay() {
    if (busy) return;
    setBusy('pay');
    setMessage('');
    let { payment } = order;
    if (cash) {
      const answer = await change('pay', 'online');
      payment = answer.ok ? answer.data.order.payment : null;
      // Meanwhile it may have been paid or cancelled, and then this button is gone.
      if (answer.ok && !payment) news.current?.focus();
    }
    const end = payment && (await openPayment(payment));
    if (end?.kind === 'blocked') setMessage(t('order.windowBlocked'));
    if (end?.kind === 'paid') {
      proof.current = end.result;
      setChecking(true);
      news.current?.focus(); // The button that was pressed goes away.
    }
    setBusy(null);
  }

  async function confirm() {
    if (busy) return;
    const answer = await change('confirm', 'confirm');
    setBusy(null);
    if (answer.ok) news.current?.focus();
  }

  async function cancel() {
    if (busy) return;
    const answer = await change('cancel', 'cancel');
    setBusy(null);
    if (answer.ok) news.current?.focus();
  }

  async function sendAgain() {
    if (busy) return;
    const answer = await change('email', 'email');
    setBusy(null);
    setSentAgain(answer.ok);
  }

  const amount = refund && formatRupees(refund.amountPaise);
  const refundTitle =
    refund &&
    (refund.sentAt
      ? t('order.refundSent', { amount: amount!, date: shortDate(refund.sentAt) })
      : t('order.refundWaiting', { amount: amount! }));
  const refundText = refund && `${t(`refund.${refund.reason}`)} ${t('order.refundText')}`;
  const total = formatRupees(order.totalPaise);
  const confirmBy = cash ? exactTime(cash.confirmBy) : '';
  const days = { min: order.daysMin, max: order.daysMax };
  const [title, text] =
    isUnpaid && isChecking
      ? [t('order.checking'), t('order.checkingText')]
      : {
          awaiting_payment: [
            t('order.waiting'),
            order.payment ? t('order.waitingText', { time: clockTime(order.payBy) }) : t('order.cannotPay'),
          ],
          awaiting_confirmation: cash?.canConfirm
            ? [t('order.toConfirm'), t('order.toConfirmText', { amount: total, time: confirmBy })]
            : [t('order.checkEmail'), t('order.checkEmailText', { email: order.email, time: confirmBy })],
          confirmed: [
            t('order.confirmed'),
            `${cash ? t('order.confirmedCash', { ...days, amount: total }) : t('order.confirmedText', days)} ${t('order.emailed', { email: order.email })}`,
          ],
          packed: [
            t('order.packed'),
            `${t('order.packedText')} ${cash ? t('order.confirmedCash', { ...days, amount: total }) : t('order.confirmedText', days)}`,
          ],
          shipped: [
            t('order.shipped'),
            t(cash ? 'order.shippedCash' : 'order.shippedText', {
              courier: order.shipment?.courier ?? '',
              amount: total,
            }),
          ],
          delivered: [
            t('order.delivered'),
            t('order.deliveredText', { date: exactTime(order.shipment?.deliveredAt ?? order.placedAt) }),
          ],
          came_back: [t('order.cameBack'), t(refund ? 'order.cameBackRefund' : 'order.cameBackCash')],
          expired: refund ? [refundTitle, refundText] : [t('order.expired'), t('order.expiredText')],
          cancelled:
            refund && refund.reason !== 'cancelled' && refund.reason !== 'store_cancelled'
              ? [refundTitle, refundText]
              : [
                  t('order.cancelled'),
                  t(
                    cancelledBy === 'customer'
                      ? refund
                        ? 'order.cancelledRefund'
                        : 'order.cancelledByYou'
                      : cancelledBy === 'store'
                        ? refund
                          ? 'order.cancelledRefundStore'
                          : 'order.cancelledByStore'
                        : 'order.cancelledText',
                  ),
                ],
          held: [t('order.held'), t('order.heldText', { email: order.email })],
        }[status];

  const payable =
    isUnpaid && isChecking ? null : cash ? cash.onlinePaise : order.payment ? order.totalPaise : null;
  const payText = payable !== null && {
    label: t(cash ? 'order.payOnline' : 'checkout.pay', { amount: formatRupees(payable) }),
    saves: cash?.feePaise ? t('order.saveFee', { amount: formatRupees(cash.feePaise) }) : null,
  };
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
      <div className="buttons">
        {cash?.canConfirm && !isUnpaid && (
          <button
            type="button"
            className="button"
            aria-busy={busy === 'confirm'}
            onClick={() => void confirm()}
          >
            {t(busy === 'confirm' ? 'checkout.opening' : 'order.confirm')}
          </button>
        )}
        {payText && (
          <button
            type="button"
            className={cash ? 'button quiet' : 'button'}
            aria-busy={busy === 'pay'}
            onClick={() => void pay()}
          >
            {busy === 'pay' ? t('checkout.opening') : payText.label}
          </button>
        )}
        {order.hasInvoice && <a href={`/orders/${order.number}/invoice`}>{t('order.invoice')}</a>}
        {status === 'awaiting_payment' && !isChecking && <a href="/cart">{t('checkout.change')}</a>}
        {isUnconfirmed && !cash?.canConfirm && !isUnpaid && (
          <button
            type="button"
            className="text-button"
            aria-busy={busy === 'email'}
            onClick={() => void sendAgain()}
          >
            {t('order.emailAgain')}
          </button>
        )}
        {status === 'expired' && !refund && (
          <a className="button" href="/cart">
            {t('order.toCart')}
          </a>
        )}
        {status === 'cancelled' && !refund && (
          <a className="button" href="/shop">
            {t('order.toShop')}
          </a>
        )}
        <p role="status">{isSentAgain && t('order.emailSent')}</p>
      </div>
      {payText && payText.saves && <p className="soft">{payText.saves}</p>}
      {isLaptop && (status === 'confirmed' || (isUnconfirmed && !cash?.canConfirm)) && (
        <a className="laptop" href="/dev/emails" target="_blank" rel="noopener">
          {t('order.laptop')}
        </a>
      )}
      {status !== 'expired' && status !== 'cancelled' && status !== 'came_back' && refund && (
        <p>
          {refundTitle}. {refundText}
        </p>
      )}
      {refund && <RefundFacts refund={refund} />}
      {order.returns.map((one) => (
        <ReturnCard key={one.id} one={one} number={order.number} update={setOrder} />
      ))}
      <Parcel order={order} />
      {status === 'delivered' && (
        <p>
          <a className="more" href={`/orders/${order.number}/review`}>
            {t('order.review')}
          </a>
        </p>
      )}
      {order.returnable && (
        <p>
          <a className="more" href={`/orders/${order.number}/return`}>
            {t('order.sendBack')}
          </a>{' '}
          <span className="soft">{t('order.sendBackUntil', { date: fullDate(order.returnable.by) })}</span>
        </p>
      )}
      {order.canCancel && !isUnpaid && (
        <CancelOrder
          paidPaise={cash ? 0 : order.totalPaise}
          busy={busy === 'cancel'}
          cancel={() => void cancel()}
        />
      )}
      <p>
        <a className="more" href={`/complaints/new?order=${order.number}`}>
          {t('order.complain')}
        </a>
      </p>
      <OrderDetails order={order} />
    </div>
  );
}
