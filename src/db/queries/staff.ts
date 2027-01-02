import { and, eq, ne, sql } from 'drizzle-orm';
import type { StaffRole } from '../../auth/viewer.ts';
import type { About } from '../../domain/log.ts';
import type { StaffInput } from '../../domain/staff.ts';
import { t } from '../../i18n/index.ts';
import type { Db } from '../client.ts';
import { staffRoles, users } from '../schema.ts';
import { logged } from './audit.ts';
import { addJob } from './jobs.ts';

export type StaffMember = {
  id: string;
  email: string;
  role: StaffRole;
  /** In milliseconds. */
  since: number;
  lastSeen: number | null;
};

export async function listStaff(db: Db): Promise<StaffMember[]> {
  const { rows } = await db.execute<StaffMember>(sql`
    select u.id, u.email, s.role, (extract(epoch from s.created_at) * 1000)::float8 as since,
      (select (extract(epoch from max(created_at)) * 1000)::float8 from sessions where user_id = u.id) as "lastSeen"
    from staff_roles s join users u on u.id = s.user_id
    order by array_position(array['owner', 'support', 'packer'], s.role), u.email`);
  return rows;
}

const about = async (db: Db, id: string): Promise<About | null> => {
  const [member] = await db
    .select({ name: users.email, role: staffRoles.role })
    .from(staffRoles)
    .innerJoin(users, eq(users.id, staffRoles.userId))
    .where(eq(staffRoles.userId, id));
  return member ? { name: member.name, facts: { role: member.role } } : null;
};

export type StaffResult = 'saved' | 'self' | 'refused';

/**
 * One change at a time, by someone who is still an owner then. Nobody changes their own role, so
 * there is always at least one owner.
 */
async function change(db: Db, by: string, id: string, work: (tx: Db) => Promise<void>): Promise<StaffResult> {
  if (by === id) return 'self';
  return logged(
    db,
    by,
    'staff',
    about,
    id,
    async (tx): Promise<StaffResult> => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('staff'))`);
      const [owner] = await tx
        .select({ id: staffRoles.userId })
        .from(staffRoles)
        .where(and(eq(staffRoles.userId, by), eq(staffRoles.role, 'owner')));
      if (!owner) return 'refused';
      await work(tx);
      return 'saved';
    },
    (result) => (result === 'saved' ? id : null),
  );
}

export const staffEmailKey = (id: string, role: StaffRole) => `staff:${id}:${role}`;

/** Adds someone or gives them another role. They sign in with a code, like a customer. */
export async function saveStaff(db: Db, by: string, { email, role }: StaffInput, link: string) {
  await db.insert(users).values({ email }).onConflictDoNothing();
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  const result = await change(db, by, user!.id, async (tx) => {
    const saved = await tx
      .insert(staffRoles)
      .values({ userId: user!.id, role })
      .onConflictDoUpdate({ target: staffRoles.userId, set: { role }, setWhere: ne(staffRoles.role, role) });
    if (!saved.rowCount) return;
    const values = { role: t(`staff.role.${role}`), may: t(`staff.may.${role}`), link };
    await addJob(tx, staffEmailKey(user!.id, role), {
      type: 'email',
      content: { to: email, subject: t('staffEmail.subject', values), text: t('staffEmail.text', values) },
    });
  });
  return { id: user!.id, result };
}

/** They stay a customer. Every request reads the role again, so this works at once. */
export const removeStaff = (db: Db, by: string, id: string) =>
  change(db, by, id, async (tx) => void (await tx.delete(staffRoles).where(eq(staffRoles.userId, id))));
