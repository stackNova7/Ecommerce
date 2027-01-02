import { eq } from 'drizzle-orm';
import { withDb, type Db } from '../db/client.ts';
import { staffRoles } from '../db/schema.ts';
import { createLogin, type LoginSettings } from './login.ts';

export type StaffRole = 'owner' | 'packer' | 'support';
export type Viewer = { id: string; email: string; role: StaffRole | null; signedInAt: Date };

type ViewerSettings = LoginSettings & { DB: { connectionString: string } };

const staffHours = 12;

/** Who is making this request, or null when nobody is signed in. */
export async function findViewer(settings: ViewerSettings, headers: Headers): Promise<Viewer | null> {
  // Most visitors are not signed in, so the database is not even opened for them.
  if (!mayBeSignedIn(headers)) return null;
  return withDb(settings.DB, (db) => viewerFrom(db, settings, headers));
}

const mayBeSignedIn = (headers: Headers) => headers.get('cookie')?.includes('zuno.session_token') ?? false;

/** The same, on a connection that is already open. */
export async function viewerFrom(db: Db, settings: LoginSettings, headers: Headers): Promise<Viewer | null> {
  if (!mayBeSignedIn(headers)) return null;
  const session = await createLogin(db, settings).api.getSession({ headers });
  if (!session) return null;
  const [staff] = await db
    .select({ role: staffRoles.role })
    .from(staffRoles)
    .where(eq(staffRoles.userId, session.user.id));
  return {
    id: session.user.id,
    email: session.user.email,
    role: staff?.role ?? null,
    signedInAt: new Date(session.session.createdAt),
  };
}

/** Before money is sent or roles change, so that a screen left open is not enough. */
export const isFresh = (viewer: Viewer, now = Date.now()) => now - viewer.signedInAt.getTime() < 3_600_000;

export type StaffAccess = 'allowed' | 'sign_in' | 'sign_in_again' | 'not_staff';

/** Staff can see customer data, so their sign-in lasts 12 hours instead of 30 days. */
export function staffAccess(viewer: Viewer | null, now = new Date()): StaffAccess {
  if (!viewer) return 'sign_in';
  if (!viewer.role) return 'not_staff';
  return now.getTime() - viewer.signedInAt.getTime() < staffHours * 3_600_000 ? 'allowed' : 'sign_in_again';
}
