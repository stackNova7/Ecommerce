import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { get, post, put, remove } from '../../client/api.ts';
import { setCartCount, type CartAnswer } from '../../client/cart.ts';
import { keepDraft, readDraft } from '../../client/checkout-draft.ts';
import { rememberPincode, savedPincode } from '../../client/delivery.ts';
import { openPayment } from '../../client/payment.ts';
import { AddressInput, type Address } from '../../domain/address.ts';
import type { Cart } from '../../domain/cart.ts';
import { cashText, type CashOffer } from '../../domain/cash.ts';
import { couponText } from '../../domain/coupon.ts';
import { cleanPincode } from '../../domain/delivery.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { formatRupees } from '../../domain/money.ts';
import { nameWithOptions } from '../../domain/options.ts';
import { holdMinutes, type PayMethod } from '../../domain/order.ts';
import { statesOf } from '../../domain/states.ts';
import { t } from '../../i18n/index.ts';
import type { PaymentWindow } from '../../services/payments.ts';
import { AddressFields, AddressText, draftOf, type AddressDraft } from '../account/AddressFields.tsx';
import { CartTotals } from '../cart/Totals.tsx';
import { showProblems, TextField } from '../ui/fields.tsx';
import './checkout.css';
import { PersonCheck } from './PersonCheck.tsx';

type Props = {
  /** The email of whoever is signed in. */
  account: string | null;
  addresses: Address[];
  personKey: string | null;
};
type Placed = { number: string; payment: PaymentWindow | null };

const newKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
const other = 'other';

