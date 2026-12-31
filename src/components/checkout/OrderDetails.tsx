import { formatRupees } from '../../domain/money.ts';
import { nameWithOptions } from '../../domain/options.ts';
import { t } from '../../i18n/index.ts';
import type { OrderView } from '../../services/order-page.ts';
import { AddressText } from '../account/AddressFields.tsx';
import { Totals } from '../cart/Totals.tsx';

/** What was ordered, where it goes and what it costs. */
export function OrderDetails({ order }: { order: OrderView }) {
  return (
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
          cashFeePaise={order.cash?.feePaise ?? 0}
          total={{ label: t('order.total'), paise: order.totalPaise }}
        />
      </aside>
    </div>
  );
}
