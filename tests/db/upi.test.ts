import { describe, expect, it } from 'vitest';
import { errorOf, send, signIn } from './helpers.ts';
import { bottle, minute, owner, rows, startFresh, view } from './ordering.ts';
import { broken, emails, lists, newest, sendBack } from './sending-back.ts';
import { boss, buyInCash, codeOf, deliver, packer, startStaff, support } from './staff.ts';

startFresh();
startStaff();

/** A cash order of which something came back, and the refund that is owed for it. */
async function owed() {
  const { number, link } = await buyInCash();
  await deliver(number);
  const one = await sendBack(number, link, [[bottle, 1]], [[bottle, 'damaged']], broken);
  const { waiting } = await lists();
  return { number, link, returnId: one.id, refund: waiting.find((row) => row.number === number)! };
}
type Owed = Awaited<ReturnType<typeof owed>>;
const tell = ({ number, returnId, link }: Owed, upi: string, cookie = link) =>
  send(`/orders/${number}/returns/${returnId}/upi`, { upi }, { cookie, method: 'PUT' });
const press = ({ refund }: Owed, what: 'open' | 'paid' | 'upi-refused', body = {}, cookie = boss) =>
  send(`/admin/refunds/${refund.id}/${what}`, body, { cookie });
const refundOf = async ({ number, link }: Owed) => (await newest(number, link)).refund!;
const hour = (at = '10:15') => minute(new Date(`2027-01-05T${at}:00Z`));

