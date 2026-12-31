import { useEffect, useRef, useState } from 'react';
import { get, post, put, remove, type Answer } from '../../client/api.ts';
import { AddressInput, mostAddresses, type Address } from '../../domain/address.ts';
import { findDelivery, type Zone } from '../../domain/delivery.ts';
import { fieldProblems } from '../../domain/fields.ts';
import { t } from '../../i18n/index.ts';
import { showProblems } from '../ui/fields.tsx';
import { AddressFields, AddressText, draftOf } from './AddressFields.tsx';
import './addresses.css';

type List = { addresses: Address[] };
type Note = { text: string; bad?: boolean; undo?: Address };

export default function Addresses({ first }: { first: Address[] }) {
  const [addresses, setAddresses] = useState(first);
  /** The address in the form: an id, "new", or nothing. */
  const [editing, setEditing] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [zones, setZones] = useState<Zone[] | null>(null);
  const [busy, setBusy] = useState(false);
  const noteRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void get<{ zones: Zone[] }>('/api/delivery/zones').then((answer) => {
      if (answer.ok) setZones(answer.data.zones);
    });
  }, []);

  const say = (next: Note) => {
    setNote(next);
    // The button that was pressed may be gone, so the keyboard continues from the message.
    noteRef.current?.focus();
  };
  const names = ({ name, city }: Address) => ({ name, city });

  async function drop(address: Address) {
    if (busy) return;
    setBusy(true);
    const answer = await remove<List>(`/api/addresses/${address.id}`);
    setBusy(false);
    if (!answer.ok) return say({ text: answer.message, bad: true });
    setAddresses(answer.data.addresses);
    return say({ text: t('address.deleted', names(address)), undo: address });
  }

  async function putBack({ id: _, ...address }: Address) {
    if (busy) return;
    setBusy(true);
    const answer = await post<List>('/api/addresses', address);
    setBusy(false);
    if (!answer.ok) return say({ text: answer.message, bad: true });
    setAddresses(answer.data.addresses);
    return say({ text: t('address.saved') });
  }

  function saved({ addresses: list }: List) {
    setAddresses(list);
    setEditing(null);
    say({ text: t('address.saved') });
  }

  const isFull = addresses.length >= mostAddresses;
  return (
    <div className="addresses" aria-busy={busy}>
      <div className="note" ref={noteRef} tabIndex={-1} role={note?.bad ? 'alert' : 'status'}>
        {note && <span className={note.bad ? 'problem' : ''}>{note.text}</span>}
        {note?.undo && (
          <button type="button" className="text-button" onClick={() => void putBack(note.undo!)}>
            {t('address.undo')}
          </button>
        )}
      </div>
      {!addresses.length && editing === null && <p className="soft">{t('address.empty')}</p>}
      {addresses.length > 0 && (
        <ul>
          {addresses.map((address) => (
            <li key={address.id}>
              {editing === address.id ? (
                <AddressForm address={address} saved={saved} cancel={() => setEditing(null)} />
              ) : (
                <>
                  <address>
                    <AddressText address={address}>
                      {address.isDefault && addresses.length > 1 && (
                        <span className="soft small">{t('address.default')}</span>
                      )}
                    </AddressText>
                  </address>
                  {zones && findDelivery(address.pincode, zones).status !== 'served' && (
                    <p className="problem small">{t('pincode.notServed', { pincode: address.pincode })}</p>
                  )}
                  <div className="buttons">
                    <button
                      type="button"
                      className="text-button"
                      aria-label={t('address.editOne', names(address))}
                      onClick={() => {
                        setNote(null);
                        setEditing(address.id);
                      }}
                    >
                      {t('address.edit')}
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      aria-label={t('address.deleteOne', names(address))}
                      onClick={() => void drop(address)}
                    >
                      {t('address.delete')}
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing === 'new' ? (
        <AddressForm address={null} saved={saved} cancel={() => setEditing(null)} />
      ) : isFull ? (
        <p className="soft">{t('error.addressFull')}</p>
      ) : (
        <button
          type="button"
          className="button quiet"
          onClick={() => {
            setNote(null);
            setEditing('new');
          }}
        >
          {t('address.add')}
        </button>
      )}
    </div>
  );
}

type FormProps = { address: Address | null; saved: (list: List) => void; cancel: () => void };

function AddressForm({ address, saved, cancel }: FormProps) {
  const [draft, setDraft] = useState({
    ...draftOf(address),
    isDefault: address?.isDefault ?? false,
  });
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector('input')?.focus(), []);

  function edit(part: Partial<typeof draft>) {
    setDraft((now) => ({ ...now, ...part }));
    // A field stops complaining as soon as it is being put right.
    setProblems((now) => Object.fromEntries(Object.entries(now).filter(([name]) => !(name in part))));
  }

  async function save() {
    if (saving) return;
    const refuse = (fields: Record<string, string>, text: string) =>
      showProblems(form.current, () => {
        setProblems(fields);
        setMessage(text);
      });
    const checked = AddressInput.safeParse(draft);
    if (!checked.success) return refuse(fieldProblems(checked.error), t('error.fields'));
    setSaving(true);
    const answer: Answer<List> = address
      ? await put(`/api/addresses/${address.id}`, draft)
      : await post('/api/addresses', draft);
    setSaving(false);
    if (!answer.ok) return refuse(answer.fields ?? {}, answer.message);
    return saved(answer.data);
  }

  return (
    <form
      ref={form}
      noValidate
      aria-label={t(address ? 'address.edit' : 'address.add')}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <AddressFields draft={draft} problems={problems} edit={edit} />
      {!address?.isDefault && (
        <label className="tick">
          <input
            type="checkbox"
            checked={draft.isDefault}
            onChange={(event) => edit({ isDefault: event.target.checked })}
          />
          {t('address.makeDefault')}
        </label>
      )}
      <div className="buttons">
        <button type="submit" className="button" aria-busy={saving}>
          {t(saving ? 'editor.saving' : 'address.save')}
        </button>
        <button type="button" className="text-button" onClick={cancel}>
          {t('address.cancel')}
        </button>
        {message && (
          <p className="problem" role="alert">
            {message}
          </p>
        )}
      </div>
    </form>
  );
}
