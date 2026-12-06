import { wishlistInputSchema, type Wishlist, type WishlistInput } from '@family-wishlist/shared';
import { useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '../api/client';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';
import { FormField } from './FormField';

// Форма вишлиста (specs/003-wishlists/contracts/api.md, «Страницы web», «Ошибки полей формы»;
// FR-005, FR-006). Выбор события и «Новое событие» — User Story 5.

type TitleErrorKey = FieldErrorKey | 'wishlists.form.errors.titleRequired';

// Таблица «Ошибки полей формы», поле `title`; прочее — `fieldErrorKey` F1.
function titleErrorKey(code: string): TitleErrorKey {
  return code === 'too_small' ? 'wishlists.form.errors.titleRequired' : fieldErrorKey(code);
}

// Первая ошибка поля `title`.
function titleError(issues: readonly { path: unknown; code: string }[]): TitleErrorKey | null {
  const issue = issues.find(({ path }) => path === 'title');
  return issue ? titleErrorKey(issue.code) : null;
}

export type WishlistFormInitial = Pick<Wishlist, 'title' | 'event'>;

interface WishlistFormProps {
  // Вишлист для изменения (L-4); без него форма пуста (L-2).
  initial?: WishlistFormInitial;
  onSubmit: (input: WishlistInput) => Promise<unknown>;
}

export function WishlistForm({ initial, onSubmit }: WishlistFormProps) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(initial?.title ?? '');
  // L-4 — полная замена: без `eventId` вишлист отвязался бы от события. До выбора события в
  // форме (User Story 5) изменение сохраняет текущую привязку.
  const eventId = initial ? (initial.event?.id ?? null) : undefined;
  const [error, setError] = useState<TitleErrorKey | null>(null);
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  // Защита от повторной отправки до перерисовки.
  const inFlight = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);

  // Ошибка под полем; фокус — на поле (N-UX-02).
  function showError(key: TitleErrorKey) {
    setError(key);
    titleRef.current?.focus();
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setFormError(null);

    const trimmed = title.trim();
    setTitle(trimmed);
    const parsed = wishlistInputSchema.safeParse(
      eventId === undefined ? { title: trimmed } : { title: trimmed, eventId },
    );
    if (!parsed.success) {
      const key = titleError(
        parsed.error.issues.map((issue) => ({ path: issue.path[0], code: issue.code })),
      );
      showError(key ?? 'errors.validation.generic');
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(parsed.data);
    } catch (caught) {
      const key = caught instanceof ApiError && caught.fields ? titleError(caught.fields) : null;
      if (key) showError(key);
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
      {/* Отказ без ошибок полей, например лимит 50 (FR-004), — над формой. */}
      {formError && (
        <p role="alert" className="form-error">
          {t(formError)}
        </p>
      )}
      <FormField
        ref={titleRef}
        id="wishlist-title"
        label={t('wishlists.form.title')}
        name="title"
        type="text"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value);
        }}
        error={error ? t(error) : undefined}
      />
      <button type="submit" disabled={busy}>
        {t('wishlists.form.save')}
      </button>
    </form>
  );
}
