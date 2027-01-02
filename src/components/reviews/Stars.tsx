import { t } from '../../i18n/index.ts';

const shape = 'M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5l-5.9 3.1 1.2-6.5L2.5 9.5l6.6-.9z';
export const Star = ({ isOn }: { isOn: boolean }) => (
  <svg className={isOn ? 'star on' : 'star'} viewBox="0 0 24 24" aria-hidden="true">
    <path d={shape} />
  </svg>
);

/** A rating as a row of stars, read out as words. */
export function Stars({ count }: { count: number }) {
  return (
    <span className="stars" role="img" aria-label={t('reviews.stars', { count })}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Star key={star} isOn={star <= Math.round(count)} />
      ))}
    </span>
  );
}
