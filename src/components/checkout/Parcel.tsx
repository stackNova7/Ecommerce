import { t } from '../../i18n/index.ts';
import type { OrderView } from '../../services/order-page.ts';
import { Progress } from './Progress.tsx';

const onTheWay = ['confirmed', 'packed', 'shipped'] as const;

/** Where the order is, how to follow the parcel, and how it was packed. */
export function Parcel({ order }: { order: OrderView }) {
  const { shipment, photos, reached } = order;
  const steps = [...onTheWay, order.status === 'came_back' ? 'came_back' : 'delivered'] as const;
  if (!steps.some((step) => step === order.status)) return null;
  const rows = [
    { name: t('order.step.placed'), at: order.placedAt },
    ...steps.map((step) => ({ name: t(`order.step.${step}`), at: reached[step] })),
  ];
  return (
    <section className="parcel" aria-labelledby="parcel-title">
      <h2 id="parcel-title">{t('order.progress')}</h2>
      <Progress rows={rows} />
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
