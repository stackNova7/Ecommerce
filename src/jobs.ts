import { withDb, type Db } from './db/client.ts';
import { deleteOldCarts } from './db/queries/cart.ts';
import { logError } from './services/log.ts';
import { sendStockAlerts } from './services/stock-alerts.ts';
import type { Settings } from './settings.ts';

/** 3 in the morning in India, when few people shop. */
const isNight = (now: Date) => now.getUTCHours() === 21 && now.getUTCMinutes() === 30;

/** Runs every minute. Each run does a few items, to stay inside the free processor time. */
export async function everyMinute(settings: Settings, now: Date) {
  const run = async (name: string, job: (db: Db) => Promise<unknown>) => {
    try {
      await withDb(settings.DB, job);
    } catch (error) {
      logError(`Timed job failed: ${name}`, error); // The other jobs still run.
    }
  };
  await run('stock alerts', (db) => sendStockAlerts(db, settings));
  if (isNight(now)) await run('old carts', deleteOldCarts);
}
