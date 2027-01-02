import { sql, type SQL } from 'drizzle-orm';
import type { ComplaintStatus, ComplaintTopic } from '../../domain/complaint.ts';
import type { OrderStatus } from '../../domain/order.ts';
import type { Db } from '../client.ts';

/* Everyone who has ordered. A guest and an account with the same email are one customer. */

export type Customer = {
  /** Of the newest order. It stands for the customer in addresses, which must not show an email. */
  orderNumber: string;
  email: string;
  name: string;
  phone: string;
  city: string;
  hasAccount: boolean;
  orders: number;
  /** What they paid and did not get back. */
  spentPaise: number;
  cancelled: number;
  /** Parcels that nobody accepted. */
  cameBack: number;
  /** In milliseconds. */
  firstAt: number;
  lastAt: number;
};
export const customerSorts = ['newest', 'spent'] as const;
export type CustomerSort = (typeof customerSorts)[number];

/** An order counts from the moment it was confirmed, which is when it got its invoice. */
const customers = (where: SQL) => sql`
  select (array_agg(o.number order by o.created_at desc))[1] as "orderNumber", o.email,
    (array_agg(o.address->>'name' order by o.created_at desc))[1] as name,
    (array_agg(o.address->>'phone' order by o.created_at desc))[1] as phone,
    (array_agg(o.address->>'city' order by o.created_at desc))[1] as city,
    exists (select from users u where u.email = o.email and u.email_verified) as "hasAccount",
    count(*)::int as orders,
    (coalesce(sum(o.total_paise) filter (where o.status not in ('cancelled', 'came_back')), 0)
      - coalesce(sum(r.paise) filter (where o.status not in ('cancelled', 'came_back')), 0))::float8 as "spentPaise",
    count(*) filter (where o.status = 'cancelled')::int as cancelled,
    count(*) filter (where o.status = 'came_back')::int as "cameBack",
    (extract(epoch from min(o.created_at)) * 1000)::float8 as "firstAt",
    (extract(epoch from max(o.created_at)) * 1000)::float8 as "lastAt"
  from orders o
  left join lateral (
    select sum(amount_paise) as paise from refunds where order_id = o.id and reason = 'returned') r on true
  where exists (select from invoices i where i.order_id = o.id) and ${where}
  group by o.email`;

const escaped = (words: string) => `%${words.replace(/[\\%_]/g, '\\$&')}%`;

export async function listCustomers(
  db: Db,
  { words, sort }: { words: string; sort: CustomerSort },
  most: number,
  skip: number,
): Promise<Customer[]> {
  const digits = words.replace(/\D/g, '');
  // Any of their orders may have the name or number that is looked for.
  const found = words
    ? sql`o.email in (select email from orders where email ilike ${escaped(words)}
        or address->>'name' ilike ${escaped(words)}
        ${digits.length >= 4 ? sql`or address->>'phone' like ${escaped(digits.slice(-10))}` : sql``})`
    : sql`true`;
  const order = sort === 'spent' ? sql`"spentPaise" desc, "lastAt" desc` : sql`"lastAt" desc`;
  const { rows } = await db.execute<Customer>(sql`
    ${customers(found)} order by ${order}, o.email limit ${most} offset ${skip}`);
  return rows;
}

export type CustomerPage = {
  customer: Customer;
  orders: { number: string; status: OrderStatus; totalPaise: number; at: number; backPaise: number }[];
  complaints: { number: string; topic: ComplaintTopic; status: ComplaintStatus; at: number }[];
  reviews: { slug: string; product: string; rating: number; text: string | null; at: number }[];
};

/** The customer who placed this order. */
export async function readCustomer(db: Db, orderNumber: string): Promise<CustomerPage | null> {
  const owner = sql`(select email from orders where number = ${orderNumber})`;
  const [customer] = (await db.execute<Customer>(customers(sql`o.email = ${owner}`))).rows;
  if (!customer) return null;
  const at = (column: string) => sql.raw(`(extract(epoch from ${column}) * 1000)::float8 as at`);
  const orders = await db.execute<CustomerPage['orders'][number]>(sql`
    select o.number, o.status, o.total_paise as "totalPaise", ${at('o.created_at')},
      (select coalesce(sum(amount_paise), 0)::int from refunds r where r.order_id = o.id) as "backPaise"
    from orders o where o.email = ${customer.email} and exists (select from invoices i where i.order_id = o.id)
    order by o.created_at desc limit 200`);
  const complaints = await db.execute<CustomerPage['complaints'][number]>(sql`
    select number, topic, status, ${at('created_at')} from complaints
    where email = ${customer.email} order by created_at desc limit 50`);
  const reviews = await db.execute<CustomerPage['reviews'][number]>(sql`
    select p.slug, p.name_en as product, r.rating::int, r.text, ${at('r.written_at')}
    from reviews r join products p on p.id = r.product_id
    where r.email = ${customer.email} and r.name <> '' order by r.written_at desc limit 50`);
  return { customer, orders: orders.rows, complaints: complaints.rows, reviews: reviews.rows };
}
