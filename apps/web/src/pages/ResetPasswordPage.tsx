import { passwordSchema } from '@family-wishlist/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';

import { authClient } from '../api/auth-client';
import { notifySessionChanged } from '../auth/session-channel';
import { meQueryKey } from '../auth/use-me';
import { FormField } from '../components/FormField';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';

// User Story 4, B-4 `POST /api/auth/reset-password` (contracts/api.md, «Код B-4», «Страницы web»).
// Токен — из фрагмента `/reset-password#<token>`, на сервер — только в теле `POST` (ADR-007).

type FieldMessageKey = FieldErrorKey | 'register.passwordTooShort';

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { hash } = useLocation();
  // Токен читается из фрагмента один раз; открытие страницы его не расходует.
  const [token] = useState(() => hash.slice(1));

  const [password, setPassword] = useState('');
  const [fieldError, setFieldError] = useState<FieldMessageKey | null>(null);
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  // `INVALID_TOKEN`: повтор с той же ссылкой бесполезен, форма убирается (FR-025).
  const [linkInvalid, setLinkInvalid] = useState(token === '');
  // Защита от повторной отправки до перерисовки кнопки.
  const inFlight = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  function showFormError(error: unknown) {
    inFlight.current = false;
    setSubmitting(false);
    const key = errorMessageKey(error);
    if (key === 'errors.resetLinkInvalid') setLinkInvalid(true);
    else setFormError(key);
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    // Пароль не обрезается; длина проверяется до запроса, чтобы не расходовать ссылку (R-19).
    const parsed = passwordSchema.safeParse(password);
    if (!parsed.success) {
      const code = parsed.error.issues[0]?.code ?? '';
      setFormError(null);
      setFieldError(code === 'too_small' ? 'register.passwordTooShort' : fieldErrorKey(code));
      input.current?.focus();
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    setFormError(null);
    setFieldError(null);
    try {
      const { error } = await authClient.resetPassword({ newPassword: parsed.data, token });
      if (error) {
        showFormError(error);
        return;
      }
      notifySessionChanged();
      // B-4 завершает все сессии аккаунта: данные семьи из кэша убираются, `me` запрашивается заново.
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== meQueryKey[0] });
      await queryClient.resetQueries({ queryKey: meQueryKey });
      setPassword('');
      setDone(true);
    } catch (error) {
      // Сетевую ошибку `authClient` бросает.
      showFormError(error);
    }
  }

  return (
    <main className="page">
      <h1>{t('resetPassword.title')}</h1>
      {done ? (
        <>
          <p role="status" className="form-status">
            {t('resetPassword.success')}
          </p>
          <p className="form-footer">
            <Link to="/login">{t('resetPassword.loginLink')}</Link>
          </p>
        </>
      ) : linkInvalid ? (
        <p role="alert" className="form-error">
          {t('errors.resetLinkInvalid')}
        </p>
      ) : (
        <form
          className="form"
          noValidate
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <FormField
            ref={input}
            id="reset-password-new"
            label={t('resetPassword.newPassword')}
            name="newPassword"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
            }}
            error={fieldError ? t(fieldError) : undefined}
          />
          {formError && (
            <p role="alert" className="form-error">
              {t(formError)}
            </p>
          )}
          <button type="submit" disabled={submitting}>
            {t('resetPassword.submit')}
          </button>
        </form>
      )}
    </main>
  );
}
