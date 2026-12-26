import { familyCreateInputSchema } from '@family-wishlist/shared';
import { useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';

import { ApiError } from '../api/client';
import { useCreateFamily } from '../api/families';
import { useMe } from '../auth/use-me';
import { FormField } from '../components/FormField';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';

// F12 US2, FM-2 `POST /api/families` (specs/015-multiple-families/contracts/api.md).

type FieldName = 'name' | 'displayName';
type FieldErrors = Partial<Record<FieldName, FieldErrorKey>>;

export function FamilyCreatePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: me } = useMe();
  const create = useCreateFamily();

  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState(me?.profile.displayName ?? '');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторной отправки до перерисовки кнопки.
  const inFlight = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const displayNameInput = useRef<HTMLInputElement>(null);

  function showFieldErrors(issues: readonly { path: string; code: string }[]) {
    const errors: FieldErrors = {};
    for (const { path, code } of issues) {
      if (path === 'name' || path === 'displayName') errors[path] ??= fieldErrorKey(code);
    }
    setFieldErrors(errors);
    if (errors.name) nameInput.current?.focus();
    else if (errors.displayName) displayNameInput.current?.focus();
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    setFormError(null);
    const parsed = familyCreateInputSchema.safeParse({ name, displayName });
    if (!parsed.success) {
      showFieldErrors(
        parsed.error.issues.map(({ path, code }) => ({ path: path.join('.'), code })),
      );
      return;
    }

    inFlight.current = true;
    setFieldErrors({});
    try {
      await create.mutateAsync(parsed.data);
      await navigate('/', { state: { familyOpened: true } });
    } catch (error) {
      inFlight.current = false;
      const fields = error instanceof ApiError ? (error.fields ?? []) : [];
      if (fields.length > 0) showFieldErrors(fields);
      else setFormError(errorMessageKey(error));
    }
  }

  return (
    <main className="page">
      <h1>{t('families.create.title')}</h1>
      <p>{t('families.create.intro')}</p>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <FormField
          ref={nameInput}
          id="family-create-name"
          label={t('families.create.name')}
          name="familyName"
          type="text"
          autoComplete="off"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
          error={fieldErrors.name && t(fieldErrors.name)}
        />
        <FormField
          ref={displayNameInput}
          id="family-create-display-name"
          label={t('families.displayName')}
          name="displayName"
          type="text"
          autoComplete="name"
          value={displayName}
          onChange={(event) => {
            setDisplayName(event.target.value);
          }}
          error={fieldErrors.displayName && t(fieldErrors.displayName)}
        />
        {formError && (
          <p role="alert" className="form-error">
            {t(formError)}
          </p>
        )}
        <button type="submit" disabled={create.isPending}>
          {t('families.create.submit')}
        </button>
      </form>
      <p className="form-footer">
        <Link to="/">{t('families.create.back')}</Link>
      </p>
    </main>
  );
}
