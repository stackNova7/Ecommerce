import { exactTime } from '../../domain/dates.ts';
import { t } from '../../i18n/index.ts';
import type { ComplaintMessage } from '../../db/queries/complaints.ts';

/** Everything that was written, oldest first. `customer` is what the customer is called here. */
export function Messages({ messages, customer }: { messages: ComplaintMessage[]; customer: string }) {
  return (
    <ol className="messages" aria-label={t('complaint.messages')}>
      {messages.map((message) => (
        <li key={message.id}>
          <p className="soft small">
            <strong>{message.isStaff ? t('brand.name') : customer}</strong>, {exactTime(message.at)}
            {message.by && `, ${message.by}`}
          </p>
          <p className="words">{message.text}</p>
        </li>
      ))}
    </ol>
  );
}
