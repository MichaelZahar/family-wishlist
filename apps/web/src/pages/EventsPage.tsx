import type { Event } from '@family-wishlist/shared';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { isNotFoundError } from '../api/client';
import { useDeleteEvent, useEvents } from '../api/events';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EventDate } from '../components/EventDate';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 5, EV-1 `GET /api/events`, EV-5 `DELETE /api/events/:eventId`
// (specs/003-wishlists/contracts/api.md, «Страницы web»; FR-028, FR-037, FR-038). Порядок — порядок
// ответа: новые первыми. Удаление — с подтверждением; вишлисты события остаются без события.
export function EventsPage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const query = useEvents();
  const deleteEvent = useDeleteEvent();
  const events = query.data?.events ?? [];
  const [deleting, setDeleting] = useState<Event | null>(null);
  const [deleteError, setDeleteError] = useState<ErrorMessageKey | null>(null);
  // Удалённый элемент исчезает вместе с кнопкой: фокус после удаления — на заголовок.
  // Цель читается диалогом в момент закрытия; после отмены — кнопка «Удалить».
  const headingRef = useRef<HTMLHeadingElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  // `404` — событие уже удалено в другой вкладке: результат тот же.
  async function handleDelete(eventId: string) {
    if (deleteEvent.isPending) return;
    setDeleteError(null);
    try {
      await deleteEvent.mutateAsync(eventId);
    } catch (error) {
      if (!isNotFoundError(error)) {
        setDeleting(null);
        setDeleteError(errorMessageKey(error));
        return;
      }
    }
    restoreFocusRef.current = headingRef.current;
    setDeleting(null);
  }

  return (
    <main className="page">
      <h1 ref={headingRef} tabIndex={-1}>
        {t('events.list.title')}
      </h1>
      <ProfileLabel />
      <p className="form-footer">
        <Link to={profilePath('/events/new')} className="button-primary">
          {t('events.list.create')}
        </Link>
      </p>
      {query.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {query.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(query.error))}
        </p>
      )}
      {deleteError && (
        <p role="alert" className="form-error">
          {t(deleteError)}
        </p>
      )}
      {query.status === 'success' && events.length === 0 && <p>{t('events.list.empty')}</p>}
      {events.length > 0 && (
        <ul className="item-list">
          {events.map((event) => (
            <li key={event.id} className="item-row">
              <div className="wish-info">
                <span className="wish-title">{event.title}</span>
                <p className="item-line">{t(`events.types.${event.type}`)}</p>
                <p className="item-line">
                  <EventDate date={event.date} yearly={event.yearly} />
                </p>
              </div>
              <div className="button-row">
                <Link to={profilePath(`/events/${encodeURIComponent(event.id)}/edit`)}>
                  {t('events.list.edit')}
                </Link>
                <button
                  type="button"
                  className="button-danger"
                  onClick={() => {
                    setDeleteError(null);
                    restoreFocusRef.current = null;
                    setDeleting(event);
                  }}
                >
                  {t('events.list.delete')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <ConfirmDialog
          title={t('events.delete.confirmTitle')}
          confirmLabel={t('events.delete.confirm')}
          cancelLabel={t('events.delete.cancel')}
          busy={deleteEvent.isPending}
          restoreFocusTo={restoreFocusRef}
          onConfirm={() => {
            void handleDelete(deleting.id);
          }}
          onCancel={() => {
            setDeleting(null);
          }}
        >
          <p>{t('events.delete.confirmText')}</p>
        </ConfirmDialog>
      )}
    </main>
  );
}
