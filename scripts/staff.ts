import { connect } from './database.ts';
import { makeStaff } from './people.ts';

const [email, role = 'owner'] = process.argv.slice(2);
if (!email?.includes('@') || !['owner', 'packer', 'support'].includes(role)) {
  console.error('Usage: npm run staff -- name@example.com [owner|packer|support]');
  process.exit(1);
}
const { client, db } = await connect();
await makeStaff(db, email, role as 'owner' | 'packer' | 'support');
await client.end();
console.log(`${email} can now sign in as ${role}.`);
