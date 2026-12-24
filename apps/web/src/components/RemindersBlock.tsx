import type { Reminder } from '@family-wishlist/shared';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useReminders } from '../api/reminders';
import { errorMessageKey } from '../i18n/error-message';
import { formatEventDate } from './event-date';
import { OwnerName } from './OwnerName';

// Блок напоминаний на «Открытые мне» (specs/008-event-reminders/contracts/api.md, «Страницы web»;
// research.md, R-9, R-11). Загрузка или нет напоминаний — блока нет; ошибка RM-1, в том числе
// повторного запроса при данных в кэше, — сообщение вместо блока.
export function RemindersBlock() {
  const { t } = useTranslation();
  const headingId = useId();
  const query = useReminders();

  if (query.isError) {
    return (
      <p role="alert" className="form-error">
        {t(errorMessageKey(query.error))}
      </p>
    );
  }
  if (!query.isSuccess || query.data.reminders.length === 0) return null;

  return (
    <section className="reminders" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('reminders.title')}</h2>
      <ul className="item-list">
        {query.data.reminders.map((reminder) => (
          <ReminderRow key={reminder.eventId} reminder={reminder} />
        ))}
      </ul>
    </section>
  );
}

// Дата наступления — без пометки «ежегодно» (FR-014). Названия и имя — в `<bdi>` (S-10 F5).
function ReminderRow({ reminder }: { reminder: Reminder }) {
  const { t, i18n } = useTranslation();
  const { occurrenceDate, daysLeft } = reminder;
  return (
    <li className="item-row">
      <div className="wish-info">
        <p className="item-line reminder-title">
          <bdi>{reminder.eventTitle}</bdi>
        </p>
        <p className="item-line">
          <time dateTime={occurrenceDate}>
            {formatEventDate(i18n.language, occurrenceDate, reminder.yearly)}
          </time>
          {' · '}
          {daysLeft === 0 ? t('reminders.today') : t('reminders.daysLeft', { count: daysLeft })}
        </p>
        <OwnerName name={reminder.ownerDisplayName} />
        <div className="reminder-wishlists">
          {reminder.wishlists.map((wishlist) => (
            <Link key={wishlist.id} to={`/shared/${encodeURIComponent(wishlist.id)}`}>
              <bdi>{wishlist.title}</bdi>
            </Link>
          ))}
        </div>
      </div>
    </li>
  );
}
