import {
  invitationAcceptBodySchema,
  invitationLookupBodySchema,
  familyJoinInputSchema,
  invitationLookupResponseSchema,
  meSchema,
  type InvitationLookupResponse,
  type Me,
} from '@family-wishlist/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  useEffect,
  useRef,
  useState,
  type HTMLInputAutoCompleteAttribute,
  type SubmitEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';

import { ApiError, apiFetch } from '../api/client';
import { useJoinFamily } from '../api/families';
import { loginStateFor } from '../auth/after-login';
import { removePreviousSessionCache } from '../auth/session-cache';
import { notifySessionChanged } from '../auth/session-channel';
import { meQueryKey, useMe } from '../auth/use-me';
import { FormField } from '../components/FormField';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';

// User Story 3: E-9 `POST /api/invitations/lookup`, E-10 `POST /api/invitations/accept`
// (contracts/api.md). Токен — из фрагмента `/invite#<token>`, на сервер — только в теле `POST`
// (ADR-007; research.md, R-3); в кэш запросов и хранилища не попадает.

const FIELDS = [
  { name: 'email', label: 'invite.email', type: 'email', autoComplete: 'email' },
  { name: 'password', label: 'invite.password', type: 'password', autoComplete: 'new-password' },
  { name: 'displayName', label: 'invite.displayName', type: 'text', autoComplete: 'name' },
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

type LookupState =
  | { status: 'pending' }
  | { status: 'ready'; familyName: string }
  | { status: 'error'; message: ErrorMessageKey };

const EMPTY_VALUES: Record<FieldName, string> = { email: '', password: '', displayName: '' };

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

// FR-009: повреждённый токен — тот же отказ, что истёкший.
function lookupErrorKey(error: unknown): ErrorMessageKey {
  if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') {
    return 'errors.invitationInvalid';
  }
  return errorMessageKey(error);
}

interface AcceptFormProps {
  token: string;
}

function AcceptForm({ token }: AcceptFormProps) {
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

    const parsed = invitationAcceptBodySchema.safeParse({
      ...values,
      token,
      language: i18n.language,
    });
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
      const body = await apiFetch<unknown>('/api/invitations/accept', {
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
            id={`invite-${field.name}`}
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
        {t('invite.submit')}
      </button>
    </form>
  );
}

// F12 US1, FM-4 `POST /api/families/join`: вошедший вступает со своим аккаунтом.
function JoinForm({ token, me }: AcceptFormProps & { me: Me }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const join = useJoinFamily();
  const [displayName, setDisplayName] = useState(me.profile.displayName);
  const [nameError, setNameError] = useState<FieldErrorKey | null>(null);
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const inFlight = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);

  function showNameError(code: string) {
    setNameError(fieldErrorKey(code));
    nameInput.current?.focus();
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    setNameError(null);
    setFormError(null);
    const parsed = familyJoinInputSchema.safeParse({ token, displayName });
    if (!parsed.success) {
      showNameError(parsed.error.issues[0]?.code ?? '');
      return;
    }

    inFlight.current = true;
    try {
      await join.mutateAsync(parsed.data);
      await navigate('/', { replace: true, state: { familyOpened: true } });
    } catch (error) {
      inFlight.current = false;
      const field =
        error instanceof ApiError
          ? error.fields?.find(({ path }) => path === 'displayName')
          : undefined;
      if (field) showNameError(field.code);
      else setFormError(errorMessageKey(error));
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
      <FormField
        ref={nameInput}
        id="invite-join-name"
        label={t('families.displayName')}
        name="displayName"
        type="text"
        autoComplete="name"
        value={displayName}
        onChange={(event) => {
          setDisplayName(event.target.value);
        }}
        error={nameError ? t(nameError) : undefined}
      />
      {formError && (
        <p role="alert" className="form-error">
          {t(formError)}
        </p>
      )}
      <button type="submit" disabled={join.isPending}>
        {t('invite.join.submit')}
      </button>
    </form>
  );
}

export function InvitePage() {
  const { t } = useTranslation();
  // Пока `me` не загружен, форма не выбрана; ошибка запроса — как без сессии.
  const { data: me, isPending: mePending } = useMe();
  const { hash } = useLocation();
  // Токен читается из фрагмента один раз при открытии страницы.
  const [token] = useState(() => hash.slice(1));
  const tokenIsValid = invitationLookupBodySchema.safeParse({ token }).success;

  const [lookup, setLookup] = useState<LookupState>(() =>
    tokenIsValid ? { status: 'pending' } : { status: 'error', message: 'errors.invitationInvalid' },
  );
  // Один запрос E-9 на открытие страницы, в том числе при повторном запуске эффекта.
  const lookupRequest = useRef<Promise<InvitationLookupResponse> | null>(null);

  useEffect(() => {
    if (!tokenIsValid) return;
    let active = true;
    lookupRequest.current ??= apiFetch<unknown>('/api/invitations/lookup', {
      method: 'POST',
      body: { token },
    }).then((data) => invitationLookupResponseSchema.parse(data));
    void lookupRequest.current.then(
      ({ familyName }) => {
        if (active) setLookup({ status: 'ready', familyName });
      },
      (error: unknown) => {
        if (active) setLookup({ status: 'error', message: lookupErrorKey(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [token, tokenIsValid]);

  return (
    <main className="page">
      <h1>{t('invite.title')}</h1>
      {(lookup.status === 'pending' || (lookup.status === 'ready' && mePending)) && (
        <p role="status">{t('app.loading')}</p>
      )}
      {lookup.status === 'error' && (
        <p role="alert" className="form-error">
          {t(lookup.message)}
        </p>
      )}
      {lookup.status === 'ready' && me && (
        <>
          <p>{t('invite.join.intro', { familyName: lookup.familyName, email: me.user.email })}</p>
          <JoinForm token={token} me={me} />
          <p className="form-footer">
            <Link to="/">{t('invite.join.decline')}</Link>
          </p>
        </>
      )}
      {lookup.status === 'ready' && !me && !mePending && (
        <>
          <p>{t('invite.intro', { familyName: lookup.familyName })}</p>
          <AcceptForm token={token} />
          <p className="form-footer">
            <Link to="/login" state={loginStateFor(token)}>
              {t('invite.signIn')}
            </Link>
          </p>
        </>
      )}
    </main>
  );
}
