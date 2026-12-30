import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';

/** A connection, or a transaction on one. */
export type Db = NodePgDatabase;

/** Opens one connection for one piece of work, then closes it. Hyperdrive makes this cheap online. */
export async function withDb<T>(
  source: { connectionString: string },
  work: (db: Db) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: source.connectionString });
  await client.connect();
  try {
    return await work(drizzle(client));
  } finally {
    await client.end();
  }
}
