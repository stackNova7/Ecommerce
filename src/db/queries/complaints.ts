import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
  acknowledgeBy,
  complaintGroups,
  complaintNumber,
  resolveAgainBy,
  resolveBy,
  type ComplaintGroup,
  type ComplaintInput,
  type ComplaintStatus,
  type ComplaintTopic,
} from '../../domain/complaint.ts';
import { exactTime, fullDate } from '../../domain/dates.ts';
import { t } from '../../i18n/index.ts';
import type { Db } from '../client.ts';
import { complaintMessages, complaints } from '../schema.ts';
import { addJob, tellStaff } from './jobs.ts';

const milliseconds = (time: SQL) => sql`(extract(epoch from ${time}) * 1000)::float8`;

/* Reading */

export type ComplaintMessage = {
  id: string;
  text: string;
  isStaff: boolean;
  at: number;
  /** The email of the staff member. Only staff see it. */
  by: string | null;
};
export type Complaint = {
  id: string;
  number: string;
  email: string;
  topic: ComplaintTopic;
  status: ComplaintStatus;
  orderNumber: string | null;
  /** In milliseconds, like the other times. */
  sentAt: number;
  acknowledgeBy: number;
  acknowledgedAt: number | null;
  resolveBy: number;
  solvedAt: number | null;
  messages: ComplaintMessage[];
};

const columns = sql`c.id, c.number, c.email, c.topic, c.status, o.number as "orderNumber",
  ${milliseconds(sql`c.created_at`)} as "sentAt",
  ${milliseconds(sql`c.acknowledge_by`)} as "acknowledgeBy",
  ${milliseconds(sql`c.acknowledged_at`)} as "acknowledgedAt",
  ${milliseconds(sql`c.resolve_by`)} as "resolveBy",
  ${milliseconds(sql`c.solved_at`)} as "solvedAt"`;

export async function readComplaint(db: Db, where: { id: string } | { number: string }) {
  if ('number' in where && !complaintNumber.test(where.number)) return null;
  const { rows } = await db.execute<Complaint>(sql`
    select ${columns}, (select json_agg(json_build_object('id', m.id, 'text', m.text, 'isStaff', m.is_staff,
        'at', ${milliseconds(sql`m.created_at`)}, 'by', case when m.is_staff then u.email end) order by m.created_at, m.id)
      from complaint_messages m left join users u on u.id = m.user_id where m.complaint_id = c.id) as messages
    from complaints c left join orders o on o.id = c.order_id
    where ${'id' in where ? sql`c.id = ${where.id}` : sql`c.number = ${where.number}`}`);
  return rows[0] ?? null;
}

type Person = { id: string; email: string };
/** Null when it is somebody else's. Staff are not named to the customer. */
export async function readMyComplaint(db: Db, person: Person, number: string): Promise<Complaint | null> {
  const one = await readComplaint(db, { number });
  if (!one || one.email !== person.email) return null;
  return { ...one, messages: one.messages.map((message) => ({ ...message, by: null })) };
}

export type ComplaintRow = Omit<Complaint, 'messages'> & {
  isAnswered: boolean;
  /** How it begins. */
  text: string;
};
const isAnswered = sql`(select m.is_staff from complaint_messages m where m.complaint_id = c.id
  order by m.created_at desc, m.id desc limit 1)`;
const rowsOf = (where: SQL, order: SQL, most: number) => sql`
  select ${columns}, ${isAnswered} as "isAnswered", (select left(m.text, 200) from complaint_messages m
    where m.complaint_id = c.id order by m.created_at, m.id limit 1) as text
  from complaints c left join orders o on o.id = c.order_id
  where ${where} order by ${order} limit ${most}`;

export const listMyComplaints = async (db: Db, { email }: Person) =>
  (await db.execute<ComplaintRow>(rowsOf(sql`c.email = ${email}`, sql`c.created_at desc`, 30))).rows;

const inGroup = {
  to_answer: sql`c.status = 'open' and not ${isAnswered}`,
  answered: sql`c.status = 'open' and ${isAnswered}`,
  solved: sql`c.status = 'solved'`,
} satisfies Record<ComplaintGroup, SQL>;

/** What the law wants first comes first. */
export const listComplaints = async (db: Db, group: ComplaintGroup) =>
  (
    await db.execute<ComplaintRow>(
      rowsOf(
        inGroup[group],
        group === 'solved'
          ? sql`c.solved_at desc`
          : sql`case when c.acknowledged_at is null then c.acknowledge_by else c.resolve_by end`,
        100,
      ),
    )
  ).rows;

export async function countComplaints(db: Db): Promise<Record<ComplaintGroup, number>> {
  const { rows } = await db.execute<Record<ComplaintGroup, number>>(sql`
    select ${sql.join(
      complaintGroups.map(
        (group) => sql`count(*) filter (where ${inGroup[group]})::int as ${sql.identifier(group)}`,
      ),
      sql`, `,
    )} from complaints c`);
  return rows[0]!;
}

/* Writing */

/** The name of the work, so that the email can go out at once. */
export const complaintEmailKey = (messageId: string) => `complaint:${messageId}`;
const adminLink = (siteUrl: string, number: string) => `${siteUrl}/admin/complaints/${number}`;
const desk = ['owner', 'support'] as const;

