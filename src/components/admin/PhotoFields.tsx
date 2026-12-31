import { useRef, useState } from 'react';
import { uploadPhoto } from '../../client/photos.ts';
import { optionText } from '../../domain/options.ts';
import { pictureUrl } from '../../domain/pictures.ts';
import { t } from '../../i18n/index.ts';
import { SelectField, TextField } from '../ui/fields.tsx';
import { newKey, type Draft, type DraftPicture } from './product-draft.ts';

type Props = {
  draft: Draft;
  cloud: string;
  problems: Record<string, string>;
  /** Given a function, because several photos can finish while the owner is typing. */
  change: (next: (pictures: DraftPicture[]) => DraftPicture[]) => void;
};

export default function PhotoFields({ draft, cloud, problems, change }: Props) {
  const chooser = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; all: number } | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const { pictures, versions } = draft;

  async function add(files: File[]) {
    setFailed([]);
    setProgress({ done: 0, all: files.length });
    const problems: string[] = [];
    // One at a time: phones run out of memory when they open many photos together.
    for (const [index, file] of files.entries()) {
      const answer = await uploadPhoto(file);
      if (answer.ok) {
        const picture = { key: newKey(), source: answer.data.source, alt: '', version: '' };
        change((list) => [...list, picture]);
      } else problems.push(`${file.name}: ${answer.message}`);
      setProgress({ done: index + 1, all: files.length });
    }
    setFailed(problems);
    setProgress(null);
  }

  const edit = (key: string, part: Partial<DraftPicture>) =>
    change((list) => list.map((picture) => (picture.key === key ? { ...picture, ...part } : picture)));
  const move = (index: number, by: number) =>
    change((list) => {
      const next = [...list];
      next.splice(index + by, 0, ...next.splice(index, 1));
      return next;
    });

  return (
    <fieldset className="part" aria-describedby="photo-notes">
      <legend>{t('editor.photos')}</legend>
      <div id="photo-notes">
        <p className="soft small">{t('editor.photosHint')}</p>
        {problems['pictures'] && <p className="problem">{problems['pictures']}</p>}
      </div>
      <ul className="photos">
        {pictures.map((picture, index) => (
          <li key={picture.key}>
            <img src={pictureUrl(picture.source, 400, cloud)} alt={picture.alt} width="120" height="150" />
            <div className="photo-words">
              <TextField
                label={t('editor.photoAlt', { number: index + 1 })}
                value={picture.alt}
                placeholder={draft.name}
                error={problems[`pictures.${index}.alt`]}
                onChange={(event) => edit(picture.key, { alt: event.target.value })}
              />
              {versions.length > 1 && (
                <SelectField
                  label={t('editor.photoShows')}
                  value={picture.version}
                  options={[
                    ['', t('editor.photoAll')],
                    ...versions.map((version, place): [string, string] => [
                      version.key,
                      optionText(version.options) || t('editor.version', { number: place + 1 }),
                    ]),
                  ]}
                  onChange={(event) => edit(picture.key, { version: event.target.value })}
                />
              )}
              <div className="row-buttons">
                {index > 0 && (
                  <button type="button" className="text-button" onClick={() => move(index, -1)}>
                    {t('editor.earlier')}
                  </button>
                )}
                {index < pictures.length - 1 && (
                  <button type="button" className="text-button" onClick={() => move(index, 1)}>
                    {t('editor.later')}
                  </button>
                )}
                <button
                  type="button"
                  className="text-button"
                  onClick={() => change((list) => list.filter((item) => item.key !== picture.key))}
                >
                  {t('editor.removePhoto')}
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      <input
        ref={chooser}
        type="file"
        accept="image/*"
        multiple
        hidden
        aria-label={t('editor.addPhotos')}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          if (files.length) void add(files);
        }}
      />
      <button
        type="button"
        className="button quiet"
        aria-busy={progress !== null}
        onClick={() => progress === null && chooser.current?.click()}
      >
        {t('editor.addPhotos')}
      </button>
      <p className="message small" role="status">
        {progress && t('editor.uploading', { done: progress.done, all: progress.all })}
      </p>
      {failed.length > 0 && (
        <ul className="problem small" role="alert">
          {failed.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
