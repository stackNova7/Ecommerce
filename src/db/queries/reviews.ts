import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { Options } from '../../domain/options.ts';
import { returnDays, type ReturnReason } from '../../domain/returns.ts';
import {
  reviewGroups,
  type HideReason,
  type Ratings,
  type ReturnFacts,
  type ReviewGroup,
  type ReviewInput,
} from '../../domain/review.ts';
import { t } from '../../i18n/index.ts';
import type { Db } from '../client.ts';
import { reviews } from '../schema.ts';
import { addJob } from './jobs.ts';
import type { Order } from './orders.ts';

const milliseconds = (time: SQL) => sql`(extract(epoch from ${time}) * 1000)::float8`;

/* On the product page */

export type Review = {
  id: string;
  name: string;
  rating: number;
  text: string | null;
  /** In milliseconds, like the other times. */
  at: number;
  /** The version that was bought, such as its colour. */
  options: Options;
  reply: string | null;
};

const isShown = sql`r.hidden_at is null`;
const productOf = (slug: string) => sql`(select id from products where slug = ${slug})`;

export async function listReviews(db: Db, slug: string, most: number, skip = 0): Promise<Review[]> {
  const { rows } = await db.execute<Review>(sql`
    select r.id, r.name, r.rating::int, r.text, ${milliseconds(sql`r.written_at`)} as at, v.options, r.reply
    from reviews r join variants v on v.id = r.variant_id
    where r.product_id = ${productOf(slug)} and ${isShown}
    order by r.written_at desc, r.id limit ${most} offset ${skip}`);
  return rows;
}

/** How buyers rated it, and how much of it came back. */
export async function readOpinion(db: Db, slug: string): Promise<{ ratings: Ratings; facts: ReturnFacts }> {
  const { rows } = await db.execute<{
    stars: number[] | null;
    sold: number;
    reasons: ReturnFacts['reasons'];
  }>(
    sql`
    with sold as (
      select i.order_id, i.variant_id, i.quantity from order_items i
      join variants v on v.id = i.variant_id
      join shipments s on s.order_id = i.order_id
      where v.product_id = ${productOf(slug)}
        and s.delivered_at < now() - make_interval(days => ${returnDays + 1}))
    select
      (select array_agg(r.rating::int) from reviews r where r.product_id = ${productOf(slug)} and ${isShown}) as stars,
      (select coalesce(sum(quantity), 0)::int from sold) as sold,
      (select coalesce(json_object_agg(reason, count), '{}') from (
        select b.reason, sum(ri.quantity)::int as count from sold
        join returns b on b.order_id = sold.order_id and b.status in ('picked_up', 'checking', 'refund_due', 'refunded')
        join return_items ri on ri.return_id = b.id and ri.variant_id = sold.variant_id
        where ri.condition is distinct from 'refused' group by b.reason) each_reason) as reasons`,
  );
  const { stars, sold, reasons } = rows[0]!;
  const ratings: Ratings = [0, 0, 0, 0, 0];
  for (const star of stars ?? []) ratings[star - 1]! += 1;
  return { ratings, facts: { sold, reasons: reasons as Partial<Record<ReturnReason, number>> } };
}

/* Writing one */

export type Reviewable = {
  slug: string;
  name: string;
  picture: { source: string; alt: string } | null;
  review: { rating: number; text: string | null; name: string; isHidden: boolean } | null;
};

/** The products of an order that has arrived, each with what its buyer said about it before. */
export async function readReviewable(db: Db, order: Pick<Order, 'id' | 'email' | 'status'>) {
  if (order.status !== 'delivered') return [];
  const { rows } = await db.execute<Reviewable>(sql`
    select p.slug, p.name_en as name,
      (select json_build_object('source', m.source, 'alt', m.alt_en) from images m
        where m.product_id = p.id order by m.position limit 1) as picture,
      (select json_build_object('rating', r.rating, 'text', r.text, 'name', r.name, 'isHidden', r.hidden_at is not null)
        from reviews r where r.product_id = p.id and r.email = ${order.email} and r.name <> '') as review
    from products p where p.id in (
      select v.product_id from order_items i join variants v on v.id = i.variant_id where i.order_id = ${order.id})
    order by p.name_en`);
  return rows;
}

