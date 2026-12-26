import { guestNameSchema, type SharedWish } from '@family-wishlist/shared';
import { useId, useLayoutEffect, useRef, useState, type RefObject, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '../api/client';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';
import { useFocusLossOnRemoval } from './focus-loss';
import { FormField } from './FormField';

interface GuestReservationFormProps {
  wish: Pick<SharedWish, 'id' | 'title'>;
  // Имя — после `guestNameSchema`. Выполнен — форма закрывается; отклонён — остаётся с именем.
  onSubmit: (guestName: string) => Promise<void>;
}

// «Забронировать» и форма гостя (specs/010-reservations/contracts/api.md, «Страницы web»;
// research.md, R-12, R-14; FR-022, FR-025, FR-052).
export function GuestReservationForm({ wish, onSubmit }: GuestReservationFormProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const focusLost = useRef(false);

  // Форма с фокусом закрылась — фокус на «Забронировать». Без зависимостей: форма исчезает только
  // при рендере компонента.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    button.current?.focus();
  });

  if (open) {
    return (
      <NameForm
        reserveLabel={t('reservations.reserveLabel', { title: wish.title })}
        focusLost={focusLost}
        onSubmit={async (guestName) => {
          await onSubmit(guestName);
          setOpen(false);
        }}
        onClose={() => {
          setOpen(false);
        }}
      />
    );
  }
  return (
    <button
      ref={button}
      type="button"
      className="button-primary"
      aria-label={t('reservations.reserveLabel', { title: wish.title })}
      onClick={() => {
        setOpen(true);
      }}
    >
      {t('reservations.reserve')}
    </button>
  );
}

interface NameFormProps {
  reserveLabel: string;
  focusLost: RefObject<boolean>;
  onSubmit: (guestName: string) => Promise<void>;
  onClose: () => void;
}

// Поле неуправляемое: управляемое React отражает в атрибут `value`, а имени гостя в атрибутах быть
// не должно (R-14).
function NameForm({ reserveLabel, focusLost, onSubmit, onClose }: NameFormProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const noticeId = useId();
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [nameError, setNameError] = useState<FieldErrorKey | null>(null);
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [pending, setPending] = useState(false);
  // Повторная отправка до перерисовки кнопки.
  const busy = useRef(false);
  useFocusLossOnRemoval(form, focusLost);

  useLayoutEffect(() => {
    input.current?.focus();
  }, []);

  function showNameError(code: string) {
    setNameError(fieldErrorKey(code));
    input.current?.focus();
  }

  async function submit() {
    if (busy.current) return;
    setFormError(null);
    const parsed = guestNameSchema.safeParse(input.current?.value ?? '');
    if (!parsed.success) {
      showNameError(parsed.error.issues[0]?.code ?? '');
      return;
    }

    busy.current = true;
    setPending(true);
    setNameError(null);
    try {
      await onSubmit(parsed.data);
    } catch (error) {
      const field =
        error instanceof ApiError
          ? error.fields?.find(({ path }) => path === 'guestName')
          : undefined;
      if (field) showNameError(field.code);
      else setFormError(errorMessageKey(error));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <form
      ref={form}
      className="form guest-reservation-form"
      noValidate
      onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
        event.preventDefault();
        void submit();
      }}
    >
      <FormField
        ref={input}
        id={inputId}
        label={t('reservations.guest.name')}
        type="text"
        autoComplete="name"
        hintId={noticeId}
        error={nameError ? t(nameError) : undefined}
      />
      <p id={noticeId} className="item-line">
        {t('reservations.guest.nameNotice')}
      </p>
      {/* F9: что увидит владелец, — до отправки (FR-021). */}
      <p className="reservation-notice">{t('history.ownerNotice')}</p>
      {formError && (
        <p role="alert" className="form-error">
          {t(formError)}
        </p>
      )}
      {/* `aria-disabled`, не `disabled`: отключённая кнопка теряет фокус. */}
      <button
        type="submit"
        aria-label={reserveLabel}
        aria-disabled={pending}
        onClick={(event) => {
          // Safari не переводит фокус на кнопку при нажатии мышью. Отправка по Enter — тоже
          // `click`, но с `detail` 0: фокус остаётся в поле.
          if (event.detail > 0) event.currentTarget.focus();
        }}
      >
        {t('reservations.reserve')}
      </button>
      <button
        type="button"
        aria-disabled={pending}
        onClick={() => {
          // Пока запрос идёт, его исход показывает форма.
          if (!busy.current) onClose();
        }}
      >
        {t('reservations.guest.close')}
      </button>
    </form>
  );
}
