import { withDb, type Db } from './db/client.ts';
import { deleteOldCarts } from './db/queries/cart.ts';
import { warnAboutComplaints } from './db/queries/complaints.ts';
import { deleteOldOrders } from './db/queries/orders.ts';
import { deleteOldUpi, remindAboutUpi } from './db/queries/refunds.ts';
import { runJobs } from './services/job-runner.ts';
import { logError } from './services/log.ts';
import { checkDueOrders, followRefunds } from './services/payments.ts';
import { sendStockAlerts } from './services/stock-alerts.ts';
import type { Settings } from './settings.ts';

/** 3 in the morning in India, when few people shop. */
const isNight = (now: Date) => now.getUTCHours() === 21 && now.getUTCMinutes() === 30;

/** Runs every minute. Each run does a few items, to stay inside the free processor time. */
export async function everyMinute(settings: Settings, now: Date) {
  // One connection for everything, because opening it costs more than the work itself.
  await withDb(settings.DB, async (db) => {
    const run = async (name: string, job: (db: Db) => Promise<unknown>) => {
      try {
        await job(db);
      } catch (error) {
        logError(`Timed job failed: ${name}`, error); // The other jobs still run.
      }
    };
    await run('orders that are due', () => checkDueOrders(db, settings));
    await run('waiting work', () => runJobs(db, settings));
    await run('stock alerts', () => sendStockAlerts(db, settings));
    if (now.getUTCMinutes() === 15) {
      await run('refunds', () => followRefunds(db, settings));
      await run('missing UPI IDs', remindAboutUpi);
      await run('complaints', () => warnAboutComplaints(db, settings.SITE_URL));
    }
    if (isNight(now)) {
      await run('old carts', deleteOldCarts);
      await run('old orders', deleteOldOrders);
      await run('old UPI IDs', deleteOldUpi);
    }
  });
}
