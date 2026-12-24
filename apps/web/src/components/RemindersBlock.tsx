import type { Reminder } from '@family-wishlist/shared';
import { useId, useLayoutEffect, useRef, type MouseEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { isNotFoundError } from '../api/client';
import { useHideReminder, useReminders } from '../api/reminders';
import { errorMessageKey } from '../i18n/error-message';
import { formatEventDate } from './event-date';
import { OwnerName } from './OwnerName';

interface RemindersBlockProps {
  // Куда перевести фокус, когда блока с напоминаниями не осталось: `h1` страницы (R-11).
  fallbackFocusRef?: RefObject<HTMLElement | null>;
}

// Блок напоминаний на «Открытые мне» (specs/008-event-reminders/contracts/api.md, «Страницы web»;
// research.md, R-9, R-11). Загрузка или нет напоминаний — блока нет; ошибка RM-1, в том числе
// повторного запроса при данных в кэше, — сообщение вместо блока.
export function RemindersBlock({ fallbackFocusRef }: RemindersBlockProps) {
  const { t } = useTranslation();
  const query = useReminders();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusLost = useRef(false);

  // Фокус исчез вместе со строкой или блоком — на `h2`, а если блока нет — на `h1` (R-11).
  // Без зависимостей: строки исчезают только при рендере этого компонента. Фокус, который
  // пользователь увёл сам, не перехватывается: `focusLost` остаётся `false`.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    (headingRef.current ?? fallbackFocusRef?.current)?.focus();
  });

  if (query.isError) {
    return (
      <p role="alert" className="form-error">
        {t(errorMessageKey(query.error))}
      </p>
    );
  }
  if (!query.isSuccess || query.data.reminders.length === 0) return null;

  return (
    <RemindersSection
      reminders={query.data.reminders}
      headingRef={headingRef}
      focusLost={focusLost}
    />
  );
}

// Очистка layout-эффекта идёт до удаления узла из DOM: фокус внутри него ещё виден.
function useFocusLossOnRemoval(
  ref: RefObject<HTMLElement | null>,
  focusLost: RefObject<boolean>,
): void {
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (node?.contains(document.activeElement)) focusLost.current = true;
    };
  }, [ref, focusLost]);
}

interface RemindersSectionProps {
  reminders: Reminder[];
  headingRef: RefObject<HTMLHeadingElement | null>;
  focusLost: RefObject<boolean>;
}

function RemindersSection({ reminders, headingRef, focusLost }: RemindersSectionProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  useFocusLossOnRemoval(sectionRef, focusLost);

  return (
    <section ref={sectionRef} className="reminders" aria-labelledby={headingId}>
      <h2 ref={headingRef} id={headingId} tabIndex={-1}>
        {t('reminders.title')}
      </h2>
      <ul className="item-list">
        {reminders.map((reminder) => (
          <ReminderRow key={reminder.eventId} reminder={reminder} focusLost={focusLost} />
        ))}
      </ul>
    </section>
  );
}

interface ReminderRowProps {
  reminder: Reminder;
  focusLost: RefObject<boolean>;
}

// Дата наступления — без пометки «ежегодно» (FR-014). Названия и имя — в `<bdi>` (S-10 F5).
// Мутация — у каждой строки своя: скрытия разных напоминаний независимы.
function ReminderRow({ reminder, focusLost }: ReminderRowProps) {
  const { t, i18n } = useTranslation();
  const { eventId, eventTitle, occurrenceDate, daysLeft } = reminder;
  const hide = useHideReminder();
  const rowRef = useRef<HTMLLIElement>(null);
  // Второе нажатие раньше перерисовки: `hide.isPending` ещё прежний.
  const hiding = useRef(false);
  useFocusLossOnRemoval(rowRef, focusLost);

  function handleHide(event: MouseEvent<HTMLButtonElement>) {
    if (hiding.current) return;
    hiding.current = true;
    // Safari не переводит фокус на кнопку при нажатии мышью.
    event.currentTarget.focus();
    hide.mutate(
      { eventId, occurrenceDate },
      {
        onSettled: () => {
          hiding.current = false;
        },
      },
    );
  }

  return (
    <li ref={rowRef} className="item-row reminder-row">
      <div className="wish-info">
        <p className="item-line reminder-title">
          <bdi>{eventTitle}</bdi>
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
      {/* `aria-disabled`, не `disabled`: отключённая кнопка теряет фокус. */}
      <button
        type="button"
        className="reminder-hide"
        aria-label={t('reminders.hideLabel', { title: eventTitle })}
        aria-disabled={hide.isPending}
        onClick={handleHide}
      >
        {t('reminders.hide')}
      </button>
      {hide.isError && !isNotFoundError(hide.error) && (
        <p role="alert" className="form-error reminder-error">
          {t(errorMessageKey(hide.error))}
        </p>
      )}
    </li>
  );
}
