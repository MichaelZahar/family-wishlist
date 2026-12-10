import { useTranslation } from 'react-i18next';

import { formatEventDate } from './event-date';

// Дата события: разовое — полная дата, ежегодное — день, месяц и пометка «ежегодно»
// (specs/003-wishlists/research.md, R-18; FR-038). `locale` — локаль `Intl` вместо языка
// интерфейса: гостевая страница `/s` форматирует по локали браузера, пометка «ежегодно» — на
// языке интерфейса (specs/006-wishlist-access/research.md, R-17; FR-031).
interface EventDateProps {
  date: string;
  yearly: boolean;
  locale?: string | undefined;
}

export function EventDate({ date, yearly, locale }: EventDateProps) {
  const { t, i18n } = useTranslation();
  return (
    <span className="event-date">
      <time dateTime={date}>{formatEventDate(locale ?? i18n.language, date, yearly)}</time>
      {yearly && ` · ${t('events.yearly')}`}
    </span>
  );
}
