import { useEffect, useRef, useState } from 'react';
import { get, post, put, remove } from '../../client/api.ts';
import type { EditorZone } from '../../db/queries/delivery.ts';
import type { CashRule } from '../../domain/cash.ts';
import { cleanPincode, findDelivery } from '../../domain/delivery.ts';
import { readPrefixes, ZoneInput, type DeliveryRule } from '../../domain/delivery-input.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { formatRupees, readRupees } from '../../domain/money.ts';
import { isInside, stateNames, statesOf, type State } from '../../domain/states.ts';
import { t } from '../../i18n/index.ts';
import { SelectField, showProblems, TextArea, TextField } from '../ui/fields.tsx';
import { CashForm } from './CashForm.tsx';
import './editor.css';

type Delivery = { zones: EditorZone[]; rule: DeliveryRule; cash: CashRule };

export default function DeliveryEditor() {
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [message, setMessage] = useState('');
  const [adding, setAdding] = useState(false);

  async function load() {
    const answer = await get<Delivery>('/api/admin/delivery');
    if (answer.ok) setDelivery(answer.data);
    else setMessage(answer.message);
  }
  useEffect(() => void load(), []);

  if (!delivery) return <p role="status">{message || t('delivery.loading')}</p>;
  const { zones, rule, cash } = delivery;
  return (
    <div className="entries">
      <p className="soft">{t('delivery.lead')}</p>
      {zones.map((zone) => (
        <details key={zone.id}>
          <summary>
            <span>{zone.name}</span>
            <span className="soft small numbers">
              {zone.isActive
                ? t('delivery.about', {
                    charge: zone.chargePaise ? formatRupees(zone.chargePaise) : t('delivery.free'),
                    min: zone.daysMin,
                    max: zone.daysMax,
                  })
                : t('delivery.off')}
            </span>
          </summary>
          <ZoneForm zone={zone} rule={rule} done={load} />
        </details>
      ))}
      {adding ? (
        <section aria-label={t('delivery.add')}>
          <ZoneForm
            zone={null}
            rule={rule}
            done={async () => {
              await load();
              setAdding(false);
            }}
          />
        </section>
      ) : (
        <button type="button" className="button quiet" onClick={() => setAdding(true)}>
          {t('delivery.add')}
        </button>
      )}
      <PincodeCheck delivery={delivery} />
      <CashForm rule={cash} done={load} />
      <RuleForm rule={rule} done={load} />
    </div>
  );
}

type FormProps = { zone: EditorZone | null; rule: DeliveryRule; done: () => Promise<void> };
type Message = { text: string; bad: boolean };

function ZoneForm({ zone, rule, done }: FormProps) {
  const [draft, setDraft] = useState({
    name: zone?.name ?? '',
    prefixes: zone?.prefixes.join(', ') ?? '',
    charge: zone ? String(zone.chargePaise / 100) : '',
    daysMin: String(zone?.daysMin ?? ''),
    daysMax: String(zone?.daysMax ?? ''),
    cashAllowed: zone?.cashAllowed ?? true,
    isActive: zone?.isActive ?? true,
  });
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const edit = (part: Partial<typeof draft>) => setDraft((now) => ({ ...now, ...part }));

  const outside =
    zone && rule.homeStateOnly ? zone.prefixes.filter((prefix) => !isInside(prefix, rule.homeState)) : [];

  async function save() {
    if (saving) return;
    const number = (text: string) => (text.trim() ? Number(text) : NaN);
    const input = {
      name: draft.name,
      prefixes: readPrefixes(draft.prefixes),
      chargePaise: readRupees(draft.charge) ?? NaN,
      daysMin: number(draft.daysMin),
      daysMax: number(draft.daysMax),
      cashAllowed: draft.cashAllowed,
      isActive: draft.isActive,
    };
    const refuse = (fields: Record<string, string>, text: string) =>
      showProblems(form.current, () => {
        setProblems(fields);
        setMessage({ text, bad: true });
      });
    const checked = ZoneInput.safeParse(input);
    if (!checked.success) return refuse(fieldProblems(checked.error), t('error.fields'));
    setSaving(true);
    const answer = zone
      ? await put(`/api/admin/delivery/zones/${zone.id}`, input)
      : await post('/api/admin/delivery/zones', input);
    setSaving(false);
    if (!answer.ok) return refuse(answer.fields ?? {}, answer.message);
    setProblems({});
    setMessage({ text: t('delivery.saved'), bad: false });
    await done();
    return undefined;
  }

  async function takeOut() {
    const answer = await remove(`/api/admin/delivery/zones/${zone!.id}`);
    if (answer.ok) await done();
    else setMessage({ text: answer.message, bad: true });
  }

  const prefixProblem =
    problems['prefixes'] ??
    Object.entries(problems).find(([name]) => name.startsWith('prefixes.'))?.[1] ??
    undefined;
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
      <div className="part">
        {outside.length > 0 && (
          <p className="problem">
            {t('delivery.outside', { prefixes: outside.join(', '), state: rule.homeState })}
          </p>
        )}
        <TextField
          label={t('delivery.name')}
          value={draft.name}
          error={problems['name']}
          onChange={(event) => edit({ name: event.target.value })}
        />
        <TextArea
          label={t('delivery.prefixes')}
          hint={t('delivery.prefixesHint')}
          rows={2}
          inputMode="numeric"
          value={draft.prefixes}
          error={prefixProblem}
          onChange={(event) => edit({ prefixes: event.target.value })}
        />
        <div className="cells">
          <TextField
            label={t('delivery.charge')}
            inputMode="decimal"
            value={draft.charge}
            error={problems['chargePaise']}
            onChange={(event) => edit({ charge: event.target.value })}
          />
          <TextField
            label={t('delivery.daysMin')}
            inputMode="numeric"
            value={draft.daysMin}
            error={problems['daysMin']}
            onChange={(event) => edit({ daysMin: event.target.value })}
          />
          <TextField
            label={t('delivery.daysMax')}
            inputMode="numeric"
            value={draft.daysMax}
            error={problems['daysMax']}
            onChange={(event) => edit({ daysMax: event.target.value })}
          />
        </div>
        <div>
          <label className="tick">
            <input
              type="checkbox"
              checked={draft.isActive}
              onChange={(event) => edit({ isActive: event.target.checked })}
            />
            {t('delivery.active')}
          </label>
          <label className="tick">
            <input
              type="checkbox"
              checked={draft.cashAllowed}
              onChange={(event) => edit({ cashAllowed: event.target.checked })}
            />
            {t('delivery.cash')}
          </label>
        </div>
        <div className="row-buttons">
          <button type="submit" className="button" aria-busy={saving}>
            {t(saving ? 'editor.saving' : 'delivery.save')}
          </button>
          {zone && !removing && (
            <button type="button" className="text-button" onClick={() => setRemoving(true)}>
              {t('delivery.remove')}
            </button>
          )}
          <p
            className={message?.bad ? 'message problem' : 'message'}
            role={message?.bad ? 'alert' : 'status'}
          >
            {message?.text}
          </p>
        </div>
        {removing && (
          <div role="group" aria-label={t('delivery.remove')}>
            <p>{t('delivery.removeText', { zone: zone!.name })}</p>
            <div className="row-buttons">
              <button type="button" className="text-button" autoFocus onClick={() => void takeOut()}>
                {t('delivery.removeYes', { zone: zone!.name })}
              </button>
              <button type="button" className="text-button" onClick={() => setRemoving(false)}>
                {t('delivery.keep')}
              </button>
            </div>
          </div>
        )}
      </div>
    </form>
  );
}

