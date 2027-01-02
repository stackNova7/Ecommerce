import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { formatRupees } from '../../domain/money.ts';
import { t } from '../../i18n/index.ts';

type Props = { paidPaise: number; busy: boolean; cancel: () => void };

/** Asks once more, because a cancelled order does not come back. */
export function CancelOrder({ paidPaise, busy, cancel }: Props) {
  const [isAsking, setAsking] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  if (!isAsking) {
    return (
      <button
        ref={opener}
        type="button"
        className="text-button"
        onClick={() => {
          flushSync(() => setAsking(true));
          title.current?.focus();
        }}
      >
        {t('order.cancel')}
      </button>
    );
  }
  return (
    <section className="sure" aria-labelledby="sure-title">
      <h2 id="sure-title" ref={title} tabIndex={-1}>
        {t('order.cancelSure')}
      </h2>
      <p>
        {paidPaise ? t('order.cancelRefund', { amount: formatRupees(paidPaise) }) : t('order.cancelNothing')}
      </p>
      <div>
        <button type="button" className="button" aria-busy={busy} onClick={cancel}>
          {t(busy ? 'order.cancelling' : 'order.cancelNow')}
        </button>
        <button
          type="button"
          className="button quiet"
          onClick={() => {
            flushSync(() => setAsking(false));
            opener.current?.focus();
          }}
        >
          {t('order.keep')}
        </button>
      </div>
    </section>
  );
}
