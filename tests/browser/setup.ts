import { browserDatabase } from './helpers.ts';
import { connect } from '../../scripts/database.ts';

/** Lets the tests run many times in an hour against the same store without meeting the login limits. */
export default async function setup() {
  const { client } = await connect(browserDatabase());
  await client.query('truncate rate_limits');
  await client.end();
}
