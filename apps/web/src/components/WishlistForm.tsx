import {
  wishlistInputSchema,
  type Event,
  type Wishlist,
  type WishlistInput,
} from '@family-wishlist/shared';
import { useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '../api/client';
import { useEvents } from '../api/events';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';
import { formatEventDate, isPastOneTime } from './event-date';
import {
  EVENT_FIELDS,
  checkEvent,
  eventFieldErrorKey,
  eventFieldId,
  eventValues,
  isEventField,
  type EventFieldErrors,
  type EventValues,
} from './event-values';
import { EventFields } from './EventFields';
import { FormField } from './FormField';

// Форма вишлиста (specs/003-wishlists/contracts/api.md, «Страницы web»: `WishlistForm`, «Ошибки
// полей формы»; FR-003, FR-005, FR-006, FR-030, FR-048): название, выбор события из EV-1 или
// «Новое событие» с полями `EventFields`.

type TitleErrorKey = FieldErrorKey | 'wishlists.form.errors.titleRequired';
type EventIdErrorKey = FieldErrorKey | 'wishlists.form.errors.eventPast';

interface FormErrors {
  title?: TitleErrorKey;
  eventId?: EventIdErrorKey;
  newEvent: EventFieldErrors;
}

type Built = { ok: true; input: WishlistInput } | { ok: false; errors: FormErrors };

const NO_ERRORS: FormErrors = { newEvent: {} };

// Значения выбора события: «Без события», «Новое событие», иначе — `id` события.
const NO_EVENT = '';
const NEW_EVENT = 'new';

const TITLE_ID = 'wishlist-title';
const EVENT_ID = 'wishlist-event';
const NEW_EVENT_PREFIX = 'wishlist-new-event';

// Таблица «Ошибки полей формы»; прочее — `fieldErrorKey` F1.
function titleErrorKey(code: string): TitleErrorKey {
  return code === 'too_small' ? 'wishlists.form.errors.titleRequired' : fieldErrorKey(code);
}

function eventIdErrorKey(code: string): EventIdErrorKey {
  return code === 'custom' ? 'wishlists.form.errors.eventPast' : fieldErrorKey(code);
}

// Ошибки по путям `title`, `eventId`, `newEvent.<поле>`; первая ошибка каждого поля.
function collectErrors(issues: readonly { path: string; code: string }[]): FormErrors {
  const errors: FormErrors = { newEvent: {} };
  for (const { path, code } of issues) {
    const [head, field, ...rest] = path.split('.');
    if (rest.length > 0) continue;
    if (head === 'title' && field === undefined) errors.title ??= titleErrorKey(code);
    else if (head === 'eventId' && field === undefined) errors.eventId ??= eventIdErrorKey(code);
    else if (head === 'newEvent' && isEventField(field)) {
      errors.newEvent[field] ??= eventFieldErrorKey(field, code);
    }
  }
  return errors;
}

function hasErrors(errors: FormErrors): boolean {
  return (
    errors.title !== undefined ||
    errors.eventId !== undefined ||
    Object.keys(errors.newEvent).length > 0
  );
}

// Первое поле с ошибкой в порядке формы.
function firstErrorId(errors: FormErrors): string | undefined {
  if (errors.title) return TITLE_ID;
  if (errors.eventId) return EVENT_ID;
  const field = EVENT_FIELDS.find((item) => errors.newEvent[item]);
  return field ? eventFieldId(NEW_EVENT_PREFIX, field) : undefined;
}

function issuePaths(issues: readonly { path: PropertyKey[]; code: string }[]) {
  return issues.map((issue) => ({ path: issue.path.map(String).join('.'), code: issue.code }));
}

export type WishlistFormInitial = Pick<Wishlist, 'title' | 'event'>;

interface WishlistFormProps {
  // Вишлист для изменения (L-4); без него форма пуста (L-2).
  initial?: WishlistFormInitial | undefined;
  onSubmit: (input: WishlistInput) => Promise<unknown>;
}

export function WishlistForm({ initial, onSubmit }: WishlistFormProps) {
  const { t, i18n } = useTranslation();
  const events = useEvents();
  const [title, setTitle] = useState(initial?.title ?? '');
  const [choice, setChoice] = useState(initial?.event?.id ?? NO_EVENT);
  const [newEvent, setNewEvent] = useState<EventValues>(() => eventValues());
  const [errors, setErrors] = useState<FormErrors>(NO_ERRORS);
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  // Защита от повторной отправки до перерисовки.
  const inFlight = useRef(false);

  // Разовые события с датой раньше сегодняшней скрыты, кроме текущей привязки (FR-048).
  // Текущая привязка показана и до ответа EV-1.
  const currentEvent = initial?.event ?? null;
  const options: Event[] = (events.data?.events ?? []).filter(
    (event) => event.id === currentEvent?.id || !isPastOneTime(event),
  );
  if (currentEvent && !options.some((event) => event.id === currentEvent.id)) {
    options.unshift(currentEvent);
  }

  function eventLabel(event: Event): string {
    const date = formatEventDate(i18n.language, event.date, event.yearly);
    return event.yearly
      ? `${event.title} — ${date} · ${t('events.yearly')}`
      : `${event.title} — ${date}`;
  }

  // Ошибки под полями; фокус — на первое поле с ошибкой (N-UX-02).
  function showErrors(next: FormErrors) {
    setErrors(next);
    const id = firstErrorId(next);
    if (id) document.getElementById(id)?.focus();
  }

  // Тело L-2 / L-4 или ошибки полей до запроса.
  function build(trimmedTitle: string): Built {
    if (choice === NEW_EVENT) {
      const checked = checkEvent(newEvent);
      const parsed = wishlistInputSchema.safeParse(
        checked.errors ? { title: trimmedTitle } : { title: trimmedTitle, newEvent: checked.input },
      );
      const found = parsed.success ? NO_ERRORS : collectErrors(issuePaths(parsed.error.issues));
      const errors: FormErrors = { ...found, newEvent: { ...found.newEvent, ...checked.errors } };
      // Отказ схемы события без ошибки на его полях — тоже отказ: `newEvent` не теряется молча.
      if (!parsed.success || checked.errors || hasErrors(errors)) return { ok: false, errors };
      return { ok: true, input: parsed.data };
    }
    const eventId = choice === NO_EVENT ? null : choice;
    // В новой форме «Без события» — поле отсутствует; при изменении — `null`: L-4 отвязывает.
    const body =
      eventId === null && !initial ? { title: trimmedTitle } : { title: trimmedTitle, eventId };
    const parsed = wishlistInputSchema.safeParse(body);
    return parsed.success
      ? { ok: true, input: parsed.data }
      : { ok: false, errors: collectErrors(issuePaths(parsed.error.issues)) };
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setFormError(null);

    const trimmedTitle = title.trim();
    setTitle(trimmedTitle);
    const built = build(trimmedTitle);
    if (!built.ok) {
      showErrors(
        hasErrors(built.errors)
          ? built.errors
          : { ...built.errors, title: 'errors.validation.generic' },
      );
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setErrors(NO_ERRORS);
    try {
      await onSubmit(built.input);
    } catch (caught) {
      const found =
        caught instanceof ApiError && caught.fields ? collectErrors(caught.fields) : NO_ERRORS;
      if (hasErrors(found)) showErrors(found);
      else setFormError(errorMessageKey(caught));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const eventIdError = errors.eventId ? t(errors.eventId) : undefined;

  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
    >
      {/* Отказ без ошибок полей, например лимит 50 (FR-004, FR-029), — над формой. */}
      {formError && (
        <p role="alert" className="form-error">
          {t(formError)}
        </p>
      )}
      <FormField
        id={TITLE_ID}
        label={t('wishlists.form.title')}
        name="title"
        type="text"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value);
        }}
        error={errors.title ? t(errors.title) : undefined}
      />
      <div className="form-field">
        <label htmlFor={EVENT_ID}>{t('wishlists.form.event')}</label>
        <select
          id={EVENT_ID}
          name="eventId"
          value={choice}
          onChange={(event) => {
            setChoice(event.target.value);
          }}
          aria-invalid={eventIdError ? true : undefined}
          aria-describedby={eventIdError ? `${EVENT_ID}-error` : undefined}
        >
          <option value={NO_EVENT}>{t('wishlists.form.noEvent')}</option>
          {options.map((event) => (
            <option key={event.id} value={event.id}>
              {eventLabel(event)}
            </option>
          ))}
          <option value={NEW_EVENT}>{t('wishlists.form.newEvent')}</option>
        </select>
        {eventIdError && (
          <p id={`${EVENT_ID}-error`} role="alert" className="form-error">
            {eventIdError}
          </p>
        )}
      </div>
      {choice === NEW_EVENT && (
        <fieldset className="form-fieldset">
          <legend>{t('wishlists.form.newEvent')}</legend>
          <EventFields
            idPrefix={NEW_EVENT_PREFIX}
            values={newEvent}
            errors={errors.newEvent}
            onChange={setNewEvent}
          />
        </fieldset>
      )}
      <button type="submit" disabled={busy}>
        {t('wishlists.form.save')}
      </button>
    </form>
  );
}
