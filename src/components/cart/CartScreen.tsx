import { useEffect, useRef, useState } from 'react';
import { get, post, put, remove, type Answer } from '../../client/api.ts';
import { setCartCount, type CartAnswer } from '../../client/cart.ts';
import { rememberPincode, savedPincode } from '../../client/delivery.ts';
import type { Cart, CartLine } from '../../domain/cart.ts';
import { couponText } from '../../domain/coupon.ts';
import { cleanPincode } from '../../domain/delivery.ts';
import { formatRupees } from '../../domain/money.ts';
import { optionText } from '../../domain/options.ts';
import { t } from '../../i18n/index.ts';
import { TextField } from '../ui/fields.tsx';
import './cart.css';

const nameOf = ({ name, options }: CartLine) => {
  const chosen = optionText(options);
  return chosen ? `${name}, ${chosen}` : name;
};

type Note = { text: string; bad?: boolean; undo?: CartLine };

export default function CartScreen() {
  const [cart, setCart] = useState<Cart | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const noteRef = useRef<HTMLDivElement>(null);
  // One change at a time, in the order they were made, so the last answer is always the right one.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  function show(next: Cart) {
    setCart(next);
    setCartCount(next.count);
  }

  /** `quiet` leaves the message to the form that asked. */
  function change(
    send: () => Promise<Answer<CartAnswer>>,
    quiet: (answer: Answer<CartAnswer>) => boolean = () => false,
  ): Promise<Answer<CartAnswer>> {
    const work = queue.current.then(async () => {
      setBusy(true);
      const answer = await send();
      if (answer.ok) show(answer.data.cart);
      else if (!quiet(answer)) {
        // The screen may show what the shopper chose, so the real cart is read again.
        const real = await get<CartAnswer>('/api/cart');
        if (real.ok) show(real.data.cart);
        setNote({ text: answer.message, bad: true });
      }
      setBusy(false);
      return answer;
    });
    queue.current = work;
    return work;
  }

  useEffect(() => {
    void change(async () => {
      const answer = await get<CartAnswer>('/api/cart');
      // The pincode chosen last on this device wins over the one kept with the cart.
      const saved = savedPincode();
      if (!answer.ok || !saved || saved === answer.data.cart.pincode) {
        if (answer.ok && answer.data.cart.pincode) rememberPincode(answer.data.cart.pincode);
        return answer;
      }
      return put<CartAnswer>('/api/cart/pincode', { pincode: saved });
    });
  }, []);

  function setQuantity(line: CartLine, quantity: number) {
    setNote(null);
    setCart(
      (now) =>
        now && {
          ...now,
          lines: now.lines.map((item) => (item.sku === line.sku ? { ...item, quantity } : item)),
        },
    );
    void change(() => put(`/api/cart/items/${encodeURIComponent(line.sku)}`, { quantity }));
  }

  async function takeOut(line: CartLine) {
    const answer = await change(() =>
      put(`/api/cart/items/${encodeURIComponent(line.sku)}`, { quantity: 0 }),
    );
    if (!answer.ok) return;
    setNote({
      text: t('cart.removed', { product: nameOf(line) }),
      ...(line.quantity ? { undo: line } : {}),
    });
    // The button that was pressed is gone, so the keyboard continues from the message.
    noteRef.current?.focus();
  }

  async function putBack(line: CartLine) {
    const answer = await change(() => post('/api/cart/items', { sku: line.sku, quantity: line.quantity }));
    if (answer.ok) setNote(null);
  }

  if (!cart) {
    return (
      <p role={note ? 'alert' : 'status'} className={note ? 'message problem' : 'soft'}>
        {note?.text ?? t('cart.loading')}
      </p>
    );
  }
  const isEmpty = !cart.lines.length && !cart.unavailable.length;
  return (
    <div className="cart" aria-busy={busy}>
      <div className="note" ref={noteRef} tabIndex={-1} role={note?.bad ? 'alert' : 'status'}>
        {note && <span className={note.bad ? 'problem' : ''}>{note.text}</span>}
        {note?.undo && (
          <button type="button" className="text-button" onClick={() => void putBack(note.undo!)}>
            {t('cart.undo')}
          </button>
        )}
      </div>
      {isEmpty ? (
        <div className="empty">
          <p className="soft">{t('cart.empty')}</p>
          <a className="button" href="/shop">
            {t('home.all')}
          </a>
        </div>
      ) : (
        <div className="columns">
          <div>
            {cart.lines.length > 0 && (
              <ul className="lines">
                {cart.lines.map((line) => (
                  <Line key={line.sku} line={line} setQuantity={setQuantity} takeOut={takeOut} />
                ))}
              </ul>
            )}
            {cart.unavailable.length > 0 && (
              <section aria-labelledby="unavailable-title">
                <h2 id="unavailable-title">{t('cart.unavailable')}</h2>
                <p className="soft small">{t('cart.unavailableText')}</p>
                <ul className="lines">
                  {cart.unavailable.map((line) => (
                    <Line key={line.sku} line={line} setQuantity={setQuantity} takeOut={takeOut} />
                  ))}
                </ul>
              </section>
            )}
          </div>
          <Summary
            cart={cart}
            choosePincode={(pincode) =>
              change(() => put('/api/cart/pincode', { pincode })).then((answer) => {
                if (answer.ok) rememberPincode(pincode);
              })
            }
            applyCoupon={async (code) => {
              const answer = await change(
                () => put('/api/cart/coupon', { code }),
                (refused) => !refused.ok,
              );
              return answer.ok ? null : (answer.fields?.['code'] ?? answer.message);
            }}
            dropCoupon={() => change(() => remove('/api/cart/coupon'))}
          />
        </div>
      )}
    </div>
  );
}

