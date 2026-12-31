import { useEffect, useRef, useState } from 'react';
import { get, post, put } from '../../client/api.ts';
import type { EditorDepartment } from '../../db/queries/products.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { DepartmentInput } from '../../domain/product-input.ts';
import { t } from '../../i18n/index.ts';
import { SelectField, showProblems, TextField } from '../ui/fields.tsx';
import './editor.css';

type DraftDetail = {
  id: number;
  key: string | null;
  label: string;
  type: 'text' | 'number' | 'choice' | 'yes_no';
  unit: string;
  choices: string;
  isFilter: boolean;
};

let made = 0;

export default function DepartmentEditor() {
  const [departments, setDepartments] = useState<EditorDepartment[] | null>(null);
  const [message, setMessage] = useState('');
  const [adding, setAdding] = useState(false);

  async function load() {
    const answer = await get<{ departments: EditorDepartment[] }>('/api/admin/departments');
    if (answer.ok) setDepartments(answer.data.departments);
    else setMessage(answer.message);
  }
  useEffect(() => void load(), []);

  if (!departments) return <p role="status">{message || t('department.loading')}</p>;
  const last = Math.max(0, ...departments.map((item) => item.position));
  return (
    <div className="entries">
      <p className="soft">{t('department.lead')}</p>
      {departments.map((department) => (
        <details key={department.id}>
          <summary>
            <span>{department.name}</span>
            <span className="soft small numbers">
              {department.products === 1 ? t('shop.one') : t('shop.count', { count: department.products })}
            </span>
          </summary>
          <DepartmentForm department={department} position={department.position} done={load} />
        </details>
      ))}
      {adding ? (
        <section aria-label={t('department.add')}>
          <DepartmentForm
            department={null}
            position={last + 1}
            done={async () => {
              await load();
              setAdding(false);
            }}
          />
        </section>
      ) : (
        <button type="button" className="button quiet" onClick={() => setAdding(true)}>
          {t('department.add')}
        </button>
      )}
    </div>
  );
}

type FormProps = { department: EditorDepartment | null; position: number; done: () => Promise<void> };

function DepartmentForm({ department, position, done }: FormProps) {
  const [name, setName] = useState(department?.name ?? '');
  const [nameHi, setNameHi] = useState(department?.nameHi ?? '');
  const [details, setDetails] = useState<DraftDetail[]>(() =>
    (department?.details ?? []).map((detail) => ({
      ...detail,
      id: ++made,
      unit: detail.unit ?? '',
      choices: detail.choices.join(', '),
    })),
  );
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const edit = (id: number, part: Partial<DraftDetail>) =>
    setDetails((list) => list.map((detail) => (detail.id === id ? { ...detail, ...part } : detail)));

  async function save() {
    if (saving) return;
    const input = {
      name,
      nameHi: nameHi || null,
      position,
      details: details.map(({ id: _, choices, unit, ...detail }) => ({
        ...detail,
        unit: unit || null,
        choices: [...new Set(choices.split(',').map((choice) => choice.trim()))].filter(Boolean),
      })),
    };
    const refuse = (fields: Record<string, string>, text: string) =>
      showProblems(form.current, () => {
        setProblems(fields);
        setMessage({ text, bad: true });
      });
    const checked = DepartmentInput.safeParse(input);
    if (!checked.success) return refuse(fieldProblems(checked.error), t('error.fields'));
    setSaving(true);
    const answer = department
      ? await put(`/api/admin/departments/${department.id}`, input)
      : await post('/api/admin/departments', input);
    setSaving(false);
    if (!answer.ok) return refuse(answer.fields ?? {}, answer.message);
    setProblems({});
    setMessage({ text: t('department.saved'), bad: false });
    await done();
    return undefined;
  }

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
      <div className="cells">
        <TextField
          label={t('editor.name')}
          value={name}
          error={problems['name']}
          onChange={(event) => setName(event.target.value)}
        />
        <TextField
          label={t('department.nameHi')}
          lang="hi"
          value={nameHi}
          error={problems['nameHi']}
          onChange={(event) => setNameHi(event.target.value)}
        />
      </div>
      <fieldset className="part">
        <legend>{t('department.details')}</legend>
        <p className="soft small">{t('department.detailsHint')}</p>
        {details.map((detail, index) => (
          <section
            className="version"
            key={detail.id}
            aria-label={detail.label || t('department.detail', { number: index + 1 })}
          >
            <div className="cells">
              <TextField
                label={t('department.label')}
                value={detail.label}
                error={problems[`details.${index}.label`]}
                onChange={(event) => edit(detail.id, { label: event.target.value })}
              />
              <SelectField
                label={t('department.type')}
                value={detail.type}
                disabled={detail.key !== null}
                hint={detail.key !== null ? t('department.typeFixed') : undefined}
                options={(['text', 'number', 'choice', 'yes_no'] as const).map((type) => [
                  type,
                  t(`department.type.${type}`),
                ])}
                onChange={(event) => edit(detail.id, { type: event.target.value as DraftDetail['type'] })}
              />
              {detail.type === 'number' && (
                <TextField
                  label={t('department.unit')}
                  value={detail.unit}
                  error={problems[`details.${index}.unit`]}
                  onChange={(event) => edit(detail.id, { unit: event.target.value })}
                />
              )}
              {detail.type === 'choice' && (
                <TextField
                  label={t('department.choices')}
                  value={detail.choices}
                  hint={t('department.choicesHint')}
                  error={problems[`details.${index}.choices`]}
                  onChange={(event) => edit(detail.id, { choices: event.target.value })}
                />
              )}
            </div>
            <div className="row-buttons">
              {detail.type !== 'text' && (
                <label className="tick">
                  <input
                    type="checkbox"
                    checked={detail.isFilter}
                    onChange={(event) => edit(detail.id, { isFilter: event.target.checked })}
                  />
                  {t('department.filter')}
                </label>
              )}
              <button
                type="button"
                className="text-button"
                onClick={() => setDetails((list) => list.filter((item) => item.id !== detail.id))}
              >
                {t('department.remove')}
              </button>
            </div>
          </section>
        ))}
        <button
          type="button"
          className="button quiet"
          onClick={() =>
            setDetails((list) => [
              ...list,
              { id: ++made, key: null, label: '', type: 'choice', unit: '', choices: '', isFilter: true },
            ])
          }
        >
          {t('department.addDetail')}
        </button>
      </fieldset>
      <div className="row-buttons">
        <button type="submit" className="button" aria-busy={saving}>
          {t(saving ? 'editor.saving' : 'department.save')}
        </button>
        <p className={message?.bad ? 'message problem' : 'message'} role={message?.bad ? 'alert' : 'status'}>
          {message?.text}
        </p>
      </div>
    </form>
  );
}
