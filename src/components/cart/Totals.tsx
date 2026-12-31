import type { Cart } from '../../domain/cart.ts';
import { formatRupees } from '../../domain/money.ts';
import { t } from '../../i18n/index.ts';
import './totals.css';

type Props = {
  count: number;
  itemsPaise: number;
  coupon: { code: string; discountPaise: number } | null;
  delivery: { label: string; text: string };
  /** The charge for paying in cash, when that was chosen. */
  cashFeePaise?: number;
  total: { label: string; paise: number };
};

export function Totals({ count, itemsPaise, coupon, delivery, cashFeePaise = 0, total }: Props) {
  return (
    <table className="totals numbers">
      <caption className="only-readers">{t('cart.summary')}</caption>
      <tbody>
        <tr>
          <th scope="row">{count === 1 ? t('cart.one') : t('cart.items', { count })}</th>
          <td>{formatRupees(itemsPaise)}</td>
        </tr>
        {coupon && (
          <tr>
            <th scope="row">{t('coupon.row', { code: coupon.code })}</th>
            <td>−{formatRupees(coupon.discountPaise)}</td>
          </tr>
        )}
        <tr>
          <th scope="row">{delivery.label}</th>
          <td>{delivery.text}</td>
        </tr>
        {cashFeePaise > 0 && (
          <tr>
            <th scope="row">{t('cash.row')}</th>
            <td>{formatRupees(cashFeePaise)}</td>
          </tr>
        )}
        <tr className="sum">
          <th scope="row">{total.label}</th>
          <td>{formatRupees(total.paise)}</td>
        </tr>
      </tbody>
    </table>
  );
}

export function CartTotals({ cart, cashFeePaise = 0 }: { cart: Cart; cashFeePaise?: number }) {
  const { delivery, pincode, coupon } = cart;
  const isOpen = delivery.status === 'unknown';
  return (
    <Totals
      count={cart.count}
      itemsPaise={cart.itemsPaise}
      coupon={coupon && !coupon.problem ? coupon : null}
      delivery={{
        label: isOpen ? t('product.deliveryFrom') : t('product.delivery', { pincode: pincode! }),
        text:
          delivery.status === 'not_served'
            ? t('product.notDelivered')
            : formatRupees(delivery.status === 'served' ? delivery.chargePaise : delivery.fromPaise),
      }}
      cashFeePaise={cashFeePaise}
      total={{
        label: t(isOpen ? 'product.payFrom' : 'product.pay'),
        paise: cart.totalPaise + cashFeePaise,
      }}
    />
  );
}
