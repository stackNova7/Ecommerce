import { z } from 'zod';
import { t } from '../i18n/index.ts';
import { optionNames, optionText, type Options } from './options.ts';

// The same rules run in the browser, for quick answers, and on the server, which decides.

const most = (length: number) => z.string().trim().max(length, t('input.tooLong', { length }));
const needed = (length: number) => most(length).min(1, t('input.needed'));
const optional = (length: number) =>
  most(length)
    .nullable()
    .default(null)
    .transform((value) => value || null);

const Paise = z
  .number({ error: t('input.price') })
  .int(t('input.price'))
  .min(100, t('input.price'))
  .max(100_000_000, t('input.price'));
const Count = z
  .number({ error: t('input.count') })
  .int(t('input.count'))
  .min(0, t('input.count'))
  .max(1_000_000, t('input.count'));

export const Sku = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{0,39}$/, t('input.sku'));

const OptionValues = z.partialRecord(z.enum(optionNames), needed(40));

export const VersionInput = z
  .object({
    sku: Sku,
    /** The SKU before this edit, so a corrected SKU keeps its stock and price history. */
    was: Sku.nullable().default(null),
    /** The owner left the SKU empty, so the server may add a number to keep it unique. */
    suggested: z.boolean().default(false),
    options: OptionValues,
    swatch: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .nullable()
      .default(null),
    pricePaise: Paise,
    mrpPaise: Paise.nullable().default(null),
    weightGrams: Count.nullable().default(null),
    /** What the shelf holds now, and what the editor showed. Only the difference is applied. */
    onHand: Count,
    onHandBefore: Count.default(0),
  })
  .refine((version) => version.mrpPaise === null || version.mrpPaise >= version.pricePaise, {
    path: ['mrpPaise'],
    message: t('input.mrp'),
  });
export type VersionInput = z.infer<typeof VersionInput>;

/** A picture kept by Cloudinary, on this laptop, or in the project's samples. Nothing else. */
const pictureSource = /^(zuno\/[\w-]{1,100}|\/api\/photos\/[0-9a-f-]{36}|\/samples\/[\w-]+\.webp)$/;

export const PictureInput = z.object({
  source: z.string().regex(pictureSource),
  alt: needed(200),
  /** The version it shows, when it shows only one. */
  sku: Sku.nullable().default(null),
});

export const Hsn = z.string().regex(/^(\d{4}|\d{6}|\d{8})$/, t('input.hsn'));

export const ProductInput = z
  .object({
    name: needed(120),
    nameHi: optional(120),
    departmentId: z.uuid(t('input.department')),
    description: most(4000),
    descriptionHi: optional(4000),
    countryOfOrigin: needed(60),
    hsnCode: Hsn.nullable().default(null),
    isReturnable: z.boolean(),
    status: z.enum(['draft', 'live', 'archived']),
    attributes: z.record(z.string(), z.union([needed(120), z.number(), z.boolean()])).default({}),
    versions: z.array(VersionInput).min(1).max(100),
    pictures: z.array(PictureInput).max(12, t('input.pictures')),
  })
  .superRefine((product, context) => {
    const problem = (path: (string | number)[], message: string) =>
      context.addIssue({ code: 'custom', path, message });
    for (const [index, message] of versionProblems(product.versions)) {
      problem(['versions', index, ...message.path], message.text);
    }
    if (product.status === 'live') {
      if (!product.pictures.length) problem(['pictures'], t('input.livePicture'));
      if (!product.description) problem(['description'], t('input.liveDescription'));
    }
  });
export type ProductInput = z.infer<typeof ProductInput>;

type VersionProblem = { path: string[]; text: string };

/** Rules that need all versions of a product side by side. */
export function versionProblems(versions: { sku: string; options: Options }[]): [number, VersionProblem][] {
  const list: [number, VersionProblem][] = [];
  const skus = new Set<string>();
  const texts = new Set<string>();
  const used = optionNames.filter((name) => versions.some((version) => version.options[name]));
  versions.forEach((version, index) => {
    if (skus.has(version.sku)) list.push([index, { path: ['sku'], text: t('input.skuTwice') }]);
    skus.add(version.sku);
    if (versions.length === 1) return;
    const missing = used.find((name) => !version.options[name]);
    if (!used.length || used.length > 2) {
      list.push([index, { path: ['options'], text: t(used.length ? 'input.twoOptions' : 'input.anOption') }]);
    } else if (missing) {
      list.push([index, { path: ['options', missing], text: t('input.needed') }]);
    } else {
      const text = optionText(version.options).toLowerCase();
      if (texts.has(text)) list.push([index, { path: ['options'], text: t('input.optionTwice') }]);
      texts.add(text);
    }
  });
  return list;
}

/** { "versions.0.sku": "Use letters…" }: the first problem of each field. */
export function fieldProblems(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) fields[issue.path.join('.')] ??= issue.message;
  return fields;
}

export const DetailInput = z
  .object({
    /** Set for a detail that already exists. */
    key: z
      .string()
      .regex(/^[a-z0-9_]{1,40}$/)
      .nullable()
      .default(null),
    label: needed(40),
    type: z.enum(['text', 'number', 'choice', 'yes_no']),
    unit: optional(12),
    choices: z.array(needed(40)).max(40).default([]),
    isFilter: z.boolean(),
  })
  .refine((detail) => detail.type !== 'choice' || new Set(detail.choices).size >= 2, {
    path: ['choices'],
    message: t('input.choices'),
  });

export const DepartmentInput = z.object({
  name: needed(40),
  nameHi: optional(40),
  position: z.number().int().min(0).max(1000).default(0),
  details: z.array(DetailInput).max(20),
});
export type DepartmentInput = z.infer<typeof DepartmentInput>;

type Detail = { key: string; type: 'text' | 'number' | 'choice' | 'yes_no'; choices: string[] };

/** Keeps the details this department asks for and names the ones that are not right. */
export function checkDetails(attributes: ProductInput['attributes'], details: Detail[]) {
  const kept: ProductInput['attributes'] = {};
  const problems: Record<string, string> = {};
  for (const { key, type, choices } of details) {
    const value = attributes[key];
    if (value === undefined || value === '') continue;
    const wanted = type === 'number' ? 'number' : type === 'yes_no' ? 'boolean' : 'string';
    if (typeof value !== wanted)
      problems[`attributes.${key}`] = t(wanted === 'number' ? 'input.number' : 'input.needed');
    else if (type === 'choice' && !choices.includes(String(value))) {
      problems[`attributes.${key}`] = t('input.choose');
    } else kept[key] = value;
  }
  return { kept, problems };
}

/** "Steel bottle, 1 litre" → "steel-bottle-1-litre", for web addresses. */
export function toSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
  return slug || 'product';
}
