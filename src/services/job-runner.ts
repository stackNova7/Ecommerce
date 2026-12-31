import type { Db } from '../db/client.ts';
import { failJob, finishJob, mostTries, takeJobs, tellOwners, type TakenJob } from '../db/queries/jobs.ts';
import { t } from '../i18n/index.ts';
import type { Settings } from '../settings.ts';
import { sendCashEmail } from './cash.ts';
import { sendEmail } from './email.ts';
import { logError } from './log.ts';
import { processNotification, sendRefund } from './payments.ts';

function work(db: Db, settings: Settings, job: TakenJob): Promise<unknown> {
  switch (job.type) {
    case 'email':
      return sendEmail(settings, db, job.content);
    case 'refund':
      return sendRefund(db, settings, job.content.refundId);
    case 'payment_event':
      return processNotification(db, job.content.eventId);
    case 'cash_email':
      return sendCashEmail(db, settings, job.content.orderId, job.content.isReminder);
  }
}

/** Does waiting work, or only the job with this key. A job that fails waits longer each time. */
export async function runJobs(db: Db, settings: Settings, key?: string): Promise<void> {
  for (const job of await takeJobs(db, key ? 1 : 5, key)) {
    try {
      await work(db, settings, job);
      await finishJob(db, job.id);
    } catch (error) {
      logError(`Job failed: ${job.type}, try ${job.attempts}`, error);
      const message = error instanceof Error ? error.message : 'Unknown error';
      // Database errors quote the values of the query, and those can be personal.
      await failJob(db, job.id, error instanceof Error && error.cause ? 'Database error' : message);
      if (job.attempts >= mostTries && job.type !== 'email' && job.type !== 'cash_email') {
        const text = t('owner.jobText', { what: t(`owner.job.${job.type}`), key: job.key });
        await tellOwners(db, `gave-up:${job.id}`, t('owner.jobSubject'), text);
      }
    }
  }
}
