import { useEffect, useRef, useState } from 'react';
import { get, post, put } from '../../client/api.ts';
import type { StoredCoupon } from '../../db/queries/coupons.ts';
import { couponOffer, couponProblem, type CouponKind } from '../../domain/coupon.ts';
import { CouponCode, CouponInput, dayOf } from '../../domain/coupon-input.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { readRupees } from '../../domain/money.ts';
import { shortDate } from '../../domain/price-history.ts';
import { t } from '../../i18n/index.ts';
import { SelectField, showProblems, TextField } from '../ui/fields.tsx';
import './editor.css';

/** What a shopper with a large enough cart would find: "works now", "ended 5 Jan"… */
function stateText(coupon: StoredCoupon): string {
  const problem = couponProblem(coupon, Infinity, Date.now());
  switch (problem?.kind) {
    case 'unknown':
    case 'used_up':
      return t(`coupons.state.${problem.kind}`);
    case 'not_started':
    case 'ended':
      return t(`coupons.state.${problem.kind}`, { date: shortDate(problem.at) });
    default:
      return t('coupons.state.on');
  }
}

export default function CouponEditor() {
  const [coupons, setCoupons] = useState<StoredCoupon[] | null>(null);
  const [message, setMessage] = useState('');
  const [adding, setAdding] = useState(false);

  async function load() {
    const answer = await get<{ coupons: StoredCoupon[] }>('/api/admin/coupons');
    if (answer.ok) setCoupons(answer.data.coupons);
    else setMessage(answer.message);
  }
  useEffect(() => void load(), []);

  if (!coupons) return <p role="status">{message || t('coupons.loading')}</p>;
  return (
    <div className="entries">
      <p className="soft">{t('coupons.lead')}</p>
      {!coupons.length && !adding && <p>{t('coupons.none')}</p>}
      {coupons.map((coupon) => (
        <details key={coupon.id}>
          <summary>
            <span>{coupon.code}</span>
            <span className="soft small numbers">
              {[
                couponOffer(coupon),
                stateText(coupon),
                coupon.uses === 1 ? t('coupons.usedOnce') : t('coupons.used', { count: coupon.uses }),
              ].join(', ')}
            </span>
          </summary>
          <CouponForm coupon={coupon} done={load} />
        </details>
      ))}
      {adding ? (
        <section aria-label={t('coupons.add')}>
          <CouponForm
            coupon={null}
            done={async () => {
              await load();
              setAdding(false);
            }}
          />
        </section>
      ) : (
        <button type="button" className="button quiet" onClick={() => setAdding(true)}>
          {t('coupons.add')}
        </button>
      )}
    </div>
  );
}

const inRupees = (paise: number | null) => (paise ? String(paise / 100) : '');

