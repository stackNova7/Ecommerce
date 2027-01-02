import { beforeEach } from 'vitest';
import { connect } from '../../scripts/database.ts';
import { makeStaff } from '../../scripts/people.ts';
import type { StaffOrder } from '../../src/services/order-desk.ts';
import { ownerUrl, read, send, signIn } from './helpers.ts';
import { bring, owner, pay, place, press, rows, shop, totalFor } from './ordering.ts';

/* What the tests for packing and for returns share: staff, and orders that are on their way. */

export let boss: string;
export let packer: string;
export let support: string;

/** Every test starts with one member of staff for each role. */
export function startStaff() {
  beforeEach(async () => {
    const { client, db } = await connect(ownerUrl);
    for (const role of ['owner', 'packer', 'support'] as const)
      await makeStaff(db, `${role}@example.com`, role);
    await client.end();
    boss = await signIn(owner, 'owner@example.com');
    packer = await signIn(owner, 'packer@example.com');
    support = await signIn(owner, 'support@example.com');
  });
}

/** The smallest thing that starts like a JPEG. */
export const picture = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
export const at = (number: string, what: string) => `/admin/orders/${number}/${what}`;
export const act = (number: string, what: string, cookie = packer, body: object = {}) =>
  send(at(number, what), body, { cookie });
export const desk = async (number: string, cookie = packer) =>
  ((await (await read(`/admin/orders/${number}`, cookie)).json()) as { order: StaffOrder }).order;
export const codeOf = async (answer: Response) =>
  ((await answer.json()) as { error?: { code: string } }).error?.code ?? null;

async function upload(cookie = packer) {
  const answer = await send('/admin/orders/photos/laptop', null, { cookie, content: picture });
  return ((await answer.json()) as { source: string }).source;
}
export const photograph = async (number: string, kind: 'open' | 'sealed', cookie = packer) =>
  act(number, 'photos', cookie, { kind, source: await upload() });

export async function buy(items?: Parameters<typeof shop>[0], part?: object) {
  const jar = await shop(items);
  const placed = await place(jar, part);
  const { result } = await pay(placed);
  await bring(placed.number, result, jar);
  return { jar, number: placed.number };
}
/** In cash, with the link from the email to confirm it. */
export async function askForCash(items?: Parameters<typeof shop>[0]) {
  const jar = await shop(items);
  const answer = await press(jar, { method: 'cash', totalPaise: (await totalFor(jar)) + 3000 });
  const { number } = (await answer.json()) as { number: string };
  const [email] = await rows('select body from dev_emails where body like $1', `%${number}%`);
  return { jar, number, link: `zuno.order=${number}.${/\?key=(\w+)/.exec(email.body)![1]}` };
}
export async function buyInCash(items?: Parameters<typeof shop>[0]) {
  const order = await askForCash(items);
  await send(`/orders/${order.number}/confirm`, {}, { cookie: order.link });
  return order;
}
export async function pack(number: string) {
  await Promise.all([photograph(number, 'open'), photograph(number, 'sealed')]);
  return act(number, 'pack');
}
export const parcel = { courier: 'India Post', trackingNumber: 'EX123456789IN', trackingUrl: null };
/** From confirmed to the customer's door. */
export async function deliver(number: string) {
  await pack(number);
  await act(number, 'send', packer, parcel);
  const answer = await act(number, 'delivered', boss);
  if (!answer.ok) throw new Error(await answer.text());
}
