import { connect, prepareDatabase, recreateDatabase } from '../../scripts/database.ts';
import { addSamples } from '../../scripts/samples.ts';

/** Makes a fresh database with the sample shop, separate from the one used for building. */
export default async function setup() {
  const url = await recreateDatabase('zuno_test');
  await prepareDatabase(url);
  await prepareDatabase(url); // A second run must change nothing and fail nothing.
  const { client, db } = await connect(url);
  await addSamples(db);
  await client.end();
}
