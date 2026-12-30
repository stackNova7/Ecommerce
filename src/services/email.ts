import type { Db } from '../db/client.ts';
import { devEmails } from '../db/schema.ts';

export type EmailSettings = {
  APP_ENV: string;
  BREVO_API_KEY?: string;
  EMAIL_FROM?: string;
  /** Test site only: comma-separated addresses that may receive real email. */
  TEST_EMAILS?: string;
};

export type Email = { to: string; subject: string; text: string };

export async function sendEmail(settings: EmailSettings, db: Db, email: Email): Promise<void> {
  if (settings.APP_ENV === 'local') {
    await db
      .insert(devEmails)
      .values({ recipient: email.to, subject: email.subject, body: email.text, createdAt: new Date() });
    return;
  }
  if (settings.APP_ENV === 'test') {
    const approved = (settings.TEST_EMAILS ?? '').split(',').map((address) => address.trim().toLowerCase());
    if (!approved.includes(email.to.toLowerCase()))
      throw new Error('The test site only emails approved addresses.');
  }
  if (!settings.BREVO_API_KEY || !settings.EMAIL_FROM) throw new Error('Email is not set up.');

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    headers: {
      'api-key': settings.BREVO_API_KEY,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: 'ZUNO', email: settings.EMAIL_FROM },
      to: [{ email: email.to }],
      subject: email.subject,
      textContent: email.text,
    }),
  });
  if (!response.ok) throw new Error(`Brevo answered ${response.status}`);
  await response.body?.cancel();
}
