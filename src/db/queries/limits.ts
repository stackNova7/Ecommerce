import { sql } from 'drizzle-orm';
import type { Db } from '../client.ts';

/**
 * Counts one use of `key` and says whether it is allowed. Exact, because the database does the
 * counting in one step, even when many requests arrive together.
 */
export async function useLimit(
  db: Db,
  key: string,
  max: number,
  windowMinutes: number,
): Promise<{ allowed: boolean; retryMinutes: number }> {
  const result = await db.execute<{ count: number; wait_seconds: number }>(sql`
    insert into rate_limits as r (key, count, window_start) values (${key}, 1, now())
    on conflict (key) do update set
      count = case when r.window_start < now() - make_interval(mins => ${windowMinutes}) then 1 else r.count + 1 end,
      window_start = case when r.window_start < now() - make_interval(mins => ${windowMinutes}) then now() else r.window_start end
    returning count, extract(epoch from window_start + make_interval(mins => ${windowMinutes}) - now())::int as wait_seconds`);
  const row = result.rows[0]!;
  return { allowed: row.count <= max, retryMinutes: Math.max(1, Math.ceil(row.wait_seconds / 60)) };
}
