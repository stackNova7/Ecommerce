import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';
import * as schema from './schema.ts';

export type Db = NodePgDatabase<typeof schema>;

/** Opens one connection for one piece of work, then closes it. Hyperdrive makes this cheap online. */
export async function withDb<T>(
  source: { connectionString: string },
  work: (db: Db) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: source.connectionString });
  await client.connect();
  try {
    return await work(drizzle(client, { schema }));
  } finally {
    await client.end();
  }
}