type LineProps = {
  line: CartLine;
  setQuantity: (line: CartLine, quantity: number) => void;
  takeOut: (line: CartLine) => void;
};

function Line({ line, setQuantity, takeOut }: LineProps) {
  const product = nameOf(line);
  const chosen = optionText(line.options);
  const address = `/p/${line.slug}?v=${encodeURIComponent(line.sku)}`;
  return (
    <li>
      {line.picture ? (
        <img src={line.picture.source} alt={line.picture.alt} width="120" height="150" />
      ) : (
        <span className="no-picture" />
      )}
      <div className="about">
        {line.onSale ? (
          <a className="name" href={address}>
            {line.name}
          </a>
        ) : (
          <span className="name">{line.name}</span>
        )}
        {chosen && <p className="soft">{chosen}</p>}
        {line.quantity === 0 && <p>{t(line.onSale ? 'product.soldOut' : 'cart.gone')}</p>}
        {line.quantity > 0 && line.wasPaise !== null && (
          <p className="small">{t('cart.was', { price: formatRupees(line.wasPaise) })}</p>
        )}
        {line.quantity > 0 && line.wanted !== null && (
          <p className="small">{t('cart.fewer', { wanted: line.wanted, count: line.max })}</p>
        )}
      </div>
      {line.quantity > 0 && (
        <p className="line-price numbers">
          {formatRupees(line.pricePaise * line.quantity)}
          {line.quantity > 1 && (
            <span className="soft small">{t('cart.each', { price: formatRupees(line.pricePaise) })}</span>
          )}
        </p>
      )}
      <div className="controls">
        {line.quantity > 0 && (
          <label className="field">
            <span className="only-readers">{t('cart.quantityOf', { product })}</span>
            <span className="soft small" aria-hidden="true">
              {t('cart.quantity')}
            </span>
            <select
              className="numbers"
              value={line.quantity}
              onChange={(event) => setQuantity(line, Number(event.target.value))}
            >
              {Array.from({ length: line.max }, (_, index) => (
                <option key={index}>{index + 1}</option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="text-button"
          aria-label={t('cart.removeOne', { product })}
          onClick={() => takeOut(line)}
        >
          {t('cart.remove')}
        </button>
      </div>
    </li>
  );
}

type SummaryProps = {
  cart: Cart;
  choosePincode: (pincode: string) => Promise<unknown>;
  /** Answers with what is wrong, or null when the coupon is in the cart. */
  applyCoupon: (code: string) => Promise<string | null>;
  dropCoupon: () => Promise<unknown>;
};

function Summary({ cart, choosePincode, applyCoupon, dropCoupon }: SummaryProps) {
  const { delivery, pincode, coupon } = cart;
  const couponArea = useRef<HTMLDivElement>(null);
  const code = coupon?.code;
  const lastCode = useRef(code);
  useEffect(() => {
    // The form and the coupon replace each other, so the keyboard continues from what is there now.
    if (lastCode.current !== code && document.activeElement === document.body) {
      couponArea.current?.querySelector<HTMLElement>('button, summary')?.focus();
    }
    lastCode.current = code;
  }, [code]);
  const [typed, setTyped] = useState(pincode ?? '');
  const [problem, setProblem] = useState<string>();
  const [checking, setChecking] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  async function choose() {
    if (checking) return;
    const clean = cleanPincode(typed);
    setProblem(clean ? undefined : t('error.pincode'));
    if (!clean) {
      form.current?.querySelector('input')?.focus();
      return;
    }
    setChecking(true);
    await choosePincode(clean);
    setChecking(false);
  }

  return (
    <aside aria-labelledby="summary-title">
      <h2 id="summary-title">{t('cart.summary')}</h2>
      <form
        ref={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void choose();
        }}
      >
        <TextField
          label={t('pincode.label')}
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={7}
          value={typed}
          error={problem}
          onChange={(event) => {
            setTyped(event.target.value);
            setProblem(undefined);
          }}
        />
        <button type="submit" className="button quiet" aria-busy={checking}>
          {t('pincode.button')}
        </button>
      </form>
      {delivery.status === 'not_served' && (
        <p className="problem" role="status">
          {t('pincode.notServed', { pincode: pincode! })}
        </p>
      )}
      <table className="numbers">
        <caption className="only-readers">{t('cart.summary')}</caption>
        <tbody>
          <tr>
            <th scope="row">{cart.count === 1 ? t('cart.one') : t('cart.items', { count: cart.count })}</th>
            <td>{formatRupees(cart.itemsPaise)}</td>
          </tr>
          {coupon && !coupon.problem && (
            <tr>
              <th scope="row">{t('coupon.row', { code: coupon.code })}</th>
              <td>−{formatRupees(coupon.discountPaise)}</td>
            </tr>
          )}
          <tr>
            <th scope="row">
              {delivery.status === 'unknown'
                ? t('product.deliveryFrom')
                : t('product.delivery', { pincode: pincode! })}
            </th>
            <td>
              {delivery.status === 'not_served'
                ? t('product.notDelivered')
                : formatRupees(delivery.status === 'served' ? delivery.chargePaise : delivery.fromPaise)}
            </td>
          </tr>
          <tr className="sum">
            <th scope="row">{t(delivery.status === 'unknown' ? 'product.payFrom' : 'product.pay')}</th>
            <td>{formatRupees(cart.totalPaise)}</td>
          </tr>
        </tbody>
      </table>
      <div ref={couponArea}>
        <p role="status">{coupon?.problem && couponText(coupon.problem, coupon.code)}</p>
        {coupon ? (
          <button type="button" className="text-button" onClick={() => void dropCoupon()}>
            {t('coupon.takeOut')}
          </button>
        ) : (
          <CouponForm send={applyCoupon} />
        )}
      </div>
      {delivery.status === 'served' && cart.count > 0 && (
        <p>{t('product.arrives', { min: delivery.daysMin, max: delivery.daysMax })}</p>
      )}
      <p className="soft small">{t('cart.once')}</p>
      <p className="soft small">{t('cart.noCheckout')}</p>
    </aside>
  );
}

function CouponForm({ send }: { send: (code: string) => Promise<string | null> }) {
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string>();
  const [checking, setChecking] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  async function apply() {
    if (checking) return;
    setChecking(true);
    const wrong = code.trim() ? await send(code) : t('coupon.unknown');
    setChecking(false);
    if (!wrong) return; // The coupon now shows in place of this form.
    setProblem(wrong);
    form.current?.querySelector('input')?.focus();
  }

  return (
    <details>
      <summary>{t('coupon.have')}</summary>
      <form
        ref={form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void apply();
        }}
      >
        <TextField
          label={t('coupon.code')}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={30}
          value={code}
          error={problem}
          onChange={(event) => {
            setCode(event.target.value.toUpperCase());
            setProblem(undefined);
          }}
        />
        <button type="submit" className="button quiet" aria-busy={checking}>
          {t('coupon.apply')}
        </button>
      </form>
    </details>
  );
}
