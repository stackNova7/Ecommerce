import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { put, remove, type Answer } from '../../client/api.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { ReviewInput } from '../../domain/review.ts';
import { t } from '../../i18n/index.ts';
import type { Reviewable } from '../../db/queries/reviews.ts';
import { showProblems, TextArea, TextField } from '../ui/fields.tsx';
import { Star } from './Stars.tsx';
import './reviews.css';

type Props = { number: string; first: Reviewable[]; name: string };

/** One form for each product of the order. */
export default function ReviewForms({ number, first, name }: Props) {
  return (
    <div className="review-forms">
      {first.map((item) => (
        <ReviewForm key={item.slug} first={item} number={number} name={name} />
      ))}
    </div>
  );
}

function ReviewForm({ first, number, name }: { first: Reviewable; number: string; name: string }) {
  const [item, setItem] = useState(first);
  const empty = { rating: 0, text: '', name };
  const [draft, setDraft] = useState(
    first.review ? { ...first.review, text: first.review.text ?? '' } : empty,
  );
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const form = useRef<HTMLFormElement>(null);
  const noteRef = useRef<HTMLParagraphElement>(null);
  const page = `/api/orders/${number}/reviews/${item.slug}`;

  async function change(what: 'save' | 'remove', send: () => Promise<Answer<{ items: Reviewable[] }>>) {
    setMessage('');
    setNote('');
    setProblems({});
    setBusy(what);
    const answer = await send();
    setBusy(null);
    if (!answer.ok) {
      if (answer.fields) showProblems(form.current, () => setProblems(answer.fields!));
      else setMessage(answer.message);
      return;
    }
    const next = answer.data.items.find((one) => one.slug === item.slug) ?? item;
    flushSync(() => {
      setItem(next);
      if (what === 'remove') setDraft(empty);
      // A hidden review stays hidden until somebody has looked at it again.
      if (what === 'remove') setNote(t('review.removed'));
      else if (!next.review?.isHidden) setNote(t('review.saved'));
    });
    noteRef.current?.focus();
  }
  function save() {
    if (busy) return;
    const input = ReviewInput.safeParse(draft);
    if (!input.success) {
      return showProblems(form.current, () => setProblems(fieldProblems(input.error)));
    }
    void change('save', () => put(page, input.data));
  }

  const { picture, review } = item;
  const ratingProblem = `${item.slug}-rating`;
  return (
    <form
      ref={form}
      noValidate
      aria-label={item.name}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="about">
        {picture && <img src={picture.source} alt={picture.alt} width="72" height="90" />}
        <h2>{item.name}</h2>
      </div>
      <p ref={noteRef} role="status" tabIndex={-1}>
        {note || (review?.isHidden ? t('review.isHidden') : '')}
      </p>
      <fieldset>
        <legend>{t('review.rating')}</legend>
        <div className="rate">
          {[1, 2, 3, 4, 5].map((star) => (
            <label key={star}>
              <input
                type="radio"
                name={ratingProblem}
                checked={draft.rating === star}
                aria-label={star === 1 ? t('review.starOne') : t('review.star', { count: star })}
                aria-invalid={Boolean(problems['rating'])}
                aria-describedby={problems['rating'] ? ratingProblem : undefined}
                onChange={() => setDraft({ ...draft, rating: star })}
              />
              <Star isOn={star <= draft.rating} />
            </label>
          ))}
        </div>
        {problems['rating'] && (
          <p className="problem small" id={ratingProblem}>
            {problems['rating']}
          </p>
        )}
      </fieldset>
      <TextArea
        label={t('review.text')}
        hint={t('review.textHint')}
        maxLength={1500}
        value={draft.text}
        error={problems['text']}
        onChange={(event) => setDraft({ ...draft, text: event.target.value })}
      />
      <TextField
        label={t('review.name')}
        maxLength={40}
        autoComplete="nickname"
        value={draft.name}
        error={problems['name']}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
      />
      {message && (
        <p className="problem" role="alert">
          {message}
        </p>
      )}
      <div className="row">
        <button type="submit" className="button" aria-busy={busy === 'save'}>
          {t(busy === 'save' ? 'review.saving' : review ? 'review.change' : 'review.save')}
        </button>
        {review && (
          <button
            type="button"
            className="text-button"
            aria-busy={busy === 'remove'}
            onClick={() => void (busy || change('remove', () => remove(page)))}
          >
            {t('review.remove')}
          </button>
        )}
      </div>
    </form>
  );
}
