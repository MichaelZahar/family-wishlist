import type { Event, EventInput } from '@family-wishlist/shared';
import { useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '../api/client';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import {
  EVENT_FIELDS,
  checkEvent,
  collectEventErrors,
  eventFieldId,
  eventValues,
  type EventFieldErrors,
  type EventValues,
} from './event-values';
import { EventFields } from './EventFields';

// Форма события (specs/003-wishlists/contracts/api.md, «Страницы web»: `EventForm`; FR-031,
// FR-032, FR-049). Отказ с ошибками полей — под полями, прочее (лимит 50, FR-029) — над формой.

const ID_PREFIX = 'event';

interface EventFormProps {
  // Событие для изменения (EV-4); без него форма пуста (EV-2).
  initial?: Event | undefined;
  onSubmit: (input: EventInput) => Promise<unknown>;
}

export function EventForm({ initial, onSubmit }: EventFormProps) {
  const { t } = useTranslation();
  const [values, setValues] = useState<EventValues>(() => eventValues(initial));
  const [errors, setErrors] = useState<EventFieldErrors>({});
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  // Защита от повторной отправки до перерисовки.
  const inFlight = useRef(false);

  // Ошибки под полями; фокус — на первое поле с ошибкой (N-UX-02).
  function showErrors(next: EventFieldErrors) {
    setErrors(next);
    const first = EVENT_FIELDS.find((field) => next[field]);
    if (first) document.getElementById(eventFieldId(ID_PREFIX, first))?.focus();
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setFormError(null);

    const trimmed = { ...values, title: values.title.trim() };
    setValues(trimmed);
    // Неизменённая дата разового события при изменении не проверяется на прошедшую (R-8).
    const keepDate = initial && !initial.yearly ? initial.date : undefined;
    const checked = checkEvent(trimmed, keepDate);
    if (checked.errors) {
      // Отказ схемы без ошибки на полях формы — общий текст над формой, запроса нет.
      if (Object.keys(checked.errors).length === 0) setFormError('errors.validation.generic');
      showErrors(checked.errors);
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setErrors({});
    try {
      await onSubmit(checked.input);
    } catch (caught) {
      const fieldErrors =
        caught instanceof ApiError && caught.fields ? collectEventErrors(caught.fields) : {};
      if (Object.keys(fieldErrors).length > 0) showErrors(fieldErrors);
      else setFormError(errorMessageKey(caught));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
    >
      {formError && (
        <p role="alert" className="form-error">
          {t(formError)}
        </p>
      )}
      <EventFields idPrefix={ID_PREFIX} values={values} errors={errors} onChange={setValues} />
      <button type="submit" disabled={busy}>
        {t('events.form.save')}
      </button>
    </form>
  );
}