/** One person's complaints are saved one after the other, so pressing twice gives one. */
const lockPerson = (tx: Db, { id }: Person) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`complaint:${id}`}))`);

export async function makeComplaint(
  db: Db,
  person: Person,
  { topic, text, orderId }: Pick<ComplaintInput, 'topic' | 'text'> & { orderId: string | null },
  siteUrl: string,
  now = Date.now(),
): Promise<{ number: string; messageId: string; isNew: boolean }> {
  return db.transaction(async (tx) => {
    await lockPerson(tx, person);
    const same = await tx.execute<{ number: string; messageId: string }>(sql`
      select c.number, m.id as "messageId" from complaints c join complaint_messages m on m.complaint_id = c.id
      where c.email = ${person.email} and m.text = ${text} and c.created_at > now() - interval '10 minutes'
        and c.topic = ${topic} and c.order_id is not distinct from ${orderId}::uuid limit 1`);
    if (same.rows[0]) return { ...same.rows[0], isNew: false };
    const [one] = await tx
      .insert(complaints)
      .values({
        userId: person.id,
        email: person.email,
        orderId,
        topic,
        createdAt: new Date(now),
        acknowledgeBy: new Date(acknowledgeBy(now)),
        resolveBy: new Date(resolveBy(now)),
      })
      .returning();
    const messageId = await write(tx, one!.id, person.id, text, false);
    const values = {
      number: one!.number,
      topic: t(`complaint.topic.${topic}`),
      text,
      date: exactTime(one!.acknowledgeBy.getTime()),
      link: adminLink(siteUrl, one!.number),
    };
    const [subject, body] = [t('owner.complaintSubject', values), t('owner.complaintText', values)];
    await tellStaff(tx, desk, `complaint-new:${one!.id}`, subject, body);
    return { number: one!.number, messageId, isNew: true };
  });
}

async function write(tx: Db, complaintId: string, userId: string, text: string, isStaff: boolean) {
  const [message] = await tx
    .insert(complaintMessages)
    // Two messages in one step would otherwise have the same time.
    .values({ complaintId, userId, text, isStaff, createdAt: sql`clock_timestamp()` })
    .returning({ id: complaintMessages.id });
  // The copy of the first message, and every answer. The customer's later words are not sent back.
  const isFirst = (await tx.$count(complaintMessages, eq(complaintMessages.complaintId, complaintId))) === 1;
  if (isStaff || isFirst) {
    await addJob(tx, complaintEmailKey(message!.id), {
      type: 'complaint_email',
      content: { complaintId, messageId: message!.id },
    });
  }
  return message!.id;
}

/** Does `work` while nobody else writes. Null when there is a message that the writer has not seen. */
const withComplaint = <T>(
  db: Db,
  id: string,
  seen: number,
  work: (tx: Db, one: typeof complaints.$inferSelect) => Promise<T>,
): Promise<T | null> =>
  db.transaction(async (tx) => {
    const [one] = await tx.select().from(complaints).where(eq(complaints.id, id)).for('update');
    const count = await tx.$count(complaintMessages, eq(complaintMessages.complaintId, id));
    return one && count === seen ? work(tx, one) : null;
  });

/** The customer adds something. That opens a solved complaint again. */
export const writeAgain = (
  db: Db,
  person: Person,
  id: string,
  input: { text: string; seen: number },
  siteUrl: string,
  now = Date.now(),
) =>
  withComplaint(db, id, input.seen, async (tx, one) => {
    const messageId = await write(tx, id, person.id, input.text, false);
    if (one.status === 'solved') {
      await tx
        .update(complaints)
        .set({
          status: 'open',
          solvedAt: null,
          warnedAt: null,
          resolveBy: new Date(resolveAgainBy(one.resolveBy.getTime(), now)),
        })
        .where(eq(complaints.id, id));
    }
    const values = { number: one.number, text: input.text, link: adminLink(siteUrl, one.number) };
    const [subject, body] = [t('owner.complaintAgainSubject', values), t('owner.complaintAgainText', values)];
    await tellStaff(tx, desk, `complaint-again:${messageId}`, subject, body);
    return messageId;
  });

/** The store answers. The first answer also says that the store has the complaint. */
export const answerComplaint = (
  db: Db,
  id: string,
  input: { text: string; seen: number; isLast: boolean },
  userId: string,
) =>
  withComplaint(db, id, input.seen, async (tx) => {
    const messageId = await write(tx, id, userId, input.text, true);
    await tx
      .update(complaints)
      .set({
        acknowledgedAt: sql`coalesce(${complaints.acknowledgedAt}, now())`,
        ...(input.isLast ? { status: 'solved' as const, solvedAt: sql`now()` } : {}),
      })
      .where(eq(complaints.id, id));
    return messageId;
  });

/* When time runs out */

/** One email a day before the first answer is due, and one three days before the complaint is. */
export async function warnAboutComplaints(db: Db, siteUrl: string): Promise<void> {
  await db.transaction(async (tx) => {
    const isSilent = and(
      isNull(complaints.acknowledgedAt),
      isNull(complaints.warnedAt),
      sql`${complaints.acknowledgeBy} < now() + interval '1 day'`,
    );
    const isDue = and(
      sql`${complaints.resolveBy} < now() + interval '3 days'`,
      sql`coalesce(${complaints.warnedAt}, '-infinity') < ${complaints.resolveBy} - interval '3 days'`,
    );
    const late = await tx
      .update(complaints)
      .set({ warnedAt: sql`now()` })
      .where(and(eq(complaints.status, 'open'), or(isSilent, isDue)))
      .returning();
    for (const one of late) {
      const isFirst = !one.acknowledgedAt;
      const values = {
        number: one.number,
        date: isFirst ? exactTime(one.acknowledgeBy.getTime()) : fullDate(one.resolveBy.getTime()),
        link: adminLink(siteUrl, one.number),
      };
      const key = isFirst ? 'owner.complaintLate' : 'owner.complaintDue';
      const [subject, body] = [t(`${key}Subject`, values), t(`${key}Text`, values)];
      await tellStaff(tx, desk, `${key}:${one.id}:${one.resolveBy.getTime()}`, subject, body);
    }
  });
}
