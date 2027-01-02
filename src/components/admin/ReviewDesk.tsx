import { useRef, useState } from 'react';
import { post } from '../../client/api.ts';
import { signInAgain } from '../../client/person.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { HideInput, hideReasons } from '../../domain/review.ts';
import { t } from '../../i18n/index.ts';
import type { StaffReview } from '../../db/queries/reviews.ts';
import { ReviewItem } from '../reviews/ReviewItem.tsx';
import '../reviews/reviews.css';
import { SelectField, showProblems, TextArea } from '../ui/fields.tsx';

/** Reviews for staff, with room to answer and, for the owner, to hide what breaks the rules. */
export default function ReviewDesk({ first, isOwner }: { first: StaffReview[]; isOwner: boolean }) {
  return (
    <ul className="reviews">
      {first.map((review) => (
        <Item key={review.id} first={review} isOwner={isOwner} />
      ))}
    </ul>
  );
}

function Item({ first, isOwner }: { first: StaffReview; isOwner: boolean }) {
  const [review, setReview] = useState(first);
  const [reply, setReply] = useState(first.reply ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const opened = useRef<(HTMLDetailsElement | null)[]>([]);

  async function run(what: 'reply' | 'hide' | 'show', input: object = {}) {
    if (busy) return;
    setProblems({});
    setMessage('');
    setBusy(what);
    const answer = await post<{ review: StaffReview }>(`/api/admin/reviews/${review.id}/${what}`, input);
    setBusy('');
    if (answer.ok) {
      setReview(answer.data.review);
      for (const part of opened.current) if (part) part.open = false;
    } else if (answer.status === 401) signInAgain();
    else if (answer.fields) showProblems(box.current, () => setProblems(answer.fields!));
    else setMessage(answer.message);
  }
  function hide() {
    const input = HideInput.safeParse({ reason });
    if (!input.success) return showProblems(box.current, () => setProblems(fieldProblems(input.error)));
    void run('hide', input.data);
  }

  return (
    <ReviewItem review={review}>
      <div ref={box}>
        <p role="status">
          {review.hiddenReason &&
            t('staffReviews.hidden', { reason: t(`review.hidden.${review.hiddenReason}`) })}
          {review.isChanged && `. ${t('staffReviews.changed')}`}
        </p>
        <p className="row">
          <a href={`/p/${review.slug}`}>{review.product}</a>
          <a href={`/admin/orders/${review.orderNumber}`}>
            {t('staffReviews.order', { number: review.orderNumber })}
          </a>
        </p>
        {message && (
          <p className="problem" role="alert">
            {message}
          </p>
        )}
        <details ref={(element) => void (opened.current[0] = element)}>
          <summary>{t(review.reply ? 'staffReviews.replyChange' : 'staffReviews.replyOpen')}</summary>
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void run('reply', { reply });
            }}
          >
            <TextArea
              label={t('staffReviews.reply')}
              maxLength={1000}
              value={reply}
              error={problems['reply']}
              onChange={(event) => setReply(event.target.value)}
            />
            <div className="row">
              <button type="submit" className="button quiet" aria-busy={busy === 'reply'}>
                {t('staffReviews.save')}
              </button>
            </div>
          </form>
        </details>
        {isOwner && review.hiddenAt && (
          <button
            type="button"
            className="text-button"
            aria-busy={busy === 'show'}
            onClick={() => void run('show')}
          >
            {t('staffReviews.show')}
          </button>
        )}
        {isOwner && !review.hiddenAt && (
          <details ref={(element) => void (opened.current[1] = element)}>
            <summary>{t('staffReviews.hide')}</summary>
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                hide();
              }}
            >
              <p className="soft">{t('staffReviews.hideRule')}</p>
              <SelectField
                label={t('staffReviews.reason')}
                value={reason}
                error={problems['reason']}
                options={[
                  ['', t('staffReviews.chooseReason')],
                  ...hideReasons.map((one): [string, string] => [one, t(`staffReviews.reason.${one}`)]),
                ]}
                onChange={(event) => setReason(event.target.value)}
              />
              <div className="row">
                <button type="submit" className="button quiet" aria-busy={busy === 'hide'}>
                  {t('staffReviews.hideNow')}
                </button>
              </div>
            </form>
          </details>
        )}
      </div>
    </ReviewItem>
  );
}
