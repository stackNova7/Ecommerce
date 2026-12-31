import type { ReactNode } from 'react';
import type { OrderAddress } from '../../db/schema.ts';
import { stateNames, statesOf } from '../../domain/states.ts';
import { t } from '../../i18n/index.ts';
import { SelectField, TextField } from '../ui/fields.tsx';

export type AddressDraft = Record<
  'name' | 'phone' | 'pincode' | 'line1' | 'line2' | 'city' | 'state',
  string
>;

export const draftOf = (address: OrderAddress | null): AddressDraft => ({
  name: address?.name ?? '',
  phone: address?.phone ?? '',
  pincode: address?.pincode ?? '',
  line1: address?.line1 ?? '',
  line2: address?.line2 ?? '',
  city: address?.city ?? '',
  state: address?.state ?? '',
});

type Props = {
  draft: AddressDraft;
  /** What is wrong with each field, by its name. */
  problems: Record<string, string>;
  edit: (part: Partial<AddressDraft>) => void;
};

export function AddressFields({ draft, problems, edit }: Props) {
  const text = (name: Exclude<keyof AddressDraft, 'state'>) => ({
    label: t(`address.${name}`),
    value: draft[name],
    error: problems[name],
    onChange: (event: { target: { value: string } }) => edit({ [name]: event.target.value }),
  });

  function editPincode(pincode: string) {
    const states = pincode.trim().length >= 3 ? statesOf(pincode.trim()) : [];
    edit({ pincode, ...(states.length === 1 ? { state: states[0]! } : {}) });
  }

  return (
    <>
      <TextField {...text('name')} autoComplete="name" />
      <TextField {...text('phone')} type="tel" autoComplete="tel" hint={t('address.phoneHint')} />
      <TextField
        {...text('pincode')}
        inputMode="numeric"
        autoComplete="postal-code"
        maxLength={7}
        onChange={(event) => editPincode(event.target.value)}
      />
      <SelectField
        label={t('address.state')}
        value={draft.state}
        error={problems['state']}
        autoComplete="address-level1"
        options={[
          ['', t('address.chooseState')],
          ...stateNames.map((name): [string, string] => [name, name]),
        ]}
        onChange={(event) => edit({ state: event.target.value })}
      />
      <TextField {...text('line1')} autoComplete="address-line1" />
      <TextField {...text('line2')} autoComplete="address-line2" />
      <TextField {...text('city')} autoComplete="address-level2" />
    </>
  );
}

/** `children` stand beside the name. */
export function AddressText({ address, children }: { address: OrderAddress; children?: ReactNode }) {
  return (
    <>
      <strong>{address.name}</strong>
      {children}
      <br />
      {address.line1}
      <br />
      {address.line2 && (
        <>
          {address.line2}
          <br />
        </>
      )}
      {address.city}, {address.state} {address.pincode}
      <br />
      {address.phone}
    </>
  );
}
