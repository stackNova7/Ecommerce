// Builds and starts the store for browser tests, with its own database so nothing else is touched.
import { spawn, spawnSync } from 'node:child_process';
import { connect, prepareDatabase, recreateDatabase } from './database.ts';
import { addSamples } from './samples.ts';

const port = process.env.PORT ?? '4331';
const url = await recreateDatabase('zuno_browser');
await prepareDatabase(url);
const { client, db } = await connect(url);
await addSamples(db);
await client.end();

const store = new URL(url);
store.username = store.password = 'zuno_app';
const env = {
  ...process.env,
  APP_DATABASE_URL: store.toString(),
  SITE_URL: `http://localhost:${port}`,
  AUTH_SECRET: 'used-only-by-browser-tests-0123456789',
  WHATSAPP_NUMBER: '910000000000',
};
const astro = 'node_modules/astro/bin/astro.mjs';
const built = spawnSync(process.execPath, [astro, 'build', '--mode', 'laptop'], { env, stdio: 'inherit' });
if (built.status !== 0) process.exit(built.status ?? 1);
const server = spawn(process.execPath, [astro, 'preview', '--mode', 'laptop', '--port', port], {
  env,
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => server.kill());
server.on('exit', (code) => process.exit(code ?? 0));
