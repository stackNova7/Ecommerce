import { exactTime } from '../../domain/dates.ts';
import { t } from '../../i18n/index.ts';

/** The steps something goes through, with the time of each one that is done. */
export function Progress({ rows }: { rows: { name: string; at: number | undefined }[] }) {
  const last = rows.findLastIndex((row) => row.at !== undefined);
  return (
    <ol className="progress">
      {rows.map(({ name, at }, index) => (
        <li
          key={name}
          className={at === undefined ? 'soft' : undefined}
          aria-current={index === last ? 'step' : undefined}
        >
          <span>{name}</span>
          <span className="soft small">{at === undefined ? t('order.notYet') : exactTime(at)}</span>
        </li>
      ))}
    </ol>
  );
}
