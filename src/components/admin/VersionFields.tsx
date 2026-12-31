import { optionNames, optionText, type OptionName } from '../../domain/options.ts';
import { t } from '../../i18n/index.ts';
import { TextField } from '../ui/fields.tsx';
import { emptyVersion, suggestSku, type Draft, type DraftVersion } from './product-draft.ts';

type Props = {
  draft: Draft;
  problems: Record<string, string>;
  change: (part: Partial<Draft>) => void;
};

export default function VersionFields({ draft, problems, change }: Props) {
  const { versions, differ } = draft;
  const edit = (key: string, part: Partial<DraftVersion>) =>
    change({
      versions: versions.map((version) => (version.key === key ? { ...version, ...part } : version)),
    });
  const toggle = (name: OptionName) =>
    change({ differ: optionNames.filter((other) => (other === name) !== differ.includes(other)) });

  return (
    <fieldset className="part">
      <legend>{t('editor.versions')}</legend>
      <fieldset className="differ">
        <legend>{t('editor.differ')}</legend>
        {optionNames.map((name) => (
          <label className="tick" key={name}>
            <input
              type="checkbox"
              checked={differ.includes(name)}
              disabled={!differ.includes(name) && differ.length === 2}
              onChange={() => toggle(name)}
            />
            {t(`option.${name}`)}
          </label>
        ))}
      </fieldset>

      {versions.map((version, index) => {
        const at = `versions.${index}`;
        const general = problems[`${at}.options`];
        const title = optionText(version.options) || t('editor.version', { number: index + 1 });
        return (
          <section className="version" key={version.key} aria-label={title}>
            {versions.length > 1 && (
              <div className="version-top">
                <h3>{title}</h3>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => change({ versions: versions.filter((item) => item.key !== version.key) })}
                >
                  {t('editor.removeVersion')}
                </button>
              </div>
            )}
            {general && (
              <p className="problem small" role="alert">
                {general}
              </p>
            )}
            <div className="cells">
              {differ.map((name) => (
                <TextField
                  key={name}
                  label={t(`option.${name}`)}
                  value={version.options[name] ?? ''}
                  error={problems[`${at}.options.${name}`]}
                  onChange={(event) =>
                    edit(version.key, { options: { ...version.options, [name]: event.target.value } })
                  }
                />
              ))}
              {differ.includes('colour') && (
                <TextField
                  type="color"
                  label={t('editor.swatch')}
                  value={version.swatch || '#808080'}
                  hint={version.swatch ? undefined : t('editor.swatchHint')}
                  onChange={(event) => edit(version.key, { swatch: event.target.value })}
                />
              )}
              <TextField
                label={t('editor.price')}
                inputMode="decimal"
                value={version.price}
                error={problems[`${at}.pricePaise`]}
                onChange={(event) => edit(version.key, { price: event.target.value })}
              />
              <TextField
                label={t('editor.mrp')}
                inputMode="decimal"
                value={version.mrp}
                error={problems[`${at}.mrpPaise`]}
                onChange={(event) => edit(version.key, { mrp: event.target.value })}
              />
              <TextField
                label={t('editor.onHand')}
                inputMode="numeric"
                value={version.onHand}
                error={problems[`${at}.onHand`]}
                onChange={(event) => edit(version.key, { onHand: event.target.value })}
              />
              <TextField
                label={t('editor.sku')}
                value={version.sku}
                autoCapitalize="characters"
                spellCheck={false}
                hint={version.sku ? undefined : t('editor.skuHint', { sku: suggestSku(draft, version) })}
                error={problems[`${at}.sku`]}
                onChange={(event) => edit(version.key, { sku: event.target.value })}
              />
              <TextField
                label={t('editor.weight')}
                inputMode="numeric"
                value={version.weight}
                error={problems[`${at}.weightGrams`]}
                onChange={(event) => edit(version.key, { weight: event.target.value })}
              />
            </div>
          </section>
        );
      })}
      <button
        type="button"
        className="button quiet"
        onClick={() => change({ versions: [...versions, emptyVersion(versions.at(-1))] })}
      >
        {t('editor.addVersion')}
      </button>
    </fieldset>
  );
}
