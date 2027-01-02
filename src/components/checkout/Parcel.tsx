import { exactTime } from '../../domain/dates.ts';
import { t } from '../../i18n/index.ts';
import type { OrderView } from '../../services/order-page.ts';

const steps = ['confirmed', 'packed', 'shipped', 'delivered'] as const;

/** Where the order is, how to follow the parcel, and how it was packed. */
export function Parcel({ order }: { order: OrderView }) {
  const { shipment, photos, reached } = order;
  if (!steps.some((step) => step === order.status)) return null;
  const rows = [
    { name: t('order.step.placed'), at: order.placedAt },
    ...steps.map((step) => ({ name: t(`order.step.${step}`), at: reached[step] })),
  ];
  const last = rows.findLastIndex((row) => row.at !== undefined);
  return (
    <section className="parcel" aria-labelledby="parcel-title">
      <h2 id="parcel-title">{t('order.progress')}</h2>
      <ol>
        {rows.map(({ name, at }, index) => (
          <li
            key={name}
            className={at === undefined ? 'soft' : undefined}
            aria-current={index === last ? 'step' : undefined}
          >
            <span>{name}</span>
            <span className="soft small">{at === undefined ? t('order.notYet') : exactTime(at)}</span>
          </li>
        ))}
      </ol>
      {shipment && (
        <div className="courier">
          <p>{shipment.courier}</p>
          {shipment.trackingNumber && (
            <p className="numbers">{t('order.tracking', { tracking: shipment.trackingNumber })}</p>
          )}
          {shipment.trackingUrl && (
            <a href={shipment.trackingUrl} target="_blank" rel="noopener noreferrer">
              {t('order.follow')}
            </a>
          )}
        </div>
      )}
      {photos.length > 0 && (
        <>
          <h2>{t('order.photos')}</h2>
          <ul className="packed">
            {photos.map((photo) => (
              <li key={photo.id}>
                <a href={photo.url} target="_blank" rel="noopener">
                  <img src={photo.url} alt={t(`order.photo.${photo.kind}`)} loading="lazy" />
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
