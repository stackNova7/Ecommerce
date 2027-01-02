import { describe, expect, it } from 'vitest';
import { notify, read, signIn } from './helpers.ts';
import { bottle, minute, owner, rows, startFresh } from './ordering.ts';
import { bought, emails, lists, newest, sendBack, sendMoney } from './sending-back.ts';
import { codeOf, packer, startStaff, support } from './staff.ts';

startFresh();
startStaff();

describe('money for a return', () => {
  /** Something that was checked, and the refund that is owed for it. */
  async function owed() {
    const { jar, number } = await bought();
    await sendBack(number, jar, [[bottle, 1]], [[bottle, 'good']]);
    const [refund] = (await lists()).waiting;
    return { jar, number, refund: refund! };
  }
  const razorpayId = async () => (await rows('select razorpay_id from refunds'))[0].razorpay_id as string;
  const news = (event: string, id: string, status: string, bank: object = {}) =>
    JSON.stringify({ event, payload: { refund: { entity: { id, status, acquirer_data: bank } } } });

  it('is sent once, by the owner, who has just signed in', async () => {
    const { refund } = await owed();
    for (const cookie of [packer, support]) {
      expect((await read('/admin/refunds', cookie)).status).toBe(403);
      expect((await sendMoney(refund.id, cookie)).status).toBe(403);
    }
    await owner.query(`update sessions set created_at = now() - interval '61 minutes'`);
    expect(await codeOf(await sendMoney(refund.id))).toBe('signInAgain');
    const fresh = await signIn(owner, 'owner@example.com');
    await Promise.all([1, 2, 3].map(() => sendMoney(refund.id, fresh)));
    await minute();
    expect((await lists(fresh)).sent).toHaveLength(1);
    expect(await rows(`select from dev_razorpay where id like 'rfnd%'`)).toHaveLength(1);
    expect(await codeOf(await sendMoney(refund.id, fresh))).toBe('refundChanged');
  });

  it('says when the bank has it, and with which number', async () => {
    const { jar, number, refund } = await owed();
    await sendMoney(refund.id);
    await notify(news('refund.processed', await razorpayId(), 'processed', { utr: 'UTR42' }));
    expect((await newest(number, jar)).refund).toMatchObject({
      arrivedAt: expect.any(Number),
      bankReference: 'UTR42',
    });
  });

  it('comes back to the list when the bank refuses it, still due on the same day', async () => {
    const { jar, number, refund } = await owed();
    await sendMoney(refund.id);
    const first = await razorpayId();
    await owner.query(`update dev_razorpay set content = jsonb_set(content, '{status}', '"failed"')
      where id like 'rfnd%'`);
    await notify(news('refund.failed', first, 'failed'));
    await minute();
    const [again] = (await lists()).waiting;
    expect(again).toMatchObject({ id: refund.id, dueAt: refund.dueAt, problem: expect.any(String) });
    expect(await newest(number, jar)).toMatchObject({ status: 'refund_due', refund: { sentAt: null } });
    expect(await emails('A refund did not work')).toHaveLength(1);

    expect((await sendMoney(refund.id)).status).toBe(200);
    expect(await razorpayId()).not.toBe(first);
    // An old message about the first try changes nothing.
    await notify(news('refund.failed', first, 'failed'), { eventId: 'evt_2' });
    expect((await newest(number, jar)).status).toBe('refunded');
  });

  it('is asked about every hour, and one without an answer does not stop the others', async () => {
    const quarter = new Date('2027-01-05T10:15:00Z');
    const first = await owed();
    await sendMoney(first.refund.id);
    const second = await owed();
    await sendMoney(second.refund.id);
    await minute(quarter);
    expect((await newest(first.number, first.jar)).refund!.arrivedAt).toBeNull();
    await owner.query(`update refunds set sent_at = sent_at - interval '2 days'`);
    await owner.query(`update refunds set razorpay_id = 'rfnd_unknown' where id = $1`, [first.refund.id]);
    await minute(new Date('2027-01-05T10:14:00Z'));
    expect((await newest(second.number, second.jar)).refund!.arrivedAt).toBeNull();
    await minute(quarter);
    expect((await newest(first.number, first.jar)).refund!.arrivedAt).toBeNull();
    expect((await newest(second.number, second.jar)).refund).toMatchObject({
      arrivedAt: expect.any(Number),
      bankReference: expect.any(String),
    });
  });

  it('reminds the owner once when less than a day is left', async () => {
    await owed();
    const quarter = new Date('2027-01-05T10:15:00Z');
    await minute(quarter);
    expect(await emails('Send a refund today')).toEqual([]);
    await owner.query(`update refunds set due_at = now() + interval '23 hours'`);
    for (let round = 0; round < 2; round++) await minute(quarter);
    await minute();
    expect(await emails('Send a refund today')).toHaveLength(1);
  });
});
