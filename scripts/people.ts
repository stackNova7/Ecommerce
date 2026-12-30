import { eq } from 'drizzle-orm';
import { staffRoles, users } from '../src/db/schema.ts';
import type { connect } from './database.ts';

type Db = Awaited<ReturnType<typeof connect>>['db'];

export async function makeStaff(db: Db, email: string, role: 'owner' | 'packer' | 'support') {
  const address = email.trim().toLowerCase();
  await db.insert(users).values({ email: address }).onConflictDoNothing();
  const [user] = await db.select().from(users).where(eq(users.email, address));
  await db
    .insert(staffRoles)
    .values({ userId: user!.id, role })
    .onConflictDoUpdate({ target: staffRoles.userId, set: { role } });
}
