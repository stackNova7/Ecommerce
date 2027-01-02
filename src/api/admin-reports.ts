import { Hono } from 'hono';
import { withDb } from '../db/client.ts';
import { isWaiting, tryAgain } from '../db/queries/reports.ts';
import { runJobs } from '../services/job-runner.ts';
import { staffOnly } from './admin.ts';
import { problem } from './errors.ts';
import { idOf } from './input.ts';
import type { ApiEnv } from './types.ts';

export const adminReports = new Hono<ApiEnv>();

/** Work the store has given up on: does it once more now, and then as often as before. */
adminReports.post('/jobs/:id/again', staffOnly('owner'), (c) =>
  withDb(c.env.DB, async (db) => {
    const wanted = idOf(c);
    const key = wanted && (await tryAgain(db, wanted));
    if (!key) return problem(c, 404, 'notFound');
    await runJobs(db, c.env, key);
    return c.json({ worked: !(await isWaiting(db, wanted)) });
  }),
);
