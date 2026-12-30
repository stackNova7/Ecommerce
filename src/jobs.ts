import { withDb } from './db/client.ts';
import { logError } from './services/log.ts';
import { sendStockAlerts } from './services/stock-alerts.ts';
import type { Settings } from './settings.ts';

/** Runs every minute. Each run does a few items, to stay inside the free processor time. */
export async function everyMinute(settings: Settings) {
  try {
    await withDb(settings.DB, (db) => sendStockAlerts(db, settings));
  } catch (error) {
    logError('Timed job failed', error);
  }
}
