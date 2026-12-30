import { readFile } from 'node:fs/promises';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';
import * as schema from '../src/db/schema.ts';

/** The owner's connection: it can change tables. The store itself never uses it. */
export const adminUrl = process.env.DATABASE_URL ?? 'postgres://zuno:zuno@127.0.0.1:5433/zuno';

export const isLaptop = (url: string) => ['localhost', '127.0.0.1'].includes(new URL(url).hostname);

export async function connect(url = adminUrl) {
  const client = new Client({ connectionString: url });
  await client.connect();
  return { client, db: drizzle(client, { schema }) };
}

export async function prepareDatabase(url = adminUrl) {
  const { client, db } = await connect(url);
  try {
    await migrate(db, { migrationsFolder: 'src/db/migrations' });
    await client.query(await readFile('src/db/secure.sql', 'utf8'));
    // On the laptop the password is public. Online, the owner sets a real one by hand.
    if (isLaptop(url)) await client.query(`alter role zuno_app login password 'zuno_app'`);
  } finally {
    await client.end();
  }
}

/** Makes an empty database next to the normal one, for tests. Laptop only. */
export async function recreateDatabase(name: string) {
  if (!isLaptop(adminUrl)) throw new Error('Test databases are only made on this computer.');
  if (!/^zuno_[a-z]+$/.test(name)) throw new Error(`Not a test database name: ${name}`);
  const { client } = await connect();
  try {
    await client.query(`drop database if exists ${name} with (force)`);
    await client.query(`create database ${name}`);
  } finally {
    await client.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}
