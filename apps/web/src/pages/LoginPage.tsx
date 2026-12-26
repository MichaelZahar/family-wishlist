import { emailSchema } from '@family-wishlist/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type HTMLInputAutoCompleteAttribute, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';

import { authClient } from '../api/auth-client';
import { afterLogin } from '../auth/after-login';
import { removePreviousSessionCache } from '../auth/session-cache';
import { notifySessionChanged } from '../auth/session-channel';
import { meQueryKey } from '../auth/use-me';
import { FormField } from '../components/FormField';
import { GoogleSignIn } from '../components/GoogleSignIn';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';

// User Story 2, B-1 `POST /api/auth/sign-in/email` (contracts/api.md, «Страницы web»; R-20).

const FIELDS = [
  { name: 'email', label: 'login.email', type: 'email', autoComplete: 'email' },
  { name: 'password', label: 'login.password', type: 'password', autoComplete: 'current-password' },
] as const satisfies readonly {
  name: string;
  label: string;
  type: string;
  autoComplete: HTMLInputAutoCompleteAttribute;
}[];

type FieldName = (typeof FIELDS)[number]['name'];
type FieldErrors = Partial<Record<FieldName, FieldErrorKey>>;

const EMPTY_VALUES: Record<FieldName, string> = { email: '', password: '' };

export function LoginPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  const [values, setValues] = useState(EMPTY_VALUES);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Защита от повторной отправки до перерисовки кнопки.
  const inFlight = useRef(false);
  const inputs = useRef<Partial<Record<FieldName, HTMLInputElement | null>>>({});

  // FR-018: ошибка входа не указывает на поле. Пароль в поле не остаётся, email сохраняется.
  function showFormError(error: unknown) {
    inFlight.current = false;
    setSubmitting(false);
    setFormError(errorMessageKey(error));
    setValues((current) => ({ ...current, password: '' }));
    inputs.current.password?.focus();
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    // R-20: email приводится к типу `Email` до запроса. Пароль не обрезается и проверяется
    // только на непустоту: его длина — не причина отличать отказ от неверного пароля (FR-018).
    const email = emailSchema.safeParse(values.email);
    const errors: FieldErrors = {};
    if (!email.success) errors.email = fieldErrorKey(email.error.issues[0]?.code ?? '');
    if (values.password === '') errors.password = 'errors.validation.too_small';
    if (!email.success || errors.password) {
      setFormError(null);
      setFieldErrors(errors);
      const first = FIELDS.find((field) => errors[field.name]);
      if (first) inputs.current[first.name]?.focus();
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    setFormError(null);
    setFieldErrors({});
    try {
      const { error } = await authClient.signIn.email({
        email: email.data,
        password: values.password,
      });
      if (error) {
        showFormError(error);
        return;
      }
      notifySessionChanged();
      removePreviousSessionCache(queryClient);
      // Сброс кеша `me`: прежнее «сессии нет» заменяется ответом E-2.
      await queryClient.invalidateQueries({ queryKey: meQueryKey });
      await navigate(afterLogin(location.state), { replace: true });
    } catch (error) {
      // Сетевую ошибку `authClient` бросает.
      showFormError(error);
    }
  }

  return (
    <main className="page">
      <h1>{t('login.title')}</h1>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        {FIELDS.map((field) => {
          const error = fieldErrors[field.name];
          return (
            <FormField
              key={field.name}
              ref={(element) => {
                inputs.current[field.name] = element;
              }}
              id={`login-${field.name}`}
              label={t(field.label)}
              name={field.name}
              type={field.type}
              autoComplete={field.autoComplete}
              value={values[field.name]}
              onChange={(event) => {
                const { value } = event.target;
                setValues((current) => ({ ...current, [field.name]: value }));
              }}
              error={error && t(error)}
            />
          );
        })}
        {formError && (
          <p role="alert" className="form-error">
            {t(formError)}
          </p>
        )}
        <button type="submit" disabled={submitting}>
          {t('login.submit')}
        </button>
      </form>
      <GoogleSignIn />
      <p className="form-footer">
        <Link to="/forgot-password">{t('login.forgotLink')}</Link>
      </p>
      <p className="form-footer">
        <Link to="/register">{t('login.registerLink')}</Link>
      </p>
    </main>
  );
}
