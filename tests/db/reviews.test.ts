import { describe, expect, it } from 'vitest';
import { connect } from '../../scripts/database.ts';
import { listReviews, readOpinion, type Reviewable, type StaffReview } from '../../src/db/queries/reviews.ts';
import { returnFactsText } from '../../src/domain/review.ts';
import { open, send, storeUrl } from './helpers.ts';
import { bottle, notebooks, owner, rows, startFresh } from './ordering.ts';
import { bought, emails, sendBack } from './sending-back.ts';
import { boss, buy, packer, startStaff, support } from './staff.ts';

startFresh();
startStaff();

const good = { rating: 5, text: 'Keeps water cold all day.', name: 'Asha' };
const write = (number: string, slug: string, cookie: string, part: object = {}) =>
  send(`/orders/${number}/reviews/${slug}`, { ...good, ...part }, { cookie, method: 'PUT' });
const remove = (number: string, slug: string, cookie: string) =>
  send(`/orders/${number}/reviews/${slug}`, {}, { cookie, method: 'DELETE' });
const itemsOf = async (answer: Response) => ((await answer.json()) as { items: Reviewable[] }).items;
const act = (id: string, what: string, body: object = {}, cookie = boss) =>
  send(`/admin/reviews/${id}/${what}`, body, { cookie });
const reviewOf = async (answer: Response) => ((await answer.json()) as { review: StaffReview }).review;
const slugOf = async (sku: string): Promise<string> =>
  (await rows('select slug from products p join variants v on v.product_id = p.id where sku = $1', sku))[0]
    .slug;
const idNow = async () => (await rows('select id from reviews'))[0].id as string;

/** What the product page reads, with the limited account of the store. */
async function page(slug: string) {
  const { client, db } = await connect(storeUrl);
  const found = { ...(await readOpinion(db, slug)), list: await listReviews(db, slug, 5) };
  await client.end();
  return found;
}

describe('a review', () => {
  it('is on the product page at once, without the email or the full name', async () => {
    const slug = await slugOf(bottle);
    const { jar, number } = await bought([[bottle, 1]]);
    const [item] = await itemsOf(await write(number, slug, jar));
    expect(item).toMatchObject({ slug, review: { ...good, isHidden: false } });
    const { ratings, list } = await page(slug);
    expect(ratings).toEqual([0, 0, 0, 0, 1]);
    expect(list).toEqual([
      { id: expect.any(String), ...good, at: expect.any(Number), options: expect.any(Object), reply: null },
    ]);
    expect(JSON.stringify(list)).not.toMatch(/@|Rao/);
  });

  it('is only for what was bought and has arrived, by whoever may open the order', async () => {
    const slug = await slugOf(bottle);
    const waiting = await buy([[bottle, 1]]);
    expect((await write(waiting.number, slug, waiting.jar)).status).toBe(404);
    const { jar, number } = await bought([[bottle, 1]]);
    expect((await write(number, await slugOf(notebooks), jar)).status).toBe(404);
    expect((await write(number, slug, '')).status).toBe(404);
    expect((await remove(number, slug, '')).status).toBe(404);
    expect((await write(number, slug, jar, { rating: 0 })).status).toBe(400);
    expect(await rows('select id from reviews')).toEqual([]);
  });

  it('is one for each person and product, also after buying it twice', async () => {
    const slug = await slugOf(bottle);
    const first = await bought([[bottle, 1]]);
    await write(first.number, slug, first.jar);
    const second = await bought([[bottle, 1]]);
    await Promise.all(
      [1, 2].map(() => write(second.number, slug, second.jar, { rating: 2, text: 'The cap leaks now.' })),
    );
    const { ratings, list } = await page(slug);
    expect(ratings).toEqual([0, 1, 0, 0, 0]);
    expect(list.map((review) => review.text)).toEqual(['The cap leaks now.']);
    const [item] = await itemsOf(await remove(first.number, slug, first.jar));
    expect(item!.review).toBeNull();
    expect((await page(slug)).list).toEqual([]);
  });
});