/** One person has one review of a product. Writing again changes it. False when it was not bought. */
export async function saveReview(
  db: Db,
  order: Pick<Order, 'id' | 'email' | 'status'>,
  slug: string,
  { rating, text, name }: ReviewInput,
): Promise<boolean> {
  if (order.status !== 'delivered') return false;
  const { rows } = await db.execute(sql`
    insert into reviews (product_id, variant_id, order_id, email, name, rating, text)
    select v.product_id, v.id, i.order_id, ${order.email}, ${name}, ${rating}, ${text}
    from order_items i join variants v on v.id = i.variant_id
    where i.order_id = ${order.id} and v.product_id = ${productOf(slug)} order by i.position limit 1
    on conflict (product_id, email) do update set name = excluded.name, rating = excluded.rating,
      text = excluded.text, order_id = excluded.order_id, variant_id = excluded.variant_id,
      written_at = now(), updated_at = now()
    returning id`);
  return rows.length > 0;
}

/**
 * Takes the words away. Of a hidden review an empty row stays, so that deleting it and writing it
 * again does not get around the store. No buyer can choose an empty name, so that marks it.
 */
export const removeReview = (db: Db, email: string, slug: string) =>
  db.transaction(async (tx) => {
    const isMine = and(eq(reviews.email, email), sql`${reviews.productId} = ${productOf(slug)}`);
    await tx.delete(reviews).where(and(isMine, isNull(reviews.hiddenAt)));
    await tx.update(reviews).set({ text: null, name: '', reply: null }).where(isMine);
  });

/* For staff */

export type StaffReview = Review & {
  slug: string;
  product: string;
  orderNumber: string;
  hiddenAt: number | null;
  hiddenReason: HideReason | null;
  /** The buyer has changed it since it was hidden. */
  isChanged: boolean;
};
const inGroup = {
  all: isShown,
  low: sql`r.rating <= 2 and ${isShown}`,
  hidden: sql`r.hidden_at is not null and r.name <> ''`,
} satisfies Record<ReviewGroup, SQL>;

const staffRows = (where: SQL, most = 1, skip = 0) => sql`
  select r.id, r.name, r.rating::int, r.text, ${milliseconds(sql`r.written_at`)} as at, v.options, r.reply,
    p.slug, p.name_en as product, o.number as "orderNumber", ${milliseconds(sql`r.hidden_at`)} as "hiddenAt",
    r.hidden_reason as "hiddenReason", r.hidden_at is not null and r.written_at > r.hidden_at as "isChanged"
  from reviews r join variants v on v.id = r.variant_id join products p on p.id = r.product_id
    join orders o on o.id = r.order_id
  where ${where} order by r.written_at desc, r.id limit ${most} offset ${skip}`;

export const listStaffReviews = async (db: Db, group: ReviewGroup, most: number, skip: number) =>
  (await db.execute<StaffReview>(staffRows(inGroup[group], most, skip))).rows;
export const readStaffReview = async (db: Db, id: string) =>
  (await db.execute<StaffReview>(staffRows(sql`r.id = ${id}`))).rows[0] ?? null;

export async function countReviews(db: Db): Promise<Record<ReviewGroup, number>> {
  const { rows } = await db.execute<Record<ReviewGroup, number>>(sql`
    select ${sql.join(
      reviewGroups.map(
        (group) => sql`count(*) filter (where ${inGroup[group]})::int as ${sql.identifier(group)}`,
      ),
      sql`, `,
    )} from reviews r`);
  return rows[0]!;
}

/** Everyone who reads the review sees it. */
export const replyTo = (db: Db, id: string, reply: string | null) =>
  db.update(reviews).set({ reply }).where(eq(reviews.id, id));

export const reviewEmailKey = (id: string) => `review-hidden:${id}`;
/** The buyer is told why, and can change what they wrote. */
export async function hideReview(db: Db, id: string, reason: HideReason, siteUrl: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [one] = await tx
      .update(reviews)
      .set({ hiddenAt: sql`now()`, hiddenReason: reason })
      .where(eq(reviews.id, id))
      .returning({ email: reviews.email });
    const review = one && (await readStaffReview(tx, id));
    if (!review) return;
    const values = {
      product: review.product,
      reason: t(`review.hidden.${reason}`),
      text: review.text ?? '',
      link: `${siteUrl}/orders/${review.orderNumber}/review`,
    };
    await addJob(tx, reviewEmailKey(id), {
      type: 'email',
      content: {
        to: one.email,
        subject: t('reviewEmail.subject', values),
        text: t('reviewEmail.text', values),
      },
    });
  });
}
export const showReview = (db: Db, id: string) =>
  db.update(reviews).set({ hiddenAt: null, hiddenReason: null }).where(eq(reviews.id, id));
