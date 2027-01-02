import { desc, eq, sql } from 'drizzle-orm';
import { changesBetween, type About, type Change, type LogAction, type LogKind } from '../../domain/log.ts';
import type { Db } from '../client.ts';
import { auditLog, users } from '../schema.ts';

export type Pair = { before: About | null; after: About | null };

/** Part of the change itself: both are saved, or neither. Saving without changing anything is no change. */
export async function note(tx: Db, staffId: string, kind: LogKind, pairs: Pair[]) {
  const entries = pairs.flatMap(({ before, after }) => {
    const changes = changesBetween(before?.facts ?? {}, after?.facts ?? {});
    const action: LogAction = !before ? 'added' : !after ? 'removed' : 'changed';
    const name = (after ?? before)?.name ?? '';
    return changes.length ? [{ userId: staffId, kind, action, name, changes }] : [];
  });
  if (entries.length) await tx.insert(auditLog).values(entries);
}

/** Does `work` and keeps what it changed. `read` looks at the same thing before and after. */
export async function logged<T>(
  db: Db,
  staffId: string,
  kind: LogKind,
  read: (tx: Db, id: string) => Promise<About | null>,
  /** Empty for something new. */
  id: string | null,
  work: (tx: Db) => Promise<T>,
  /** What was saved, or null when `work` refused. */
  savedId: (result: T) => string | null,
): Promise<T> {
  return db.transaction(async (tx) => {
    const before = id ? await read(tx, id) : null;
    const result = await work(tx);
    const saved = savedId(result);
    if (saved) await note(tx, staffId, kind, [{ before, after: await read(tx, saved) }]);
    return result;
  });
}

/** For what there is only one of, such as the rules for cash. */
export const loggedOnly = (
  db: Db,
  staffId: string,
  kind: LogKind,
  read: (tx: Db) => Promise<About>,
  work: (tx: Db) => Promise<void>,
) => logged(db, staffId, kind, read, kind, work, () => kind);

export type LogEntry = {
  id: string;
  kind: LogKind;
  action: LogAction;
  name: string;
  changes: Change[];
  /** In milliseconds. */
  at: number;
  /** Null when the account is gone. */
  by: string | null;
};

export async function listLog(db: Db, kind: LogKind | null, most: number, skip: number): Promise<LogEntry[]> {
  return db
    .select({
      id: auditLog.id,
      kind: auditLog.kind,
      action: auditLog.action,
      name: auditLog.name,
      changes: auditLog.changes,
      at: sql<number>`(extract(epoch from ${auditLog.createdAt}) * 1000)::float8`,
      by: users.email,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.userId))
    .where(kind ? eq(auditLog.kind, kind) : undefined)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(most)
    .offset(skip);
}