describe('staff', () => {
  const reviewed = async (part?: object) => {
    const slug = await slugOf(bottle);
    const order = await bought([[bottle, 1]]);
    await write(order.number, slug, order.jar, part);
    return { ...order, slug, id: await idNow() };
  };

  it('answer a review for everyone to read, and take the answer back', async () => {
    const { id, slug } = await reviewed();
    expect(await reviewOf(await act(id, 'reply', { reply: 'Thank you.' }, support))).toMatchObject({
      reply: 'Thank you.',
    });
    expect((await page(slug)).list[0]!.reply).toBe('Thank you.');
    await act(id, 'reply', { reply: '' }, support);
    expect((await page(slug)).list[0]!.reply).toBeNull();
    expect((await act(id, 'reply', { reply: 'Hello' }, packer)).status).toBe(403);
    expect((await act(crypto.randomUUID(), 'reply', { reply: 'Hello' })).status).toBe(404);
  });

  it('cannot hide a review for being bad, and only the owner can hide one at all', async () => {
    const { id, slug } = await reviewed({ rating: 1, text: 'It leaks.' });
    for (const reason of ['', 'bad', 'rating']) expect((await act(id, 'hide', { reason })).status).toBe(400);
    expect((await act(id, 'hide', { reason: 'insult' }, support)).status).toBe(403);
    expect((await page(slug)).ratings).toEqual([1, 0, 0, 0, 0]);
  });

  it('tell the buyer why it is hidden, and see when it was changed', async () => {
    const { id, slug, jar, number } = await reviewed({ text: 'Call me on 98765 43210.' });
    const hidden = await reviewOf(await act(id, 'hide', { reason: 'personal' }));
    expect(hidden).toMatchObject({ hiddenReason: 'personal', isChanged: false });
    expect(await page(slug)).toMatchObject({ ratings: [0, 0, 0, 0, 0], list: [] });
    const [email] = await emails('We have hidden your review');
    expect(email).toContain('because it has personal details in it');
    expect(email).toContain('Call me on 98765 43210.');
    expect(email).toContain(`/orders/${number}/review`);
    expect(email).not.toMatch(/\{\w+\}/);

    const [item] = await itemsOf(await write(number, slug, jar));
    expect(item!.review).toMatchObject({ isHidden: true, text: good.text });
    expect((await page(slug)).list).toEqual([]);
    expect(await reviewOf(await act(id, 'show'))).toMatchObject({ hiddenReason: null, text: good.text });
    expect((await page(slug)).list).toHaveLength(1);
  });

  it('are not got around by deleting a hidden review and writing it again', async () => {
    const { id, slug, jar, number } = await reviewed({ text: 'Buy from my shop instead.' });
    await act(id, 'hide', { reason: 'advert' });
    const [gone] = await itemsOf(await remove(number, slug, jar));
    expect(gone!.review).toBeNull();
    expect(await rows('select text, name from reviews')).toEqual([{ text: null, name: '' }]);
    const [again] = await itemsOf(await write(number, slug, jar));
    expect(again!.review).toMatchObject({ isHidden: true });
    expect((await page(slug)).list).toEqual([]);
  });
});

describe('return facts', () => {
  it('count what can no longer come back, and leave out returns that were refused', async () => {
    const slug = await slugOf(notebooks);
    const first = await bought([[notebooks, 8]]);
    await sendBack(first.number, first.jar, [[notebooks, 3]], [[notebooks, 'good']], {
      reason: 'too_small',
    });
    const second = await bought([[notebooks, 2]]);
    await sendBack(second.number, second.jar, [[notebooks, 1]], [[notebooks, 'refused']]);
    expect((await page(slug)).facts).toEqual({ sold: 0, reasons: {} });
    await owner.query(`update shipments set delivered_at = delivered_at - interval '9 days'`);
    const { facts } = await page(slug);
    expect(facts).toEqual({ sold: 10, reasons: { too_small: 3 } });
    expect(returnFactsText(facts)).toBeNull();
    expect(returnFactsText({ ...facts, sold: 75 })).toContain('smaller than expected');
  });
});

it('the public accounts of the database cannot read reviews', async () => {
  const client = await open(storeUrl);
  const { rows: found } = await client.query(
    `select relrowsecurity as safe from pg_class where relname = 'reviews'`,
  );
  await client.end();
  expect(found).toEqual([{ safe: true }]);
});
