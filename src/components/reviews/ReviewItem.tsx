import type { ReactNode } from 'react';
import { optionText } from '../../domain/options.ts';
import { shortDate } from '../../domain/price-history.ts';
import { t } from '../../i18n/index.ts';
import type { Review } from '../../db/queries/reviews.ts';
import { Stars } from './Stars.tsx';

/** One review as everyone sees it. `children` is what staff can do with it. */
export function ReviewItem({ review, children }: { review: Review; children?: ReactNode }) {
  const version = optionText(review.options);
  return (
    <li className={children ? 'staff-review' : undefined}>
      <Stars count={review.rating} />
      {review.text && <p className="words">{review.text}</p>}
      <p className="soft small">
        {t('reviews.by', { name: review.name, date: shortDate(review.at) })}
        {version && `. ${t('reviews.bought', { version })}`}
      </p>
      {review.reply && (
        <div className="reply">
          <p className="soft small">{t('reviews.reply')}</p>
          <p className="words">{review.reply}</p>
        </div>
      )}
      {children}
    </li>
  );
}
