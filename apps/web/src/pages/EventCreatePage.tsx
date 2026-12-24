import type { EventInput } from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import { useCreateEvent } from '../api/events';
import { EventForm } from '../components/EventForm';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 5, EV-2 `POST /api/events` (specs/003-wishlists/contracts/api.md, «Страницы web»;
// FR-028, FR-029; R-19). После создания — список событий.
export function EventCreatePage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const navigate = useNavigate();
  const createEvent = useCreateEvent();

  // Отказ API возвращается в форму: ошибки полей — под полями, прочее — над формой.
  async function handleSubmit(input: EventInput) {
    await createEvent.mutateAsync(input);
    await navigate(profilePath('/events'));
  }

  return (
    <main className="page">
      <h1>{t('events.new.title')}</h1>
      <ProfileLabel />
      <EventForm onSubmit={handleSubmit} />
    </main>
  );
}