describe('a refund for a cash order', () => {
  it('goes to the UPI ID the customer types, and is proven by its reference', async () => {
    const one = await owed();
    expect(one.refund).toMatchObject({ method: 'upi', amountPaise: 137800, upi: 'needed' });
    const [asked] = await emails('goes back to you');
    expect(asked).toMatch(/you get ₹1,378 back\. You paid in cash[^]+type your UPI ID/);
    expect(await codeOf(await press(one, 'open'))).toBe('refundChanged');

    const wrong = await tell(one, 'asha@example.com');
    expect(await wrong.json()).toMatchObject({ error: { fields: { upi: expect.any(String) } } });
    expect((await tell(one, 'asha@ybl')).status).toBe(200);
    expect((await refundOf(one)).upi).toBe('given');
    const [kept] = await rows('select upi from refunds');
    expect(kept.upi).toMatch(/^1\./);
    expect(kept.upi).not.toContain('asha');
    // It is shown only when the owner opens this one refund.
    expect(JSON.stringify([await lists(), await view(one.number, one.link)])).not.toMatch(/asha@ybl|"1\./);

    expect(await (await press(one, 'open')).json()).toEqual({
      upi: 'asha@ybl',
      name: 'Asha Rao',
      link: `upi://pay?pa=asha%40ybl&pn=Asha%20Rao&am=1378.00&cu=INR&tn=ZUNO%20${one.number}`,
    });
    expect((await press(one, 'paid', { reference: '123' })).status).toBe(400);
    expect((await press(one, 'paid', { reference: '4123 4567 8901' })).status).toBe(200);
    expect(await newest(one.number, one.link)).toMatchObject({
      status: 'refunded',
      refund: { upi: 'done', bankReference: '412345678901', sentAt: expect.any(Number) },
    });
    const [told] = await emails('We have sent you ₹1,378');
    expect(told).toContain('UPI reference: 412345678901');
    expect(told).not.toMatch(/\{\w+\}|asha@ybl/);
    expect(await codeOf(await press(one, 'paid', { reference: '412345678902' }))).toBe('refundChanged');
    expect(await codeOf(await tell(one, 'other@ybl'))).toBe('refundChanged');
    const [by] = await rows(`select u.email from return_events e join users u on u.id = e.user_id
      where e.status = 'refunded'`);
    expect(by.email).toBe('owner@example.com');
  });

  it('counts its days from when the customer answers, and only the first time', async () => {
    const one = await owed();
    await owner.query(`update refunds set due_at = now() - interval '5 days'`);
    const before = Date.now();
    await tell(one, 'asha@ybl');
    const { dueAt } = await refundOf(one);
    expect(dueAt).toBeGreaterThan(before + 2 * 86_400_000 - 60_000);
    await owner.query(`update refunds set due_at = due_at - interval '1 day'`);
    await tell(one, 'asha2@ybl');
    expect((await refundOf(one)).dueAt).toBe(dueAt - 86_400_000);
  });

  it('asks again when the UPI ID does not work', async () => {
    const one = await owed();
    await tell(one, 'typo@ybl');
    expect((await press(one, 'upi-refused')).status).toBe(200);
    expect((await refundOf(one)).upi).toBe('refused');
    await minute();
    expect((await emails('goes back to you')).at(-1)).toContain('the UPI ID did not work');
    expect(await codeOf(await press(one, 'upi-refused'))).toBe('refundChanged');
    await tell(one, 'asha@ybl');
    expect((await refundOf(one)).upi).toBe('given');
    expect((await press(one, 'paid', { reference: '412345678901' })).status).toBe(200);
  });

  it('cannot use one payment for two refunds', async () => {
    const [first, second] = [await owed(), await owed()];
    for (const one of [first, second]) await tell(one, 'asha@ybl');
    const answers = await Promise.all(
      [first, second].map((one) => press(one, 'paid', { reference: '412345678901' })),
    );
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const refused = (await answers.find((answer) => answer.status === 409)!.json()) as object;
    expect(refused).toMatchObject({ error: { fields: { reference: expect.any(String) } } });
    expect((await lists()).waiting).toHaveLength(1);
  });

  it('belongs to its customer and to the owner, who has just signed in', async () => {
    const one = await owed();
    const stranger = await signIn(owner, 'ravi@example.com');
    expect((await tell(one, 'ravi@ybl', stranger)).status).toBe(404);
    const other = await owed();
    // The link of one order does not open the return of another.
    expect((await tell({ ...one, returnId: other.returnId }, 'ravi@ybl')).status).toBe(404);
    await tell(one, 'asha@ybl');
    for (const cookie of [packer, support])
      for (const what of ['open', 'paid', 'upi-refused'] as const)
        expect((await press(one, what, { reference: '412345678901' }, cookie)).status).toBe(403);
    await owner.query(`update sessions set created_at = now() - interval '61 minutes'`);
    for (const what of ['open', 'paid', 'upi-refused'] as const)
      expect(await errorOf(await press(one, what, { reference: '412345678901' }))).toBe('signInAgain');
  });

  it('reminds whoever has to act: first the customer, then the owner', async () => {
    const one = await owed();
    await hour();
    expect(await emails('goes back to you')).toHaveLength(1);
    await owner.query(`update refunds set updated_at = now() - interval '49 hours',
      due_at = now() + interval '1 hour'`);
    for (let round = 0; round < 2; round++) await hour();
    await minute();
    expect(await emails('goes back to you')).toHaveLength(2);
    expect(await emails('Send a refund today')).toEqual([]);
    await tell(one, 'asha@ybl');
    await owner.query(`update refunds set due_at = now() + interval '1 hour'`);
    for (let round = 0; round < 2; round++) await hour();
    await minute();
    expect(await emails('Send a refund today')).toHaveLength(1);
  });

  it('forgets the UPI ID 30 days after it is paid', async () => {
    const one = await owed();
    await tell(one, 'asha@ybl');
    await press(one, 'paid', { reference: '412345678901' });
    const sent = (days: number) =>
      owner.query(`update refunds set sent_at = now() - make_interval(days => $1)`, [days]);
    const kept = async () => (await rows('select upi from refunds'))[0].upi;
    await sent(29);
    await hour('21:30');
    expect(await kept()).not.toBeNull();
    await sent(31);
    await hour('21:30');
    expect(await kept()).toBeNull();
    expect((await refundOf(one)).upi).toBe('done');
  });
});
