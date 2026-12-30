import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { optionText, type Options } from '../domain/options.ts';
import { t } from '../i18n/index.ts';
import { sendEmail, type EmailSettings } from './email.ts';
import { logError } from './log.ts';

// Brevo's free plan sends 300 emails a day. Sign-in codes and orders must always get through.
const mostPerDay = 100;
const mostPerRun = 10;

/** Emails people who asked to know when a sold-out version is back. Each request gets one email. */
export async function sendStockAlerts(
  db: Db,
  settings: EmailSettings & { SITE_URL: string },
): Promise<number> {
  const due = await db.execute<{
    id: string;
    email: string;
    name: string;
    slug: string;
    sku: string;
    options: Options;
  }>(sql`
    with room as (
      select greatest(0, ${mostPerDay} - count(*))::int as left_today
      from stock_alerts where sent_at > now() - interval '24 hours'
    ), due as (
      select a.id, a.email, p.name_en as name, p.slug, v.sku, v.options
      from stock_alerts a
      join variants v on v.id = a.variant_id and v.is_active
      join products p on p.id = v.product_id and p.status = 'live'
      join stock s on s.variant_id = v.id and s.on_hand > s.reserved
      where a.sent_at is null and a.tries < 3
      order by a.created_at
      limit least(${mostPerRun}, (select left_today from room))
      for update of a skip locked
    )
    update stock_alerts a set sent_at = now(), tries = tries + 1
    from due where due.id = a.id
    returning a.id, due.email, due.name, due.slug, due.sku, due.options`);

  let sent = 0;
  for (const alert of due.rows) {
    const chosen = optionText(alert.options);
    const product = chosen ? `${alert.name} (${chosen})` : alert.name;
    const link = new URL(`/p/${alert.slug}?v=${encodeURIComponent(alert.sku)}`, settings.SITE_URL).href;
    try {
      await sendEmail(settings, db, {
        to: alert.email,
        subject: t('alert.subject', { product }),
        text: t('alert.text', { product, link }),
      });
      sent += 1;
    } catch (error) {
      logError('Stock alert failed', error);
      await db.execute(sql`update stock_alerts set sent_at = null where id = ${alert.id}`);
    }
  }
  return sent;
}
