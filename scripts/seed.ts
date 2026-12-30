import { connect } from './database.ts';
import { addSamples } from './samples.ts';

const { client, db } = await connect();
const added = await addSamples(db);
await client.end();
console.log(added ? 'Sample products added.' : 'Products are already there. Nothing changed.');
