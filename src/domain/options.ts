/** The ways one version of a product can differ from another. A product uses up to two of them. */
export const optionNames = ['colour', 'size', 'capacity', 'pack', 'style'] as const;
export type OptionName = (typeof optionNames)[number];
export type Options = Partial<Record<OptionName, string>>;

type Version = { sku: string; options: Options; swatch?: string | null };
export type OptionGroup = { name: OptionName; values: { value: string; swatch: string | null }[] };

/** The choices to offer. An option that is the same for every version is not a choice. */
export function optionGroups(versions: Version[]): OptionGroup[] {
  return optionNames.flatMap((name): OptionGroup[] => {
    const values = new Map<string, string | null>();
    for (const { options, swatch } of versions) {
      const value = options[name];
      if (value && !values.has(value)) values.set(value, name === 'colour' ? (swatch ?? null) : null);
    }
    if (values.size < 2) return [];
    return [{ name, values: [...values].map(([value, swatch]) => ({ value, swatch })) }];
  });
}

/**
 * The version to show after someone picks one option. When that exact pair is not made, the
 * closest one with the new pick is shown instead of nothing.
 */
export function pickVersion<T extends Version>(
  versions: T[],
  current: T,
  name: OptionName,
  value: string,
): T {
  const agrees = (version: T) =>
    optionNames.filter((key) => key !== name && version.options[key] === current.options[key]).length;
  const fitting = versions.filter((version) => version.options[name] === value);
  return fitting.sort((a, b) => agrees(b) - agrees(a))[0] ?? current;
}

/** "Steel bottle, Blue" */
export function nameWithOptions({ name, options }: { name: string; options: Options }): string {
  const chosen = optionText(options);
  return chosen ? `${name}, ${chosen}` : name;
}

/** "Blue, Large" */
export const optionText = (options: Options) =>
  optionNames
    .map((name) => options[name])
    .filter(Boolean)
    .join(', ');
