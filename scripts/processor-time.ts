// Measures the processor time the built store needs for each page. Cloudflare's free plan allows
// 10 ms for each request, and waiting for the database does not count, there or here.
//
//   npx astro build --mode laptop && node scripts/processor-time.ts [requests per page] [paths]
//
// It counts the whole server program, so it also includes receiving and answering the request,
// shown on its own as the first line. The test site gives the figure that decides.
import { execFile } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Miniflare } from 'miniflare';

const requests = Number(process.argv[2] ?? 200);
const chosen = process.argv.slice(3);
const paths = chosen.length ? chosen : ['/api/nothing', '/', '/p/steel-bottle-1-litre', '/login'];
const run = promisify(execFile);

/** Processor milliseconds used so far by each server program on this computer. */
async function processorTimes(): Promise<Map<string, number>> {
  const windows = process.platform === 'win32';
  const { stdout } = windows
    ? await run('powershell', [
        '-NoProfile',
        '-Command',
        'Get-Process workerd -ErrorAction SilentlyContinue | % { "$($_.Id) $($_.TotalProcessorTime.TotalMilliseconds)" }; exit 0',
      ])
    : await run('sh', [
        '-c',
        'for p in $(pgrep -x workerd); do echo "$p $(cut -d" " -f14,15 /proc/$p/stat)"; done',
      ]);
  return new Map(
    stdout
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [id, ...parts] = line.trim().split(/\s+/);
        const sum = parts.reduce((total, part) => total + Number(part), 0);
        return [id!, windows ? sum : sum * 10];
      }),
  );
}

const root = resolve('.cloudflare/output/v1/workers/default');
const config = JSON.parse(readFileSync(`${root}/worker.config.json`, 'utf8'));
config.env.AUTH_SECRET = { type: 'text', value: 'used-only-to-measure-0123456789-0123456789' };
config.env.ASSETS = { type: 'text', value: 'Static files are not measured.' };
config.manifest = {
  mainModule: 'entry.mjs',
  modulesRoot: `${root}/bundle`,
  modules: Object.fromEntries(
    globSync('**/*.mjs', { cwd: `${root}/bundle` }).map((file) => [
      file.replaceAll('\\', '/'),
      { type: 'esm', contents: readFileSync(`${root}/bundle/${file}`, 'utf8') },
    ]),
  ),
};

async function measure(title: string, env: object) {
  const others = await processorTimes();
  const server = new Miniflare({ logRequests: false, workers: [{ config: { ...config, env } }] });
  const base = await server.ready;
  const own = [...(await processorTimes()).keys()].find((id) => !others.has(id));
  if (!own) throw new Error('The server program was not found.');

  const load = async (path: string, times: number) => {
    for (let i = 0; i < times; i++) {
      const response = await fetch(new URL(path, base), { redirect: 'manual' });
      await response.arrayBuffer();
      if (response.status >= 500) throw new Error(`${path} answered ${response.status}`);
    }
  };

  console.log(title);
  for (const path of paths) {
    await load(path, 80); // Warm up, as a busy store would be.
    const before = (await processorTimes()).get(own)!;
    await load(path, requests);
    const used = (await processorTimes()).get(own)! - before;
    console.log(`${(used / requests).toFixed(1).padStart(7)} ms  ${path}`);
  }
  await server.dispose();
}

const { RELEASE, ...withoutRelease } = config.env;
await measure('As visitors get it, with catalogue pages kept for a minute:', { RELEASE, ...withoutRelease });
await measure('With every page built afresh:', withoutRelease);
