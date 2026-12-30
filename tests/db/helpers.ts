import { Client } from 'pg';
import { adminUrl } from '../../scripts/database.ts';

const urlFor = (user?: string) => {
  const url = new URL(adminUrl);
  url.pathname = '/zuno_test';
  if (user) url.username = url.password = user;
  return url.toString();
};

export const ownerUrl = urlFor();
/** The limited account the running store uses. */
export const storeUrl = urlFor('zuno_app');

export async function open(url: string) {
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}
