import { useTranslation } from 'react-i18next';

import { formatEventDate } from './event-date';

// Дата события: разовое — полная дата, ежегодное — день, месяц и пометка «ежегодно»
// (specs/003-wishlists/research.md, R-18; FR-038).
export function EventDate({ date, yearly }: { date: string; yearly: boolean }) {
  const { t, i18n } = useTranslation();
  return (
    <span className="event-date">
      <time dateTime={date}>{formatEventDate(i18n.language, date, yearly)}</time>
      {yearly && ` · ${t('events.yearly')}`}
    </span>
  );
}
