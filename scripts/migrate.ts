import { prepareDatabase } from './database.ts';

await prepareDatabase();
console.log('Database tables are up to date.');
