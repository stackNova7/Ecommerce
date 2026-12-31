import { useId, type ComponentProps, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

type Shared = { label: string; error?: string | undefined; hint?: string | undefined };

function Frame({ id, label, error, hint, children }: Shared & { id: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && !error && (
        <p className="hint small" id={`${id}-note`}>
          {hint}
        </p>
      )}
      {error && (
        <p className="problem small" id={`${id}-note`}>
          {error}
        </p>
      )}
    </div>
  );
}

const about = (id: string, { error, hint }: Shared) => ({
  id,
  'aria-invalid': Boolean(error),
  'aria-describedby': error || hint ? `${id}-note` : undefined,
});

export function TextField({ label, error, hint, ...input }: Shared & ComponentProps<'input'>) {
  const id = useId();
  return (
    <Frame {...{ id, label, error, hint }}>
      <input type="text" {...input} {...about(id, { label, error, hint })} />
    </Frame>
  );
}

export function TextArea({ label, error, hint, ...area }: Shared & ComponentProps<'textarea'>) {
  const id = useId();
  return (
    <Frame {...{ id, label, error, hint }}>
      <textarea rows={4} {...area} {...about(id, { label, error, hint })} />
    </Frame>
  );
}

export function SelectField({
  label,
  error,
  hint,
  options,
  ...select
}: Shared & ComponentProps<'select'> & { options: [value: string, text: string][] }) {
  const id = useId();
  return (
    <Frame {...{ id, label, error, hint }}>
      <select {...select} {...about(id, { label, error, hint })}>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </Frame>
  );
}

/**
 * Shows what a refused save complained about and takes the person to the first field that needs
 * another look. The screen has to be drawn first, because only then is that field marked.
 */
export function showProblems(form: HTMLElement | null, update: () => void) {
  flushSync(update);
  form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
}
