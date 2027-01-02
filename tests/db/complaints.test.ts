import { beforeEach, describe, expect, it } from 'vitest';
import type { Complaint } from '../../src/db/queries/complaints.ts';
import { errorOf, open, read, send, signIn, storeUrl } from './helpers.ts';
import { minute, owner, rows, startFresh } from './ordering.ts';
import { emails } from './sending-back.ts';
import { boss, buy, packer, startStaff, support } from './staff.ts';

startFresh();
startStaff();

let asha: string;
beforeEach(async () => {
  asha = await signIn(owner, 'asha@example.com');
});

const complain = (part: object = {}, cookie = asha) =>
  send('/complaints', { topic: 'refund', order: '', text: 'My refund is late.', ...part }, { cookie });
const made = async (part?: object) => ((await (await complain(part)).json()) as { number: string }).number;
const say = (number: string, text: string, seen: number, cookie = asha) =>
  send(`/complaints/${number}/messages`, { text, seen }, { cookie });
const answer = (number: string, seen: number, part: object = {}, cookie = support) =>
  send(
    `/admin/complaints/${number}/answer`,
    { text: 'It left today.', seen, isLast: false, ...part },
    { cookie },
  );
const working = (number: string, seen: number, cookie = support) =>
  send(`/admin/complaints/${number}/working`, { seen }, { cookie });
const one = async (response: Response) => ((await response.json()) as { one: Complaint }).one;
const sentTo = async (words: string) =>
  (await rows('select recipient from dev_emails where subject like $1 order by recipient', `%${words}%`)).map(
    (row) => row.recipient,
  );
const age = (number: string, days: number) =>
  owner.query(
    `update complaints set created_at = created_at - make_interval(days => $2),
       acknowledge_by = acknowledge_by - make_interval(days => $2),
       resolve_by = resolve_by - make_interval(days => $2) where number = $1`,
    [number, days],
  );
const hourly = () => minute(new Date('2027-01-05T10:15:00Z'));

