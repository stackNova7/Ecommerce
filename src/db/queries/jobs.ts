import { eq, sql } from 'drizzle-orm';
import type { StaffRole } from '../../auth/viewer.ts';
import type { ReturnStatus } from '../../domain/returns.ts';
import type { Db } from '../client.ts';
import { jobs } from '../schema.ts';

export type EmailJob = { to: string; subject: string; text: string };
export type Job =
  | { type: 'email'; content: EmailJob }
  | { type: 'refund'; content: { refundId: string } }
  | { type: 'payment_event'; content: { eventId: string } }
  | { type: 'cash_email'; content: { orderId: string; isReminder: boolean } }
  | { type: 'confirmation_email'; content: { orderId: string; isPaidLater: boolean } }
  | { type: 'sent_email'; content: { orderId: string } }
  | { type: 'cancelled_email'; content: { orderId: string } }
  | { type: 'return_email'; content: { returnId: string; status: ReturnStatus } }
  | { type: 'complaint_email'; content: { complaintId: string; messageId: string } };
export type TakenJob = Job & { id: string; key: string; attempts: number };

/** Minutes to wait after each try that fails. After the last one the job stays for the owner. */
const waits = [1, 2, 5, 15, 60, 180, 360, 720];
export const mostTries = waits.length;

/** Part of the change that calls for it: both are saved, or neither. */
export async function addJob(tx: Db, key: string, job: Job) {
  await tx
    .insert(jobs)
    .values({ key, ...job })
    .onConflictDoNothing({ target: jobs.key });
}

/** One email to each staff member with one of these roles. */
export async function tellStaff(
  tx: Db,
  roles: readonly StaffRole[],
  key: string,
  subject: string,
  text: string,
) {
  const { rows } = await tx.execute<{ email: string }>(sql`
    select u.email from staff_roles s join users u on u.id = s.user_id
    where s.role = any(${sql.param([...roles])}::text[])`);
  for (const { email } of rows) {
    await addJob(tx, `${key}:${email}`, { type: 'email', content: { to: email, subject, text } });
  }
}

export const tellOwners = (tx: Db, key: string, subject: string, text: string) =>
  tellStaff(tx, ['owner'], key, subject, text);

/** Takes work that is due. If this run dies half way, the job simply comes up again later. */
export async function takeJobs(db: Db, most: number, key?: string): Promise<TakenJob[]> {
  const { rows } = await db.execute<TakenJob>(sql`
    update jobs set attempts = attempts + 1,
      run_at = now() + make_interval(mins => (${sql.param(waits)}::int[])[attempts + 1])
    where id in (
      select id from jobs
      where run_at <= now() and attempts < ${mostTries} and (${key ?? null}::text is null or key = ${key ?? null})
      order by run_at limit ${most} for update skip locked)
    returning id, key, type, content, attempts::int`);
  return rows;
}

export const finishJob = (db: Db, id: string) => db.delete(jobs).where(eq(jobs.id, id));

export const failJob = (db: Db, id: string, lastError: string) =>
  db
    .update(jobs)
    .set({ lastError: lastError.slice(0, 300) })
    .where(eq(jobs.id, id));
