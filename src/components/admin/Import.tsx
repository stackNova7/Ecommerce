import { useEffect, useRef, useState } from 'react';
import { get, post } from '../../client/api.ts';
import { readSheetFile } from '../../client/sheet.ts';
import type { ImportAnswer } from '../../db/queries/import.ts';
import type { EditorDepartment } from '../../db/queries/products.ts';
import { writeCsv } from '../../domain/csv.ts';
import {
  repeatedSkus,
  rowsToHold,
  sampleSheet,
  toBatches,
  type RowProblem,
  type SheetRow,
} from '../../domain/import.ts';
import { t } from '../../i18n/index.ts';
import './editor.css';
import './import.css';

type Result = { added: number; changed: number; problems: RowProblem[]; kept: SheetRow[] };
type Step =
  | { kind: 'choose' }
  | { kind: 'reading' }
  | { kind: 'working'; saving: boolean; done: number; all: number }
  | { kind: 'checked'; file: string; rows: number; unknown: string[]; result: Result }
  | { kind: 'saved'; result: Result }
  | { kind: 'failed'; message: string };

export default function Import() {
  const [step, setStep] = useState<Step>({ kind: 'choose' });
  const chooser = useRef<HTMLInputElement>(null);
  const news = useRef<HTMLHeadingElement>(null);
  const busy = step.kind === 'reading' || step.kind === 'working';

  // A result replaces the progress text, so the reader is taken to it.
  useEffect(() => {
    if (step.kind === 'checked' || step.kind === 'saved') news.current?.focus();
  }, [step.kind]);
  useEffect(() => {
    if (step.kind !== 'working' || !step.saving) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [step]);

  /** Sends the rows in parts, one after another. Answers with nothing when a part fails. */
  async function send(rows: SheetRow[], save: boolean): Promise<Result | null> {
    const problems: RowProblem[] = [];
    const leftOut = new Set<number>();
    let [added, changed, done] = [0, 0, 0];
    for (const part of toBatches(rows)) {
      setStep({ kind: 'working', saving: save, done, all: rows.length });
      const answer = await post<ImportAnswer>('/api/admin/import', { rows: part, save });
      if (!answer.ok) {
        const stopped = save && done > 0 ? ` ${t('import.stopped', { done })}` : '';
        setStep({ kind: 'failed', message: answer.message + stopped });
        return null;
      }
      added += answer.data.added;
      changed += answer.data.changed;
      problems.push(...answer.data.problems);
      for (const row of answer.data.leftOut) leftOut.add(row);
      done += part.length;
    }
    return { added, changed, problems, kept: rows.filter(({ row }) => !leftOut.has(row)) };
  }

  async function check(file: File) {
    setStep({ kind: 'reading' });
    const { rows, unknown, fault } = await readSheetFile(file);
    if (fault) return setStep({ kind: 'failed', message: fault });
    const repeats = repeatedSkus(rows);
    const held = new Set(rowsToHold(rows, repeats));
    const result = await send(
      rows.filter(({ row }) => !held.has(row)),
      false,
    );
    if (!result) return undefined;
    const problems = [...repeats, ...result.problems].sort((a, b) => a.row - b.row);
    setStep({
      kind: 'checked',
      file: file.name,
      rows: rows.length,
      unknown,
      result: { ...result, problems },
    });
    return undefined;
  }

  async function save(result: Result) {
    const saved = await send(result.kept, true);
    if (saved) setStep({ kind: 'saved', result: saved });
  }

  async function downloadSample() {
    const answer = await get<{ departments: EditorDepartment[] }>('/api/admin/departments');
    if (!answer.ok) return setStep({ kind: 'failed', message: answer.message });
    // The mark at the start tells Excel that the file is UTF-8, which Hindi needs.
    const file = new Blob([`\ufeff${writeCsv(sampleSheet(answer.data.departments))}`], { type: 'text/csv' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = t('import.templateName');
    link.click();
    URL.revokeObjectURL(link.href);
    return undefined;
  }

  return (
    <div className="editor import">
      <div className="lead">
        <p>{t('import.lead')}</p>
        <p className="soft">{t('import.keep')}</p>
      </div>
      <div className="choose">
        <input
          ref={chooser}
          type="file"
          accept=".xlsx,.csv,.txt,.tsv"
          hidden
          aria-label={t('import.choose')}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void check(file);
          }}
        />
        <button
          type="button"
          className={step.kind === 'checked' && step.result.kept.length ? 'button quiet' : 'button'}
          aria-busy={busy}
          onClick={() => !busy && chooser.current?.click()}
        >
          {t('import.choose')}
        </button>
        <button type="button" className="text-button" onClick={() => void downloadSample()}>
          {t('import.template')}
        </button>
        <p className="soft small">{t('import.kinds')}</p>
      </div>

      <p role="status" className="progress">
        {step.kind === 'reading' && t('import.reading')}
        {step.kind === 'working' &&
          t(step.saving ? 'import.saving' : 'import.checking', { done: step.done, all: step.all })}
      </p>
      {step.kind === 'failed' && (
        <p role="alert" className="problem">
          {step.message}
        </p>
      )}

      {step.kind === 'checked' && (
        <section className="result">
          <h2 ref={news} tabIndex={-1}>
            {t('import.checked', { file: step.file, rows: step.rows })}
          </h2>
          <dl className="counts">
            <Count name={t('import.newProducts')} value={step.result.added} />
            <Count name={t('import.changedProducts')} value={step.result.changed} />
            <Count
              name={t('import.badRows')}
              value={new Set(step.result.problems.map((problem) => problem.row)).size}
            />
          </dl>
          {step.unknown.length > 0 && <p>{t('import.unknown', { columns: step.unknown.join(', ') })}</p>}
          {step.result.problems.length > 0 && <p className="soft">{t('import.leftOut')}</p>}
          {step.result.added + step.result.changed > 0 ? (
            <button type="button" className="button" onClick={() => void save(step.result)}>
              {step.result.added + step.result.changed === 1
                ? t('import.saveOne')
                : t('import.save', { count: step.result.added + step.result.changed })}
            </button>
          ) : (
            <p>{t('import.nothing')}</p>
          )}
          <Problems list={step.result.problems} />
        </section>
      )}

      {step.kind === 'saved' && (
        <section className="result">
          <h2 ref={news} tabIndex={-1}>
            {t('import.done', { added: step.result.added, changed: step.result.changed })}
          </h2>
          <a className="button quiet" href="/admin">
            {t('import.seeProducts')}
          </a>
          <Problems list={step.result.problems} />
        </section>
      )}
    </div>
  );
}

const Count = ({ name, value }: { name: string; value: number }) => (
  <div>
    <dt className="soft">{name}</dt>
    <dd className="numbers">{value}</dd>
  </div>
);

function Problems({ list }: { list: RowProblem[] }) {
  if (!list.length) return null;
  return (
    <table>
      <caption>{t('import.problems')}</caption>
      <thead>
        <tr>
          <th scope="col">{t('import.row')}</th>
          <th scope="col">{t('import.column')}</th>
          <th scope="col">{t('import.problem')}</th>
        </tr>
      </thead>
      <tbody>
        {list.map(({ row, column, message }) => (
          <tr key={`${row} ${column} ${message}`}>
            <td className="numbers">{row}</td>
            <td>{column}</td>
            <td>{message}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