function CouponForm({ coupon, done }: { coupon: StoredCoupon | null; done: () => Promise<void> }) {
  const [draft, setDraft] = useState({
    code: '',
    kind: coupon?.kind ?? ('percent' as CouponKind),
    value: coupon ? (coupon.kind === 'percent' ? String(coupon.value) : inRupees(coupon.value)) : '',
    minimum: inRupees(coupon?.minimumPaise ?? null),
    cap: inRupees(coupon?.capPaise ?? null),
    firstDay: dayOf(coupon?.startsAt ?? Date.now()),
    lastDay: coupon?.endsAt ? dayOf(coupon.endsAt - 1) : '',
    maxUses: String(coupon?.maxUses ?? ''),
    // One use for each person is what most coupons mean, so a new one starts with it.
    maxPerPerson: String(coupon ? (coupon.maxPerPerson ?? '') : 1),
    isActive: coupon?.isActive ?? true,
  });
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const edit = (part: Partial<typeof draft>) => setDraft((now) => ({ ...now, ...part }));

  async function save() {
    if (saving) return;
    // Empty means "no limit". Anything else has to be a number, and NaN is refused beside its field.
    const paise = (text: string) => readRupees(text) ?? NaN;
    const number = (text: string) => (text.trim() ? Number(text) : null);
    const input = {
      kind: draft.kind,
      value: draft.kind === 'percent' ? (number(draft.value) ?? NaN) : paise(draft.value),
      minimumPaise: draft.minimum.trim() ? paise(draft.minimum) : 0,
      capPaise: draft.kind === 'percent' && draft.cap.trim() ? paise(draft.cap) : null,
      firstDay: draft.firstDay,
      lastDay: draft.lastDay || null,
      maxUses: number(draft.maxUses),
      maxPerPerson: number(draft.maxPerPerson),
      isActive: draft.isActive,
    };
    const refuse = (fields: Record<string, string>, text: string) =>
      showProblems(form.current, () => {
        setProblems(fields);
        setMessage({ text, bad: true });
      });
    const checked = CouponInput.safeParse(input);
    const wrong = checked.success ? {} : fieldProblems(checked.error);
    if (!coupon && !CouponCode.safeParse(draft.code).success) wrong['code'] = t('input.code');
    if (Object.keys(wrong).length) return refuse(wrong, t('error.fields'));
    setSaving(true);
    const answer = coupon
      ? await put(`/api/admin/coupons/${coupon.id}`, input)
      : await post('/api/admin/coupons', { ...input, code: draft.code });
    setSaving(false);
    if (!answer.ok) return refuse(answer.fields ?? {}, answer.message);
    setProblems({});
    setMessage({ text: t('coupons.saved'), bad: false });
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
      <div className="part">
        <div className="cells">
          {!coupon && (
            <TextField
              label={t('coupon.code')}
              value={draft.code}
              error={problems['code']}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => edit({ code: event.target.value.toUpperCase() })}
            />
          )}
          <SelectField
            label={t('coupons.kind')}
            value={draft.kind}
            options={(['percent', 'amount'] as const).map((kind) => [kind, t(`coupons.kind.${kind}`)])}
            onChange={(event) => edit({ kind: event.target.value as CouponKind })}
          />
          <TextField
            label={t(`coupons.${draft.kind}`)}
            inputMode="decimal"
            value={draft.value}
            error={problems['value']}
            onChange={(event) => edit({ value: event.target.value })}
          />
          {draft.kind === 'percent' && (
            <TextField
              label={t('coupons.cap')}
              hint={t('coupons.capHint')}
              inputMode="decimal"
              value={draft.cap}
              error={problems['capPaise']}
              onChange={(event) => edit({ cap: event.target.value })}
            />
          )}
          <TextField
            label={t('coupons.minimum')}
            hint={t('coupons.minimumHint')}
            inputMode="decimal"
            value={draft.minimum}
            error={problems['minimumPaise']}
            onChange={(event) => edit({ minimum: event.target.value })}
          />
          <TextField
            label={t('coupons.firstDay')}
            type="date"
            value={draft.firstDay}
            error={problems['firstDay']}
            onChange={(event) => edit({ firstDay: event.target.value })}
          />
          <TextField
            label={t('coupons.lastDay')}
            hint={t('coupons.lastDayHint')}
            type="date"
            value={draft.lastDay}
            error={problems['lastDay']}
            onChange={(event) => edit({ lastDay: event.target.value })}
          />
          <TextField
            label={t('coupons.maxUses')}
            hint={t('coupons.usesHint')}
            inputMode="numeric"
            value={draft.maxUses}
            error={problems['maxUses']}
            onChange={(event) => edit({ maxUses: event.target.value })}
          />
          <TextField
            label={t('coupons.maxPerPerson')}
            hint={t('coupons.usesHint')}
            inputMode="numeric"
            value={draft.maxPerPerson}
            error={problems['maxPerPerson']}
            onChange={(event) => edit({ maxPerPerson: event.target.value })}
          />
        </div>
        <label className="tick">
          <input
            type="checkbox"
            checked={draft.isActive}
            onChange={(event) => edit({ isActive: event.target.checked })}
          />
          {t('coupons.active')}
        </label>
        <div className="row-buttons">
          <button type="submit" className="button" aria-busy={saving}>
            {t(saving ? 'editor.saving' : 'coupons.save')}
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
