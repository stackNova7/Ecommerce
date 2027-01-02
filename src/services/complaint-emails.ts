import type { Db } from '../db/client.ts';
import { readComplaint } from '../db/queries/complaints.ts';
import { exactTime, fullDate } from '../domain/dates.ts';
import { t } from '../i18n/index.ts';
import { sendEmail, type EmailSettings } from './email.ts';

/** The customer's own copy of a complaint, or an answer from the store. */
export async function sendComplaintEmail(
  db: Db,
  settings: EmailSettings & { SITE_URL: string },
  complaintId: string,
  messageId: string,
): Promise<void> {
  const one = await readComplaint(db, { id: complaintId });
  const message = one?.messages.find(({ id }) => id === messageId);
  if (!one || !message) return;
  const isLast = one.status === 'solved' && one.messages.at(-1)!.id === messageId;
  const key = !message.isStaff ? 'copy' : isLast ? 'solved' : 'answer';
  const values = {
    number: one.number,
    topic: t(`complaint.topic.${one.topic}`),
    text: message.text,
    answer: exactTime(one.acknowledgeBy),
    solve: fullDate(one.resolveBy),
    link: `${settings.SITE_URL}/complaints/${one.number}`,
  };
  await sendEmail(settings, db, {
    to: one.email,
    subject: t(`complaintEmail.${key}Subject`, values),
    text: t(`complaintEmail.${key}`, values),
  });
}
