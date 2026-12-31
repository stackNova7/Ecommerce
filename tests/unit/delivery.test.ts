import { describe, expect, it } from 'vitest';
import { findDelivery, lowestCharge, type Zone } from '../../src/domain/delivery.ts';
import { readPrefixes, ZoneInput } from '../../src/domain/delivery-input.ts';
import { fieldProblems } from '../../src/domain/fields.ts';
import { isInside, stateNames, statesOf } from '../../src/domain/states.ts';

describe('states', () => {
  it.each([
    ['560001', ['Karnataka']],
    ['591346', ['Karnataka']],
    ['110001', ['Delhi']],
    ['403001', ['Goa']],
    ['400001', ['Maharashtra']],
    ['737101', ['Sikkim']],
    ['734001', ['West Bengal']],
    ['744101', ['Andaman and Nicobar Islands']],
    ['194101', ['Ladakh']],
    ['500001', ['Telangana']],
    ['682001', ['Kerala', 'Lakshadweep']],
    ['605001', ['Puducherry', 'Tamil Nadu']],
    ['248001', ['Uttar Pradesh', 'Uttarakhand']],
    ['990001', []],
  ])('puts %s in %j', (pincode, states) => expect(statesOf(pincode)).toEqual(states));

  it.each([
    ['56', true],
    ['560001', true],
    ['5', false], // Also Telangana and Andhra Pradesh.
    ['60', false],
    ['403', false],
    ['54', false], // No such pincodes.
  ])('says whether %s is only in Karnataka: %s', (prefix, inside) =>
    expect(isInside(prefix, 'Karnataka')).toBe(inside),
  );
  it('knows that a wide beginning can hide a smaller place', () => {
    expect(isInside('40', 'Maharashtra')).toBe(false); // 403 is Goa.
    expect(isInside('41', 'Maharashtra')).toBe(true);
    expect(isInside('403', 'Goa')).toBe(true);
  });
  it('gives every state some pincodes', () => {
    expect(stateNames).toHaveLength(36);
    for (let first = 1; first <= 9; first++)
      for (const state of statesOf(`${first}10001`)) expect(stateNames).toContain(state);
  });
});

describe('a delivery area', () => {
  const zone = (isActive: boolean, chargePaise: number, ...prefixes: string[]): Zone => ({
    prefixes,
    chargePaise,
    daysMin: 2,
    daysMax: 3,
    cashAllowed: true,
    isActive,
  });
  it('that is switched off stops delivery there, whatever the wider area says', () => {
    const zones = [zone(true, 4900, '56'), zone(false, 1000, '5601')];
    expect(findDelivery('560199', zones).status).toBe('not_served');
    expect(findDelivery('560001', zones).status).toBe('served');
    expect(lowestCharge(zones)).toBe(4900);
  });

  const input = {
    name: 'City',
    chargePaise: 4900,
    daysMin: 1,
    daysMax: 2,
    cashAllowed: true,
    isActive: true,
    prefixes: ['560'],
  };
  const problems = (part: object) => {
    const checked = ZoneInput.safeParse({ ...input, ...part });
    return checked.success ? [] : Object.keys(fieldProblems(checked.error));
  };
  it.each([
    [{}, []],
    [{ chargePaise: 0 }, []],
    [{ name: ' ' }, ['name']],
    [{ chargePaise: -1 }, ['chargePaise']],
    [{ chargePaise: NaN }, ['chargePaise']],
    [{ daysMin: 3 }, ['daysMax']],
    [{ daysMax: 1.5 }, ['daysMax']],
    [{ prefixes: [] }, ['prefixes']],
    [{ prefixes: ['56', '05'] }, ['prefixes.1']],
    [{ prefixes: ['5600011'] }, ['prefixes.0']],
  ])('checks %j', (part, expected) => expect(problems(part)).toEqual(expected));
  it('reads beginnings however they are typed', () => {
    expect(readPrefixes(' 561, 560\n562;560 ')).toEqual(['561', '560', '562', '560']);
    expect(ZoneInput.parse({ ...input, prefixes: ['561', '560', '560'] }).prefixes).toEqual(['560', '561']);
  });
});