export default function Checkout({ account, addresses, personKey }: Props) {
  const [cart, setCart] = useState<Cart | null>(null);
  const [cash, setCash] = useState<CashOffer | null>(null);
  const [method, setMethod] = useState<PayMethod>('online');
  const [email, setEmail] = useState(() => readDraft().email ?? '');
  const [draft, setDraft] = useState(() => {
    const pincode = savedPincode() ?? '';
    const states = statesOf(pincode);
    const state = pincode && states.length === 1 ? states[0]! : '';
    return { ...draftOf(null), pincode, state, ...readDraft().address };
  });
  /** The id of a saved address, or "other" for the one in the form. */
  const [chosen, setChosen] = useState(addresses[0]?.id ?? other);
  const [save, setSave] = useState(!addresses.length);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [proof, setProof] = useState('');
  const [round, setRound] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const payButton = useRef<HTMLButtonElement>(null);
  /** The same press sent again after a lost answer keeps its key, so it cannot order twice. */
  const press = useRef<{ key: string; about: string } | null>(null);

  const saved = addresses.find((address) => address.id === chosen);
  const address: AddressDraft = saved ? draftOf(saved) : draft;
  const pincode = cleanPincode(address.pincode);

  function show(next: CartAnswer) {
    setCart(next.cart);
    setCash(next.cash);
    setCartCount(next.cart.count);
  }

  useEffect(() => {
    void get<CartAnswer>('/api/cart').then((answer) => {
      if (answer.ok) show(answer.data);
      else setMessage(answer.message);
    });
    // After going back from the order page the browser may show this page as it was left.
    const refresh = (event: PageTransitionEvent) => event.persisted && location.reload();
    addEventListener('pageshow', refresh);
    return () => removeEventListener('pageshow', refresh);
  }, []);

  // The address decides about delivery, so the total follows it.
  const isOld = Boolean(cart && pincode && pincode !== cart.pincode);
  useEffect(() => {
    if (!isOld || !pincode) return;
    let left = false;
    void put<CartAnswer>('/api/cart/pincode', { pincode }).then((answer) => {
      if (left) return;
      if (answer.ok) {
        show(answer.data);
        rememberPincode(pincode);
      } else setMessage(answer.message);
    });
    return () => {
      left = true;
    };
  }, [isOld, pincode]);

  useEffect(() => {
    if (!account) keepDraft({ email, address: draft });
  }, [account, email, draft]);

  const stopComplaining = (names: string[]) => {
    setMessage('');
    setProblems((now) => Object.fromEntries(Object.entries(now).filter(([name]) => !names.includes(name))));
  };
  const inForm = Object.fromEntries(
    Object.entries(problems)
      .filter(([name]) => name.startsWith('address.'))
      .map(([name, text]) => [name.slice('address.'.length), text]),
  );

  function refuse(fields: Record<string, string>, text: string) {
    showProblems(form.current, () => {
      setProblems(fields);
      // A saved address has no fields on the screen, so what is wrong with it is said here.
      const hidden = saved ? Object.entries(fields).find(([name]) => name.startsWith('address.')) : undefined;
      setMessage(hidden?.[1] ?? text);
    });
  }

  async function dropCoupon() {
    setMessage('');
    const answer = await remove<CartAnswer>('/api/cart/coupon');
    if (!answer.ok) return setMessage(answer.message);
    show(answer.data);
    payButton.current?.focus(); // The button that was pressed is gone.
  }

  // When the address or the total rules cash out, the shopper pays online, as the button then says.
  const inCash = method === 'cash' && cash !== null && !cash.problem;
  const cashFeePaise = inCash ? cash.feePaise : 0;
  const totalPaise = (cart?.totalPaise ?? 0) + cashFeePaise;

  async function order() {
    if (busy || !cart) return;
    const checked = AddressInput.omit({ isDefault: true }).safeParse(address);
    const fields: Record<string, string> = {};
    if (!account && !z.email().safeParse(email.trim()).success) fields['email'] = t('error.email');
    if (!checked.success) {
      for (const [name, text] of Object.entries(fieldProblems(checked.error)))
        fields[`address.${name}`] = text;
    }
    if (Object.keys(fields).length) return refuse(fields, t('error.fields'));
    if (cart.delivery.status === 'not_served' && !isOld) {
      return refuse(
        { 'address.pincode': t('pincode.notServed', { pincode: cart.pincode! }) },
        t('error.fields'),
      );
    }
    if (isOld) return; // The new total is on its way and must be seen first.

    setBusy(true);
    setMessage('');
    setProblems({});
    const wish = {
      ...(account ? {} : { email }),
      address: checked.data,
      saveAddress: Boolean(account) && !saved && save,
      method: inCash ? 'cash' : 'online',
      totalPaise,
    };
    const about = JSON.stringify(wish);
    if (press.current?.about !== about) press.current = { key: newKey(), about };
    const answer = await post<Placed>('/api/checkout', { key: press.current.key, person: proof, ...wish });
    if (!answer.ok) {
      if (answer.status) press.current = null;
      setRound((now) => now + 1);
      // Prices or stock may be the reason, so the screen shows them as they are now.
      const now = await get<CartAnswer>('/api/cart');
      setBusy(false);
      if (now.ok) show(now.data);
      return refuse(answer.fields ?? {}, answer.message);
    }
    const { number, payment } = answer.data;
    const page = `/orders/${number}`;
    if (payment) {
      const end = await openPayment(payment);
      // The order page asks again by itself, so a lost answer here loses nothing.
      if (end.kind === 'paid') await post(`/api${page}/payment`, end.result);
      if (end.kind !== 'closed') return location.assign(`${page}?window=${end.kind}`);
    }
    return location.assign(page);
  }

  if (!cart) {
    return (
      <p role={message ? 'alert' : 'status'} className={message ? 'message problem' : 'soft'}>
        {message || t('checkout.loading')}
      </p>
    );
  }
  if (!cart.lines.length) {
    return (
      <div className="checkout empty">
        <p className="soft">{t(cart.unavailable.length ? 'checkout.leftOut' : 'cart.empty')}</p>
        <a className="button" href={cart.unavailable.length ? '/cart' : '/shop'}>
          {t(cart.unavailable.length ? 'checkout.leftOutLink' : 'home.all')}
        </a>
      </div>
    );
  }
  const isKnown = cart.delivery.status === 'served' && !isOld;
  return (
    <form
      ref={form}
      className="checkout columns"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void order();
      }}
    >
      <div className="parts">
        <section aria-labelledby="contact-title">
          <h2 id="contact-title">{t('checkout.contact')}</h2>
          {account ? (
            <p>{account}</p>
          ) : (
            <>
              <a className="sign-in" href="/login?next=/checkout">
                {t('checkout.signIn')}
              </a>
              <TextField
                label={t('login.email')}
                type="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                hint={t('checkout.emailHint')}
                value={email}
                error={problems['email']}
                onChange={(event) => {
                  setEmail(event.target.value);
                  stopComplaining(['email']);
                }}
              />
            </>
          )}
        </section>
        <section aria-labelledby="address-title">
          <h2 id="address-title">{t('checkout.address')}</h2>
          {addresses.length > 0 && (
            <div className="choices" role="radiogroup" aria-labelledby="address-title">
              {[...addresses, null].map((item) => {
                const value = item?.id ?? other;
                return (
                  <label key={value}>
                    <input
                      type="radio"
                      name="address"
                      value={value}
                      checked={chosen === value}
                      onChange={() => {
                        setChosen(value);
                        setProblems({});
                        setMessage('');
                      }}
                    />
                    <span>{item ? <AddressText address={item} /> : t('checkout.other')}</span>
                  </label>
                );
              })}
            </div>
          )}
          {!saved && (
            <div className="fields">
              <AddressFields
                draft={draft}
                problems={inForm}
                edit={(part) => {
                  setDraft((now) => ({ ...now, ...part }));
                  stopComplaining(Object.keys(part).map((name) => `address.${name}`));
                }}
              />
              {account && (
                <label className="tick">
                  <input type="checkbox" checked={save} onChange={(event) => setSave(event.target.checked)} />
                  {t('checkout.save')}
                </label>
              )}
            </div>
          )}
        </section>
        {cash && cash.problem !== 'off' && cash.problem !== 'nothing_to_pay' && (
          <section aria-labelledby="how-title">
            <h2 id="how-title">{t('checkout.how.title')}</h2>
            <div className="choices" role="radiogroup" aria-labelledby="how-title">
              <label>
                <input
                  type="radio"
                  name="method"
                  checked={!inCash}
                  onChange={() => {
                    setMethod('online');
                    setMessage('');
                  }}
                />
                <span>
                  <strong>{t('checkout.online')}</strong>
                  <span className="soft small">{t('checkout.onlineText')}</span>
                </span>
              </label>
              <label>
                <input
                  type="radio"
                  name="method"
                  checked={inCash}
                  disabled={cash.problem !== null}
                  onChange={() => {
                    setMethod('cash');
                    setMessage('');
                  }}
                />
                <span>
                  <strong>{t('checkout.cash')}</strong>
                  <span className="soft small">
                    {cash.problem
                      ? cashText(cash)
                      : cash.feePaise
                        ? t('checkout.cashExtra', { amount: formatRupees(cash.feePaise) })
                        : t('checkout.cashText')}
                  </span>
                </span>
              </label>
            </div>
          </section>
        )}
      </div>
      <aside aria-labelledby="order-title" aria-busy={isOld}>
        <h2 id="order-title">{t('checkout.order')}</h2>
        <ul>
          {cart.lines.map((line) => (
            <li key={line.sku}>
              <span>
                {nameWithOptions(line)}
                {line.quantity > 1 && (
                  <span className="soft small">{t('order.quantity', { count: line.quantity })}</span>
                )}
              </span>
              <span className="numbers">{formatRupees(line.pricePaise * line.quantity)}</span>
            </li>
          ))}
        </ul>
        {cart.unavailable.length > 0 && <p className="soft small">{t('checkout.leftOut')}</p>}
        <a href="/cart">{t('checkout.change')}</a>
        <CartTotals cart={cart} cashFeePaise={cashFeePaise} />
        {cart.coupon && (
          <div>
            {cart.coupon.problem && <p>{couponText(cart.coupon.problem, cart.coupon.code)}</p>}
            <button type="button" className="text-button" onClick={() => void dropCoupon()}>
              {t('coupon.takeOut')}
            </button>
          </div>
        )}
        {cart.delivery.status === 'served' && (
          <p>{t('product.arrives', { min: cart.delivery.daysMin, max: cart.delivery.daysMax })}</p>
        )}
        {cart.delivery.status === 'not_served' && !isOld && (
          <p className="problem">{t('pincode.notServed', { pincode: cart.pincode! })}</p>
        )}
        {personKey && <PersonCheck siteKey={personKey} round={round} prove={setProof} />}
        <button ref={payButton} type="submit" className="button" aria-busy={busy || isOld}>
          {busy
            ? t('checkout.opening')
            : !isKnown
              ? t(inCash ? 'checkout.place' : 'checkout.payAny')
              : totalPaise
                ? t(inCash ? 'checkout.placeCash' : 'checkout.pay', { amount: formatRupees(totalPaise) })
                : t('checkout.place')}
        </button>
        <p className="problem" role="alert">
          {message}
        </p>
        <p className="soft small">
          {inCash
            ? t('checkout.cashHow', { hours: cash.confirmHours })
            : `${t('checkout.how')} ${t('checkout.hold', { minutes: holdMinutes })}`}
        </p>
      </aside>
    </form>
  );
}
