// First-time setup on a laptop: makes a private login secret, the tables and sample products.
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { connect, prepareDatabase } from './database.ts';
import { addSamples } from './samples.ts';

if (!existsSync('.dev.vars')) {
  writeFileSync('.dev.vars', `AUTH_SECRET=${randomBytes(32).toString('base64url')}\n`);
  console.log('Made .dev.vars with a new login secret.');
}
await prepareDatabase();
const { client, db } = await connect();
await addSamples(db);
await client.end();
console.log('Ready. Start the store with: npm run dev');
