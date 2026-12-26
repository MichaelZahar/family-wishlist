import { meSchema, registerBodySchema } from '@family-wishlist/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type HTMLInputAutoCompleteAttribute, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';

import { ApiError, apiFetch } from '../api/client';
import { removePreviousSessionCache } from '../auth/session-cache';
import { notifySessionChanged } from '../auth/session-channel';
import { meQueryKey } from '../auth/use-me';
import { FormField } from '../components/FormField';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';

// User Story 1, E-1 `POST /api/register` (contracts/api.md).

const FIELDS = [
  { name: 'email', label: 'register.email', type: 'email', autoComplete: 'email' },
  { name: 'password', label: 'register.password', type: 'password', autoComplete: 'new-password' },
  { name: 'displayName', label: 'register.displayName', type: 'text', autoComplete: 'name' },
  { name: 'familyName', label: 'register.familyName', type: 'text', autoComplete: 'organization' },
] as const satisfies readonly {
  name: string;
  label: string;
  type: string;
  autoComplete: HTMLInputAutoCompleteAttribute;
}[];

type FieldName = (typeof FIELDS)[number]['name'];
type FieldMessageKey = FieldErrorKey | 'register.passwordTooShort' | 'errors.emailTaken';
type FieldErrors = Partial<Record<FieldName, FieldMessageKey>>;

interface Issue {
  path: string;
  code: string;
}

const EMPTY_VALUES: Record<FieldName, string> = {
  email: '',
  password: '',
  displayName: '',
  familyName: '',
};

function isFieldName(path: string): path is FieldName {
  return FIELDS.some((field) => field.name === path);
}

function fieldMessageKey(field: FieldName, code: string): FieldMessageKey {
  // FR-004: о минимальной длине пароля сообщается числом.
  if (field === 'password' && code === 'too_small') return 'register.passwordTooShort';
  return fieldErrorKey(code);
}

// Первая ошибка каждого поля формы; `unassigned` — есть ошибка вне полей формы.
function collectFieldErrors(issues: readonly Issue[]): {
  errors: FieldErrors;
  unassigned: boolean;
} {
  const errors: FieldErrors = {};
  let unassigned = false;
  for (const { path, code } of issues) {
    if (!isFieldName(path)) unassigned = true;
    else errors[path] ??= fieldMessageKey(path, code);
  }
  return { errors, unassigned };
}

export function RegisterPage() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [values, setValues] = useState(EMPTY_VALUES);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Защита от повторной отправки до перерисовки кнопки.
  const inFlight = useRef(false);
  const inputs = useRef<Partial<Record<FieldName, HTMLInputElement | null>>>({});

  function showFieldErrors(errors: FieldErrors) {
    setFieldErrors(errors);
    const first = FIELDS.find((field) => errors[field.name]);
    if (first) inputs.current[first.name]?.focus();
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    const parsed = registerBodySchema.safeParse({ ...values, language: i18n.language });
    if (!parsed.success) {
      const { errors, unassigned } = collectFieldErrors(
        parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), code: issue.code })),
      );
      setFormError(unassigned ? 'errors.generic' : null);
      showFieldErrors(errors);
      return;
    }

    inFlight.current = true;
    setSubmitting(true);
    setFormError(null);
    setFieldErrors({});
    try {
      // Тело ответа проверяется по контракту до записи в кэш `me`: непроверенное тело
      // открыло бы защищённые страницы.
      const body = await apiFetch<unknown>('/api/register', {
        method: 'POST',
        body: parsed.data,
      });
      // Cookie уже сменилась, даже если тело ответа не пройдёт контракт (F6, T043-1).
      notifySessionChanged();
      const me = meSchema.parse(body);
      removePreviousSessionCache(queryClient);
      queryClient.setQueryData(meQueryKey, me);
      await navigate('/', { replace: true });
    } catch (error) {
      inFlight.current = false;
      setSubmitting(false);
      // U-3: «email уже занят» — ошибка поля email, а не всей формы.
      if (error instanceof ApiError && error.code === 'EMAIL_TAKEN') {
        showFieldErrors({ email: 'errors.emailTaken' });
        return;
      }
      const fields = error instanceof ApiError ? (error.fields ?? []) : [];
      const { errors, unassigned } = collectFieldErrors(fields);
      if (unassigned || fields.length === 0) setFormError(errorMessageKey(error));
      showFieldErrors(errors);
    }
  }

  return (
    <main className="page">
      <h1>{t('register.title')}</h1>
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
              id={`register-${field.name}`}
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
          {t('register.submit')}
        </button>
      </form>
      <p className="form-footer">
        <Link to="/login">{t('register.loginLink')}</Link>
      </p>
    </main>
  );
}
