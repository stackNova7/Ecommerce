import { useRef, useState } from 'react';
import { post, put, remove, type Answer } from '../../client/api.ts';
import { signInAgain } from '../../client/person.ts';
import { uploadPhoto } from '../../client/photos.ts';
import { exactTime } from '../../domain/dates.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { formatRupees } from '../../domain/money.ts';
import { nameWithOptions } from '../../domain/options.ts';
import { canCancel } from '../../domain/order.ts';
import {
  CameBackInput,
  mostPackingPhotos,
  photoKinds,
  ShipmentInput,
  type PhotoKind,
} from '../../domain/packing.ts';
import { shortDate } from '../../domain/price-history.ts';
import { t } from '../../i18n/index.ts';
import type { Shipment } from '../../db/queries/packing.ts';
import type { StaffOrder } from '../../services/order-desk.ts';
import { AddressText } from '../account/AddressFields.tsx';
import { Totals } from '../cart/Totals.tsx';
import { SelectField, showProblems, TextField } from '../ui/fields.tsx';
import './orders.css';

type Props = {
  first: StaffOrder;
  /** The owner and packers. */
  canPack: boolean;
  /** The owner alone. */
  canFinish: boolean;
};
type Changed = Answer<{ order: StaffOrder }>;

/** One order on the packing table: what goes in, the photos, the label, and the courier. */
export default function OrderDesk({ first, canPack, canFinish }: Props) {
  const [order, setOrder] = useState(first);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const page = `/api/admin/orders/${order.number}`;
  const { status, shipment } = order;
  const canChange = canPack && (status === 'confirmed' || status === 'packed');

  /** One thing at a time. Afterwards the page shows the order as it is then. */
  async function run(what: string, work: () => Promise<Changed>): Promise<Changed | null> {
    if (busy) return null;
    setBusy(what);
    setProblem('');
    const answer = await work();
    setBusy('');
    if (answer.ok) setOrder(answer.data.order);
    else if (answer.status === 401) signInAgain(what === 'cancel' || what === 'cameBack');
    else setProblem(answer.message);
    return answer;
  }
  /** The button that was pressed goes away, so the cursor moves to the new status. */
  async function move(what: string, work: () => Promise<Changed>) {
    const answer = await run(what, work);
    if (answer?.ok) title.current?.focus();
    return answer;
  }

  const isOpen = status === 'confirmed' || status === 'packed' || status === 'shipped';
  const pieces = order.lines.reduce((sum, line) => sum + line.quantity, 0);
  return (
    <div className="desk">
      <div className="news" role="status">
        <h2 ref={title} tabIndex={-1}>
          {t(`orders.status.${status}`)}
        </h2>
        {isOpen && order.dueAt !== null && (
          <p>
            {t(Date.now() > order.dueAt ? 'orders.late' : 'orders.due', { date: shortDate(order.dueAt) })}
          </p>
        )}
      </div>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="columns">
        <div className="steps">
          <section aria-labelledby="items-title">
            <h3 id="items-title">{pieces === 1 ? t('orders.item') : t('orders.items', { count: pieces })}</h3>
            <ul className="items">
              {order.lines.map((line) => (
                <li key={line.sku}>
                  {line.picture ? (
                    <img src={line.picture.source} alt={line.picture.alt} width="72" height="90" />
                  ) : (
                    <span className="no-picture" />
                  )}
                  <div>
                    <p>{nameWithOptions(line)}</p>
                    <p className="soft small">{line.sku}</p>
                  </div>
                  <strong className="numbers">{t('orders.pieces', { count: line.quantity })}</strong>
                </li>
              ))}
            </ul>
          </section>

          {(canChange || order.photos.length > 0) && (
            <section aria-labelledby="photos-title">
              <h3 id="photos-title">{t('orders.photos')}</h3>
              {canChange && <p className="soft">{t('orders.photosText')}</p>}
              <div className="photos">
                {photoKinds.map((kind) => (
                  <Photos
                    key={kind}
                    kind={kind}
                    order={order}
                    canChange={canChange}
                    busy={busy}
                    add={(file) =>
                      run(kind, async () => {
                        const sent = await uploadPhoto(file, '/api/admin/orders/photos');
                        return sent.ok ? post(`${page}/photos`, { kind, source: sent.data.source }) : sent;
                      })
                    }
                    take={(id) => run(id, () => remove(`${page}/photos/${id}`))}
                  />
                ))}
              </div>
            </section>
          )}

          {isOpen && (
            <section aria-labelledby="print-title">
              <h3 id="print-title">{t('orders.print')}</h3>
              <div className="row">
                <a href={`/admin/orders/${order.number}/label`}>{t('orders.label')}</a>
                <a href={`/admin/orders/${order.number}/invoice`}>{t('order.invoice')}</a>
              </div>
            </section>
          )}

          {canPack && status === 'confirmed' && (
            <button
              type="button"
              className="button"
              aria-busy={busy === 'pack'}
              onClick={() => void move('pack', () => post(`${page}/pack`))}
            >
              {t('orders.pack')}
            </button>
          )}
          {canPack && status === 'packed' && (
            <ShipmentForm
              first={null}
              couriers={order.couriers}
              busy={busy === 'send'}
              save={(input) => move('send', () => post(`${page}/send`, input))}
            />
          )}
          {shipment && (
            <section aria-labelledby="sent-title">
              <h3 id="sent-title">{t('orders.parcel')}</h3>
              <dl className="facts">
                <Fact name={t('orders.courier')}>{shipment.courier}</Fact>
                {shipment.trackingNumber && (
                  <Fact name={t('orders.trackingNumber')}>{shipment.trackingNumber}</Fact>
                )}
                <Fact name={t('orders.sentAt')}>{exactTime(shipment.sentAt)}</Fact>
                {shipment.deliveredAt && (
                  <Fact name={t('orders.deliveredAt')}>{exactTime(shipment.deliveredAt)}</Fact>
                )}
              </dl>
              {shipment.trackingUrl && (
                <a href={shipment.trackingUrl} target="_blank" rel="noopener noreferrer">
                  {t('orders.follow')}
                </a>
              )}
              {canPack && status === 'shipped' && (
                <>
                  {canFinish && (
                    <button
                      type="button"
                      className="button"
                      aria-busy={busy === 'delivered'}
                      onClick={() => void move('delivered', () => post(`${page}/delivered`))}
                    >
                      {t('orders.delivered')}
                    </button>
                  )}
                  <details>
                    <summary>{t('orders.changeParcel')}</summary>
                    <ShipmentForm
                      first={shipment}
                      couriers={order.couriers}
                      busy={busy === 'change'}
                      save={(input) => run('change', () => put(`${page}/shipment`, input))}
                    />
                  </details>
                </>
              )}
            </section>
          )}
          {canFinish && status === 'shipped' && (
            <details>
              <summary>{t('orders.cameBack')}</summary>
              <CameBackForm
                order={order}
                busy={busy === 'cameBack'}
                save={(input) => move('cameBack', () => post(`${page}/came-back`, input))}
              />
            </details>
          )}
          {canFinish && (canCancel(status) || status === 'held') && (
            <details>
              <summary>{t('orders.cancel')}</summary>
              <div className="shipment">
                <p>
                  {t(order.collectPaise || !order.totalPaise ? 'orders.cancelCash' : 'orders.cancelPaid')}
                </p>
                <button
                  type="button"
                  className="button quiet"
                  aria-busy={busy === 'cancel'}
                  onClick={() => void move('cancel', () => post(`${page}/cancel`))}
                >
                  {t('orders.cancelNow')}
                </button>
              </div>
            </details>
          )}
        </div>

        <aside>
          {order.returnIds.length > 0 && (
            <section aria-labelledby="returns-title">
              <h3 id="returns-title">{t('orders.returns')}</h3>
              {order.returnIds.map((one) => (
                <a key={one.id} href={`/admin/returns/${one.id}`}>
                  {t(`returns.status.${one.status}`)}
                </a>
              ))}
            </section>
          )}
          <section aria-labelledby="to-title">
            <h3 id="to-title">{t('order.deliverTo')}</h3>
            <address>
              <AddressText address={order.address} />
              {order.email && (
                <>
                  <br />
                  {order.email}
                </>
              )}
            </address>
          </section>
          <section aria-labelledby="money-title">
            <h3 id="money-title">{t('orders.payment')}</h3>
            <p>
              {order.collectPaise
                ? t('orders.collect', { amount: formatRupees(order.collectPaise) })
                : t('orders.nothingToCollect')}
            </p>
            <Totals
              count={pieces}
              itemsPaise={order.itemsPaise}
              coupon={
                order.couponCode ? { code: order.couponCode, discountPaise: order.discountPaise } : null
              }
              delivery={{ label: t('cart.delivery'), text: formatRupees(order.deliveryPaise) }}
              cashFeePaise={order.cashFeePaise}
              total={{ label: t('order.total'), paise: order.totalPaise }}
            />
          </section>
          <section aria-labelledby="story-title">
            <h3 id="story-title">{t('orders.story')}</h3>
            <ol className="story">
              {order.events.map((event) => (
                <li key={`${event.at}${event.reason}`}>
                  <p>{t(`orders.event.${event.reason}`)}</p>
                  <p className="soft small">
                    {exactTime(event.at)}
                    {event.by && `, ${event.by}`}
                  </p>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Fact({ name, children }: { name: string; children: string }) {
  return (
    <div>
      <dt className="soft small">{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

type PhotosProps = {
  kind: PhotoKind;
  order: StaffOrder;
  canChange: boolean;
  busy: string;
  add: (file: File) => Promise<unknown>;
  take: (id: string) => Promise<unknown>;
};
function Photos({ kind, order, canChange, busy, add, take }: PhotosProps) {
  const chooser = useRef<HTMLInputElement>(null);
  const photos = order.photos.filter((photo) => photo.kind === kind);
  return (
    <div>
      {photos.map((photo) => (
        <figure key={photo.id}>
          <img src={photo.url} alt={t(`orders.photo.${kind}`)} />
          {canChange && (
            <button
              type="button"
              className="text-button"
              aria-busy={busy === photo.id}
              onClick={() => void take(photo.id)}
            >
              {t(`orders.remove.${kind}`)}
            </button>
          )}
        </figure>
      ))}
      {canChange && order.photos.length < mostPackingPhotos && (
        <>
          {/* On a phone this opens the camera. */}
          <input
            ref={chooser}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            aria-label={t(`orders.add.${kind}`)}
            onChange={(event) => {
              const [file] = event.target.files ?? [];
              event.target.value = '';
              if (file) void add(file);
            }}
          />
          <button
            type="button"
            className="button quiet"
            aria-busy={busy === kind}
            onClick={() => !busy && chooser.current?.click()}
          >
            {busy === kind ? t('orders.uploading') : t(`orders.add.${kind}`)}
          </button>
        </>
      )}
    </div>
  );
}

type FormProps = {
  /** Empty for a parcel that is still here. */
  first: Shipment | null;
  couriers: string[];
  busy: boolean;
  save: (input: ShipmentInput) => Promise<Changed | null>;
};
function ShipmentForm({ first, couriers, busy, save }: FormProps) {
  const [draft, setDraft] = useState({
    courier: first?.courier ?? '',
    trackingNumber: first?.trackingNumber ?? '',
    trackingUrl: first?.trackingUrl ?? '',
  });
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [isSaved, setSaved] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  async function submit() {
    setSaved(false);
    const checked = ShipmentInput.safeParse(draft);
    if (!checked.success) {
      return showProblems(form.current, () => setProblems(fieldProblems(checked.error)));
    }
    setProblems({});
    const answer = await save(checked.data);
    if (answer?.ok) setSaved(true);
    else if (answer?.fields) showProblems(form.current, () => setProblems(answer.fields!));
  }
  const field = (name: keyof typeof draft) => ({
    label: t(`orders.${name}`),
    value: draft[name],
    error: problems[name],
    onChange: (event: { target: { value: string } }) => setDraft({ ...draft, [name]: event.target.value }),
  });
  return (
    <form
      ref={form}
      noValidate
      className="shipment"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {!first && <h3>{t('orders.send')}</h3>}
      <TextField {...field('courier')} list="couriers" autoComplete="off" />
      <datalist id="couriers">
        {couriers.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <TextField {...field('trackingNumber')} hint={t('orders.trackingNumberHint')} autoComplete="off" />
      <TextField
        {...field('trackingUrl')}
        type="url"
        hint={t('orders.trackingUrlHint')}
        placeholder="https://"
        autoComplete="off"
      />
      <div className="row">
        <button type="submit" className={first ? 'button quiet' : 'button'} aria-busy={busy}>
          {t(first ? 'orders.saveParcel' : 'orders.sendNow')}
        </button>
        <p role="status">{first && isSaved && t('orders.saved')}</p>
      </div>
    </form>
  );
}

type CameBackProps = {
  order: StaffOrder;
  busy: boolean;
  save: (input: CameBackInput) => Promise<Changed | null>;
};
/** Nobody took the parcel. Someone opens it and looks at every line. */
function CameBackForm({ order, busy, save }: CameBackProps) {
  const [found, setFound] = useState<Record<string, string>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const form = useRef<HTMLFormElement>(null);

  async function submit() {
    const items = order.lines.map(({ sku }) => ({ sku, condition: found[sku] ?? '' }));
    const checked = CameBackInput.safeParse({ items });
    if (!checked.success) {
      return showProblems(form.current, () => setProblems(fieldProblems(checked.error)));
    }
    setProblems({});
    await save(checked.data);
  }
  return (
    <form
      ref={form}
      noValidate
      className="shipment"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p>{t(order.collectPaise || !order.totalPaise ? 'orders.cameBackCash' : 'orders.cameBackPaid')}</p>
      {order.lines.map((line, index) => (
        <SelectField
          key={line.sku}
          label={t('returns.condition', { name: nameWithOptions(line) })}
          value={found[line.sku] ?? ''}
          error={problems[`items.${index}.condition`]}
          options={[
            ['', t('returns.chooseCondition')],
            ['good', t('returns.condition.good')],
            ['damaged', t('orders.cameBackDamaged')],
          ]}
          onChange={(event) => {
            setFound({ ...found, [line.sku]: event.target.value });
            setProblems({});
          }}
        />
      ))}
      <div className="row">
        <button type="submit" className="button quiet" aria-busy={busy}>
          {t('orders.cameBackNow')}
        </button>
      </div>
    </form>
  );
}
