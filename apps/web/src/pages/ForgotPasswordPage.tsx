import { emailSchema } from '@family-wishlist/shared';
import { useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { ApiError } from '../api/client';
import { requestPasswordReset } from '../api/emails';
import { FormField } from '../components/FormField';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';

// F10 US3, E-14 `POST /api/password-reset`: ответ не говорит, есть ли аккаунт (R-MAIL-08).
export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<FieldErrorKey | null>(null);
  const [formError, setFormError] = useState<ErrorMessageKey | 'forgotPassword.unavailable' | null>(
    null,
  );
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const inFlight = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    setFormError(null);
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) {
      setFieldError(fieldErrorKey(parsed.error.issues[0]?.code ?? ''));
      input.current?.focus();
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    setFieldError(null);
    try {
      await requestPasswordReset({ email: parsed.data });
      setSent(true);
    } catch (error) {
      const unavailable = error instanceof ApiError && error.code === 'EMAIL_UNAVAILABLE';
      setFormError(unavailable ? 'forgotPassword.unavailable' : errorMessageKey(error));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <main className="page">
      <h1>{t('forgotPassword.title')}</h1>
      {sent ? (
        // Форма исчезла вместе с кнопкой: фокус переходит на итог.
        <p
          ref={(node) => {
            node?.focus();
          }}
          tabIndex={-1}
          role="status"
          className="form-status"
        >
          {t('forgotPassword.sent')}
        </p>
      ) : (
        <form
          className="form"
          noValidate
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <p>{t('forgotPassword.intro')}</p>
          <FormField
            ref={input}
            id="forgot-password-email"
            label={t('forgotPassword.email')}
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
            error={fieldError ? t(fieldError) : undefined}
          />
          {formError && (
            <p role="alert" className="form-error">
              {t(formError)}
            </p>
          )}
          <button type="submit" disabled={submitting}>
            {t('forgotPassword.submit')}
          </button>
        </form>
      )}
      <p className="form-footer">
        <Link to="/login">{t('forgotPassword.loginLink')}</Link>
      </p>
    </main>
  );
}
