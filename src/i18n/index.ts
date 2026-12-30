import en from './en.json' with { type: 'json' };

export type TextKey = keyof typeof en;

/** Looks up wording by name. Hindi joins here in stage 6. */
export function t(key: TextKey, values: Record<string, string | number> = {}): string {
  return en[key].replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
}
