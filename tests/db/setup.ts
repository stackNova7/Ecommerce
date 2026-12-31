import { connect, prepareDatabase, recreateDatabase } from '../../scripts/database.ts';
import { addSamples } from '../../scripts/samples.ts';
import { workers } from './workers.ts';

/** Makes fresh databases with the sample shop, one for each worker, so test files can run together. */
export default async function setup() {
  // One after the other, because they share the store's own account.
  for (let worker = 1; worker <= workers; worker++) await prepare(`zuno_test_${worker}`);
}

async function prepare(name: string) {
  const url = await recreateDatabase(name);
  await prepareDatabase(url);
  await prepareDatabase(url); // A second run must change nothing and fail nothing.
  const { client, db } = await connect(url);
  await addSamples(db);
  await client.end();
}