/** Answers "what does someone in 560001 pay?" with the same rule the shop uses. */
function PincodeCheck({ delivery: { zones, rule, cash } }: { delivery: Delivery }) {
  const [typed, setTyped] = useState('');
  const pincode = cleanPincode(typed);
  let text = t('delivery.checkHint');
  if (pincode) {
    const inside = zones.map((zone) => ({
      ...zone,
      prefixes: zone.prefixes.filter((prefix) => !rule.homeStateOnly || isInside(prefix, rule.homeState)),
    }));
    const answer = findDelivery(pincode, inside);
    const zone = answer.status === 'served' ? inside.find((item) => item === answer.zone)! : null;
    const place = statesOf(pincode).join(', ') || t('delivery.unknownState');
    text = zone
      ? `${t('delivery.checkServed', {
          pincode,
          place,
          zone: zone.name,
          charge: zone.chargePaise ? formatRupees(zone.chargePaise) : t('delivery.free'),
        })} ${t(cash.isOn && zone.cashAllowed ? 'delivery.checkCash' : 'delivery.checkNoCash')}`
      : t('delivery.checkNot', { pincode, place });
  }
  return (
    <section className="editor">
      <div className="part">
        <h2>{t('delivery.check')}</h2>
        <div className="cells">
          <TextField
            label={t('address.pincode')}
            inputMode="numeric"
            maxLength={7}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
        <p role="status">{text}</p>
      </div>
    </section>
  );
}

function RuleForm({ rule, done }: { rule: DeliveryRule; done: () => Promise<void> }) {
  const [draft, setDraft] = useState(rule);
  const [message, setMessage] = useState<Message | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (saving) return;
    setSaving(true);
    const answer = await put('/api/admin/delivery', draft);
    setSaving(false);
    setMessage(answer.ok ? { text: t('delivery.saved'), bad: false } : { text: answer.message, bad: true });
    if (answer.ok) await done();
  }

  return (
    <form
      className="editor"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="part">
        <h2>{t('delivery.limit')}</h2>
        <p className="soft">{t('delivery.limitText')}</p>
        <div className="cells">
          <SelectField
            label={t('delivery.homeState')}
            value={draft.homeState}
            options={stateNames.map((state) => [state, state])}
            onChange={(event) => setDraft({ ...draft, homeState: event.target.value as State })}
          />
        </div>
        <label className="tick">
          <input
            type="checkbox"
            checked={draft.homeStateOnly}
            onChange={(event) => setDraft({ ...draft, homeStateOnly: event.target.checked })}
          />
          {t('delivery.homeOnly', { state: draft.homeState })}
        </label>
        <div className="row-buttons">
          <button type="submit" className="button quiet" aria-busy={saving}>
            {t(saving ? 'editor.saving' : 'delivery.saveLimit')}
          </button>
          <p
            className={message?.bad ? 'message problem' : 'message'}
            role={message?.bad ? 'alert' : 'status'}
          >
            {message?.text}
          </p>
        </div>
      </div>
    </form>
  );
}
