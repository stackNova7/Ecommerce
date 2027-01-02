import type { Context } from 'hono';
import { withDb } from '../db/client.ts';
import { runJobs } from '../services/job-runner.ts';
import { logError } from '../services/log.ts';
import type { ApiEnv } from './types.ts';

/** Sends waiting emails with these keys after answering. If that fails, the timed job tries again. */
export function sendNow(c: Context<ApiEnv>, ...keys: string[]) {
  const work = withDb(c.env.DB, async (db) => {
    for (const key of keys) await runJobs(db, c.env, key);
  });
  c.executionCtx.waitUntil(work.catch((error) => logError('Email not sent yet', error)));
}
