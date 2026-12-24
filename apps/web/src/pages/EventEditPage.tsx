import type { EventInput } from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';

import { useEvent, useUpdateEvent } from '../api/events';
import { EventForm } from '../components/EventForm';
import { errorMessageKey } from '../i18n/error-message';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 5, EV-3 `GET` и EV-4 `PUT /api/events/:eventId` (specs/003-wishlists/contracts/api.md,
// «Страницы web»; FR-028; R-19). После сохранения — список событий.
export function EventEditPage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const navigate = useNavigate();
  const { eventId = '' } = useParams();
  const query = useEvent(eventId);
  const updateEvent = useUpdateEvent();

  // Отказ API возвращается в форму: ошибки полей — под полями, прочее — над формой.
  async function handleSubmit(input: EventInput) {
    await updateEvent.mutateAsync({ eventId, input });
    await navigate(profilePath('/events'));
  }

  return (
    <main className="page">
      <h1>{t('events.edit.title')}</h1>
      <ProfileLabel />
      {query.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {query.status === 'error' && (
        <>
          <p role="alert" className="form-error">
            {t(errorMessageKey(query.error))}
          </p>
          <p className="form-footer">
            <Link to={profilePath('/events')}>{t('events.edit.backToList')}</Link>
          </p>
        </>
      )}
      {query.status === 'success' && (
        // `key`: форма заполняется данными загруженного события один раз.
        <EventForm key={query.data.id} initial={query.data} onSubmit={handleSubmit} />
      )}
    </main>
  );
}
