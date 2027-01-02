import type { RefundRow } from '../../src/db/queries/refunds.ts';
import type { StaffReturn } from '../../src/services/returns-desk.ts';
import { read, send } from './helpers.ts';
import { bottle, rows, view } from './ordering.ts';
import { boss, buy, deliver, support } from './staff.ts';

/* What the tests for returns and for their refunds share. */

export type Items = [sku: string, quantity: number][];
export const ask = (number: string, cookie: string, items: Items, part: object = {}) =>
  send(
    `/orders/${number}/returns`,
    {
      items: items.map(([sku, quantity]) => ({ sku, quantity })),
      reason: 'changed_mind',
      note: '',
      photos: [],
      ...part,
    },
    { cookie },
  );
export const broken = { reason: 'damaged', note: 'The cap is cracked' };

/** An order that has arrived, and the number of its return. */
export async function bought(items: Items = [[bottle, 1]], part?: object) {
  const order = await buy(items, part);
  await deliver(order.number);
  return order;
}
export const newest = async (number: string, cookie: string) => (await view(number, cookie)).returns[0]!;
export const step = (id: string, what: string, body: object = {}, cookie = support) =>
  send(`/admin/returns/${id}/${what}`, body, { cookie });
export type Conditions = [sku: string, condition: 'good' | 'damaged' | 'refused'][];
export const check = (id: string, items: Conditions, answer = '') =>
  step(id, 'check', { items: items.map(([sku, condition]) => ({ sku, condition })), answer });

/** From the request to the end of the check. */
export async function sendBack(
  number: string,
  jar: string,
  items: Items,
  found: Conditions,
  part: object = {},
) {
  const asked = await ask(number, jar, items, part);
  if (!asked.ok) throw new Error(await asked.text());
  const { id } = await newest(number, jar);
  await step(id, 'approve');
  await step(id, 'arrived');
  const answer = await check(id, found, found.some(([, one]) => one === 'refused') ? 'It was worn.' : '');
  if (!answer.ok) throw new Error(await answer.text());
  return ((await answer.json()) as { one: StaffReturn }).one;
}
export const lists = async (cookie = boss) =>
  (await (await read('/admin/refunds', cookie)).json()) as { waiting: RefundRow[]; sent: RefundRow[] };
export const sendMoney = (id: string, cookie = boss) => send(`/admin/refunds/${id}/send`, {}, { cookie });
export const emails = async (words: string) =>
  (await rows('select body from dev_emails where subject like $1 order by created_at', `%${words}%`)).map(
    (row) => row.body as string,
  );