describe('a complaint', () => {
  it('is copied to the customer and told to the staff who answer', async () => {
    const number = await made({ text: 'My refund is late.\nPlease look.' });
    expect(number).toMatch(/^C\d{8}$/);
    const [copy] = await emails(`Your complaint ${number}`);
    expect(copy).toContain('My refund is late.\nPlease look.');
    expect(copy).toContain(`/complaints/${number}`);
    expect(copy).not.toMatch(/\{\w+\}/);
    await minute();
    expect(await sentTo(`New complaint ${number}`)).toEqual(['owner@example.com', 'support@example.com']);
    expect((await emails('New complaint'))[0]).toContain(`/admin/complaints/${number}`);
    const [row] = await rows(`select extract(epoch from acknowledge_by - created_at) / 3600 as hours,
      resolve_by > created_at + interval '27 days' and resolve_by < created_at + interval '33 days' as month from complaints`);
    expect([Number(row.hours), row.month]).toEqual([48, true]);
  });

  it('needs a sign-in, and an order only if it is their own', async () => {
    expect((await complain({}, '')).status).toBe(401);
    expect((await complain({ topic: 'nonsense' })).status).toBe(400);
    const { number: strange } = await buy();
    await owner.query(`update orders set email = 'somebody@example.com'`);
    expect((await complain({ order: strange })).status).toBe(404);
    await owner.query(`update orders set email = 'asha@example.com'`);
    const number = await made({ order: strange });
    const view = await one(await say(number, 'And one more thing.', 1));
    expect(view).toMatchObject({ orderNumber: strange, email: 'asha@example.com', topic: 'refund' });
  });

  it('is made once, however often the button is pressed, and five times a day at most', async () => {
    const answers = await Promise.all([1, 2, 3].map(() => complain()));
    const numbers = await Promise.all(answers.map(async (each) => ((await each.json()) as Complaint).number));
    expect(new Set(numbers).size).toBe(1);
    expect(await emails('Your complaint')).toHaveLength(1);
    for (const text of ['Two', 'Three']) expect((await complain({ text })).status).toBe(200);
    const last = await complain({ text: 'Four' });
    expect([last.status, await errorOf(last)]).toEqual([429, 'tooManyMessages']);
  });

  it('is answered, solved, and opened again when the customer writes back', async () => {
    const number = await made();
    const first = await one(await working(number, 1));
    expect(first).toMatchObject({ status: 'open', acknowledgedAt: expect.any(Number), solvedAt: null });
    expect((await emails(`Our answer to your complaint ${number}`))[0]).toContain('are looking into it');

    const solved = await one(await answer(number, 2, { isLast: true }, boss));
    expect(solved).toMatchObject({ status: 'solved', acknowledgedAt: first.acknowledgedAt });
    expect(solved.messages.map((message) => message.by)).toEqual([
      null,
      'support@example.com',
      'owner@example.com',
    ]);
    expect((await emails(`Complaint ${number} is solved`))[0]).toMatch(/^It left today\.[^]+If not, write/);

    await owner.query(`update complaints set resolve_by = now() - interval '2 days'`);
    const again = await one(await say(number, 'It did not arrive.', 3));
    expect(again).toMatchObject({ status: 'open', solvedAt: null });
    expect(again.resolveBy).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    // Customers do not learn who works here.
    expect(again.messages.map((message) => message.by)).toEqual([null, null, null, null]);
    await minute();
    expect(await sentTo('The customer wrote again')).toEqual(['owner@example.com', 'support@example.com']);
  });

  it('is not answered by someone who has not read the newest message', async () => {
    const number = await made();
    await say(number, 'It has arrived after all.', 1);
    const late = await answer(number, 1);
    expect([late.status, await errorOf(late)]).toEqual([409, 'complaintChanged']);
    const both = await Promise.all([answer(number, 2), answer(number, 2, {}, boss)]);
    expect(both.map((each) => each.status).sort()).toEqual([200, 409]);
  });

  it('is open only to its customer, the owner and support', async () => {
    const number = await made();
    const other = await signIn(owner, 'other@example.com');
    expect((await say(number, 'Hello', 1, other)).status).toBe(404);
    expect((await say('C00000000', 'Hello', 1)).status).toBe(404);
    for (const cookie of [packer, asha]) {
      expect((await answer(number, 1, {}, cookie)).status).toBe(403);
      expect((await working(number, 1, cookie)).status).toBe(403);
    }
    expect((await answer('C00000000', 1)).status).toBe(404);
  });

  it('keeps every word as it was written', async () => {
    await made();
    const store = await open(storeUrl);
    await expect(store.query(`update complaint_messages set text = 'x'`)).rejects.toThrow(/permission/);
    await store.end();
  });
});

describe('the deadlines of a complaint', () => {
  it('are told to staff once each, in time', async () => {
    const number = await made();
    await hourly();
    expect(await emails('Answer soon')).toHaveLength(0);
    await age(number, 1);
    await hourly();
    await hourly();
    expect(await sentTo(`Answer soon: complaint ${number}`)).toEqual([
      'owner@example.com',
      'support@example.com',
    ]);
    await answer(number, 1);
    await age(number, 20);
    await hourly();
    expect(await emails('Solve soon')).toHaveLength(0);
    await owner.query(`update complaints set warned_at = warned_at - interval '20 days'`);
    await age(number, 8);
    await hourly();
    await hourly();
    expect(await sentTo(`Solve soon: complaint ${number}`)).toHaveLength(2);
    expect((await emails('Solve soon'))[0]).not.toMatch(/\{\w+\}/);
  });

  it('do not matter once it is solved', async () => {
    const number = await made();
    await answer(number, 1, { isLast: true });
    await age(number, 40);
    await hourly();
    expect(await rows(`select 1 from dev_emails where subject like '% soon%'`)).toEqual([]);
  });
});

it('the pages are only an address: nothing is told without a sign-in', async () => {
  expect((await read('/complaints')).status).toBe(404);
});
