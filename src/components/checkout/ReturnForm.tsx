import { useRef, useState } from 'react';
import { post } from '../../client/api.ts';
import { uploadPhoto } from '../../client/photos.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { nameWithOptions } from '../../domain/options.ts';
import {
  isFault,
  mostReturnPhotos,
  ReturnInput,
  returnReasons,
  type Returnable,
  type ReturnReason,
} from '../../domain/returns.ts';
import { t } from '../../i18n/index.ts';
import type { OrderLine } from '../../db/queries/orders.ts';
import { SelectField, showProblems, TextArea } from '../ui/fields.tsx';
import './checkout.css';
import './return.css';

type Props = { number: string; lines: OrderLine[]; items: Returnable[] };

export default function ReturnForm({ number, lines, items }: Props) {
  const [chosen, setChosen] = useState<Record<string, number>>(
    // With a single thing there is nothing to choose.
    items.length === 1 && items[0]!.left === 1 ? { [items[0]!.sku]: 1 } : {},
  );
  const [reason, setReason] = useState<ReturnReason | ''>('');
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<{ source: string; url: string }[]>([]);
  const [busy, setBusy] = useState<'ask' | 'photo' | null>(null);
  const [message, setMessage] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const form = useRef<HTMLFormElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const page = `/api/orders/${number}/returns`;

  async function ask() {
    if (busy) return;
    const input = ReturnInput.safeParse({
      items: Object.entries(chosen).map(([sku, quantity]) => ({ sku, quantity })),
      reason,
      note,
      photos: photos.map((photo) => photo.source),
    });
    setMessage('');
    if (!input.success) {
      return showProblems(form.current, () => setProblems(fieldProblems(input.error)));
    }
    setProblems({});
    setBusy('ask');
    const answer = await post(page, input.data);
    if (answer.ok) return location.assign(`/orders/${number}`);
    setBusy(null);
    setMessage(answer.message);
  }

  async function add(file: File) {
    setBusy('photo');
    setMessage('');
    const answer = await uploadPhoto(file, `${page}/photos`);
    setBusy(null);
    if (answer.ok) setPhotos([...photos, { ...answer.data, url: URL.createObjectURL(file) }]);
    else setMessage(answer.message);
  }

  return (
    <form
      ref={form}
      noValidate
      className="return-form"
      onSubmit={(event) => {
        event.preventDefault();
        void ask();
      }}
    >
      <fieldset aria-describedby={problems['items'] ? 'items-problem' : undefined}>
        <legend>{t('return.what')}</legend>
        {items.map(({ sku, left, onlyFaults }) => {
          const line = lines.find((one) => one.sku === sku)!;
          const count = chosen[sku];
          return (
            <div className="item" key={sku}>
              <label className="tick">
                <input
                  type="checkbox"
                  checked={count !== undefined}
                  aria-invalid={Boolean(problems['items'])}
                  onChange={(event) => {
                    const { [sku]: _, ...others } = chosen;
                    setChosen(event.target.checked ? { ...others, [sku]: left } : others);
                  }}
                />
                <span>
                  {nameWithOptions(line)}
                  {onlyFaults && <span className="soft small">{t('return.onlyFaults')}</span>}
                </span>
              </label>
              {count !== undefined && left > 1 && (
                <SelectField
                  label={t('return.quantity')}
                  value={count}
                  options={Array.from({ length: left }, (_, index) => [String(index + 1), String(index + 1)])}
                  onChange={(event) => setChosen({ ...chosen, [sku]: Number(event.target.value) })}
                />
              )}
            </div>
          );
        })}
        {problems['items'] && (
          <p className="problem small" id="items-problem">
            {problems['items']}
          </p>
        )}
      </fieldset>
      <SelectField
        label={t('return.why')}
        value={reason}
        error={problems['reason']}
        options={[
          ['', t('return.chooseWhy')],
          ...returnReasons.map((one): [string, string] => [one, t(`return.reason.${one}`)]),
        ]}
        onChange={(event) => setReason(event.target.value as ReturnReason | '')}
      />
      <TextArea
        label={t('return.note')}
        value={note}
        maxLength={500}
        error={problems['note']}
        hint={reason && !isFault(reason) ? undefined : t('return.noteHint')}
        onChange={(event) => setNote(event.target.value)}
      />
      {reason && isFault(reason) && (
        <section aria-labelledby="photos-title">
          <h2 id="photos-title">{t('return.photos')}</h2>
          <p className="soft">{t('return.photosText')}</p>
          {photos.length > 0 && (
            <ul>
              {photos.map((photo, index) => (
                <li key={photo.source}>
                  <img src={photo.url} alt={t('return.photo', { number: index + 1 })} />
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setPhotos(photos.filter((one) => one !== photo))}
                  >
                    {t('return.removePhoto', { number: index + 1 })}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {photos.length < mostReturnPhotos && (
            <>
              <input
                ref={chooser}
                type="file"
                accept="image/*"
                hidden
                aria-label={t('return.addPhoto')}
                onChange={(event) => {
                  const [file] = event.target.files ?? [];
                  event.target.value = '';
                  if (file) void add(file);
                }}
              />
              <button
                type="button"
                className="button quiet"
                aria-busy={busy === 'photo'}
                onClick={() => !busy && chooser.current?.click()}
              >
                {t(busy === 'photo' ? 'return.uploading' : 'return.addPhoto')}
              </button>
            </>
          )}
        </section>
      )}
      <p className="soft">{t('return.money')}</p>
      {message && (
        <p className="problem" role="alert">
          {message}
        </p>
      )}
      <div className="row">
        <button type="submit" className="button" aria-busy={busy === 'ask'}>
          {t(busy === 'ask' ? 'return.asking' : 'return.ask')}
        </button>
        <a href={`/orders/${number}`}>{t('return.backToOrder')}</a>
      </div>
    </form>
  );
}
