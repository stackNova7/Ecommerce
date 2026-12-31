import { useEffect, useRef, useState } from 'react';
import { get, post, put } from '../../client/api.ts';
import type { EditorDepartment, EditorProduct } from '../../db/queries/products.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { ProductInput } from '../../domain/product-input.ts';
import { t } from '../../i18n/index.ts';
import { SelectField, showProblems, TextArea, TextField } from '../ui/fields.tsx';
import PhotoFields from './PhotoFields.tsx';
import { emptyDraft, toDraft, toInput, type Draft } from './product-draft.ts';
import VersionFields from './VersionFields.tsx';
import './editor.css';

type Props = { id: string | null; cloud: string };
type Loaded = { departments: EditorDepartment[]; product: EditorProduct | null };

export default function ProductEditor({ id, cloud }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [state, setState] = useState<'clean' | 'changed' | 'saving'>('clean');
  const form = useRef<HTMLFormElement>(null);

  async function load() {
    const [departments, product] = await Promise.all([
      get<{ departments: EditorDepartment[] }>('/api/admin/departments'),
      id ? get<{ product: EditorProduct }>(`/api/admin/products/${id}`) : null,
    ]);
    if (!departments.ok || (product && !product.ok)) {
      const failed = departments.ok ? product : departments;
      setMessage({ text: failed && !failed.ok ? failed.message : t('error.text'), bad: true });
      return;
    }
    setLoaded({ departments: departments.data.departments, product: product?.data.product ?? null });
    if (product) setDraft(toDraft(product.data.product));
  }
  useEffect(() => {
    void load();
    if (new URLSearchParams(location.search).has('added')) {
      history.replaceState(null, '', location.pathname);
      setMessage({ text: t('editor.saved'), bad: false });
    }
  }, []);

  useEffect(() => {
    if (state !== 'changed') return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [state]);

  function change(part: Partial<Draft> | ((now: Draft) => Partial<Draft>)) {
    setDraft((now) => ({ ...now, ...(typeof part === 'function' ? part(now) : part) }));
    setState('changed');
    setMessage(null);
  }

  if (!loaded) {
    return message ? <p role="alert">{message.text}</p> : <p role="status">{t('editor.loading')}</p>;
  }
  const { departments, product } = loaded;
  const department = departments.find((item) => item.id === draft.departmentId);

  async function save() {
    if (state === 'saving') return;
    const input = toInput(draft, department);
    const checked = ProductInput.safeParse(input);
    const refuse = (fields: Record<string, string>, text: string) =>
      showProblems(form.current, () => {
        setProblems(fields);
        setMessage({ text, bad: true });
        setState('changed');
      });
    if (!checked.success) return refuse(fieldProblems(checked.error), t('error.fields'));

    setState('saving');
    setMessage(null);
    const answer = product
      ? await put<{ id: string }>(`/api/admin/products/${product.id}`, {
          changedAt: product.changedAt,
          product: input,
        })
      : await post<{ id: string }>('/api/admin/products', input);
    if (!answer.ok) return refuse(answer.fields ?? {}, answer.message);

    setProblems({});
    setState('clean');
    if (product) {
      await load();
      setMessage({ text: t('editor.saved'), bad: false });
    } else location.assign(`/admin/products/${answer.data.id}?added`);
    return undefined;
  }

  const text = (
    name: 'name' | 'nameHi' | 'description' | 'descriptionHi' | 'countryOfOrigin' | 'hsnCode',
  ) => ({
    value: draft[name],
    error: problems[name],
    onChange: (event: { target: { value: string } }) => change({ [name]: event.target.value }),
  });

  return (
    <form
      ref={form}
      className="editor"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <PhotoFields
        draft={draft}
        cloud={cloud}
        problems={problems}
        change={(next) => change((now) => ({ pictures: next(now.pictures) }))}
      />

      <fieldset className="part">
        <legend>{t('editor.about')}</legend>
        <TextField label={t('editor.name')} {...text('name')} />
        <SelectField
          label={t('editor.department')}
          value={draft.departmentId}
          error={problems['departmentId']}
          options={[
            ['', t('editor.choose')],
            ...departments.map((item): [string, string] => [item.id, item.name]),
          ]}
          onChange={(event) => change({ departmentId: event.target.value })}
        />
        <TextArea label={t('editor.description')} {...text('description')} />
      </fieldset>

      <VersionFields draft={draft} problems={problems} change={change} />

      {department && department.details.length > 0 && (
        <fieldset className="part">
          <legend>{t('editor.details')}</legend>
          <div className="cells">
            {department.details.map((detail) => {
              const shared = {
                label: detail.unit ? `${detail.label}, ${detail.unit}` : detail.label,
                value: draft.attributes[detail.key] ?? '',
                error: problems[`attributes.${detail.key}`],
                onChange: (event: { target: { value: string } }) =>
                  change({ attributes: { ...draft.attributes, [detail.key]: event.target.value } }),
              };
              if (detail.type === 'choice' || detail.type === 'yes_no') {
                const options =
                  detail.type === 'choice'
                    ? detail.choices.map((choice): [string, string] => [choice, choice])
                    : ([
                        ['true', t('editor.yes')],
                        ['false', t('editor.no')],
                      ] as [string, string][]);
                return (
                  <SelectField
                    key={detail.key}
                    {...shared}
                    options={[['', t('editor.notSaid')], ...options]}
                  />
                );
              }
              return (
                <TextField
                  key={detail.key}
                  {...shared}
                  inputMode={detail.type === 'number' ? 'decimal' : 'text'}
                />
              );
            })}
          </div>
        </fieldset>
      )}

      <fieldset className="part">
        <legend>{t('editor.selling')}</legend>
        <div className="cells">
          <TextField label={t('editor.country')} {...text('countryOfOrigin')} />
          <TextField label={t('editor.hsn')} inputMode="numeric" {...text('hsnCode')} />
        </div>
        <label className="tick">
          <input
            type="checkbox"
            checked={draft.isReturnable}
            onChange={(event) => change({ isReturnable: event.target.checked })}
          />
          {t('editor.returnable')}
        </label>
      </fieldset>

      <details className="part">
        <summary>{t('editor.hindi')}</summary>
        <TextField label={t('editor.nameHi')} lang="hi" {...text('nameHi')} />
        <TextArea label={t('editor.descriptionHi')} lang="hi" {...text('descriptionHi')} />
      </details>

      <div className="save-bar">
        <SelectField
          label={t('admin.state')}
          value={draft.status}
          options={[
            ['draft', t('admin.status.draft')],
            ['live', t('admin.status.live')],
            ['archived', t('admin.status.archived')],
          ]}
          onChange={(event) => change({ status: event.target.value as Draft['status'] })}
        />
        <button type="submit" className="button" aria-busy={state === 'saving'}>
          {t(state === 'saving' ? 'editor.saving' : 'editor.save')}
        </button>
        <p className={message?.bad ? 'problem' : ''} role={message?.bad ? 'alert' : 'status'}>
          {message?.text}{' '}
          {message && !message.bad && product?.status === 'live' && (
            <a href={`/p/${product.slug}`}>{t('editor.view')}</a>
          )}
        </p>
      </div>
    </form>
  );
}
