import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Address } from '../../src/domain/address.ts';
import { errorOf, open, ownerUrl, read, send, signIn } from './helpers.ts';

let owner: Client;
let asha: string;
beforeAll(async () => {
  owner = await open(ownerUrl);
});
afterAll(() => owner.end());
beforeEach(async () => {
  await owner.query('truncate rate_limits, dev_emails, verifications, users cascade');
  asha = await signIn(owner, 'asha@example.com');
});

const home = (part: object = {}) => ({
  name: 'Asha Rao',
  phone: '+91 98765 43210',
  line1: '12, 4th Cross',
  line2: '',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560 001',
  ...part,
});
const listOf = async (response: Response) => {
  if (!response.ok) throw new Error(`Answered ${response.status}: ${await response.text()}`);
  return ((await response.json()) as { addresses: Address[] }).addresses;
};
const add = (part?: object, cookie = asha) => send('/addresses', home(part), { cookie });
const change = (id: string, part?: object, cookie = asha) =>
  send(`/addresses/${id}`, home(part), { cookie, method: 'PUT' });
const drop = (id: string, cookie = asha) => send(`/addresses/${id}`, {}, { cookie, method: 'DELETE' });
const names = (list: Address[]) => list.map((item) => [item.name, item.isDefault]);

describe('saved addresses', () => {
  it('are cleaned and kept', async () => {
    const [saved] = await listOf(await add());
    expect(saved).toEqual({
      id: expect.any(String),
      name: 'Asha Rao',
      phone: '9876543210',
      line1: '12, 4th Cross',
      line2: null,
      city: 'Bengaluru',
      state: 'Karnataka',
      pincode: '560001',
      isDefault: true,
    });
    expect(await listOf(await read('/addresses', asha))).toEqual([saved]);
    const [changed] = await listOf(await change(saved!.id, { city: 'Mysuru', pincode: '570001' }));
    expect(changed).toMatchObject({ id: saved!.id, city: 'Mysuru', pincode: '570001', isDefault: true });
  });
  it('always have exactly one that is used first', async () => {
    await add({ name: 'First' });
    await add({ name: 'Second' });
    let list = await listOf(await add({ name: 'Third', isDefault: true }));
    expect(names(list)).toEqual([
      ['Third', true],
      ['Second', false],
      ['First', false],
    ]);
    // Clearing the tick on the default changes nothing: another one has to take its place.
    list = await listOf(await change(list[0]!.id, { name: 'Third', isDefault: false }));
    expect(list.filter((item) => item.isDefault).map((item) => item.name)).toEqual(['Third']);
    list = await listOf(await drop(list[0]!.id));
    expect(names(list)).toEqual([
      ['Second', true],
      ['First', false],
    ]);
    await Promise.all(list.map((item) => change(item.id, { name: item.name, isDefault: true })));
    list = await listOf(await read('/addresses', asha));
    expect(list.filter((item) => item.isDefault)).toHaveLength(1);
    for (const item of list) list = await listOf(await drop(item.id));
    expect(list).toEqual([]);
  });
  it('belong to one person', async () => {
    const [mine] = await listOf(await add());
    const ravi = await signIn(owner, 'ravi@example.com');
    expect(await listOf(await read('/addresses', ravi))).toEqual([]);
    expect((await change(mine!.id, { name: 'Ravi' }, ravi)).status).toBe(404);
    expect((await drop(mine!.id, ravi)).status).toBe(404);
    expect(names(await listOf(await read('/addresses', asha)))).toEqual([['Asha Rao', true]]);
    expect((await read('/addresses')).status).toBe(401);
    expect((await send('/addresses', home())).status).toBe(401);
    expect((await send(`/addresses/${mine!.id}`, {}, { method: 'DELETE' })).status).toBe(401);
    expect((await drop('not-an-id')).status).toBe(404);
  });
  it('are at most ten, even when sent together', async () => {
    const answers = await Promise.all(Array.from({ length: 12 }, () => add()));
    expect(answers.filter((answer) => answer.ok)).toHaveLength(10);
    expect(await errorOf(answers.find((answer) => !answer.ok)!)).toBe('addressFull');
  });
  it('explain what is wrong', async () => {
    const refused = await add({ name: ' ', phone: '12345', line1: '', state: 'Atlantis', pincode: '0123' });
    expect(refused.status).toBe(400);
    const { error } = (await refused.json()) as { error: { fields: Record<string, string> } };
    expect(Object.keys(error.fields).sort()).toEqual(['line1', 'name', 'phone', 'pincode', 'state']);
    expect(error.fields['phone']).toMatch(/10-digit mobile number/);
  });
});
