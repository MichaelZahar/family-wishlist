import { familyRenameInputSchema } from '@family-wishlist/shared';
import { useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '../api/client';
import { useRenameFamily } from '../api/family';
import { FormField } from '../components/FormField';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';

// F7 US6, E-13 `PATCH /api/family` (specs/005-admin-panel/contracts/api.md, «Страницы web»,
// «Ошибки полей формы»; research.md, R-11). Форму показывает только admin (FR-034).

type NameErrorKey = FieldErrorKey | 'family.rename.errors.nameRequired';

// contracts/api.md, «Ошибки полей формы».
function nameErrorKey(code: string): NameErrorKey {
  if (code === 'too_small') return 'family.rename.errors.nameRequired';
  return fieldErrorKey(code);
}

interface FamilyRenameFormProps {
  currentName: string;
}

export function FamilyRenameForm({ currentName }: FamilyRenameFormProps) {
  const { t } = useTranslation();
  const rename = useRenameFamily();
  const [name, setName] = useState(currentName);
  // Ревью T062, R-6: новое название из E-2 (переименование в другой вкладке или другим admin)
  // попадает в поле. Без перемонтирования: сообщение `family.rename.saved` после `200` остаётся.
  const [shownName, setShownName] = useState(currentName);
  if (currentName !== shownName) {
    setShownName(currentName);
    setName(currentName);
  }
  const [nameError, setNameError] = useState<NameErrorKey | null>(null);
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [saved, setSaved] = useState(false);
  // Защита от повторной отправки до перерисовки кнопки.
  const inFlight = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);

  function showNameError(key: NameErrorKey) {
    setNameError(key);
    nameInput.current?.focus();
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    setSaved(false);
    setFormError(null);
    // Проверка схемой контракта до запроса; тело — ровно `{ name }` после обрезки (FR-028).
    const parsed = familyRenameInputSchema.safeParse({ name });
    if (!parsed.success) {
      showNameError(nameErrorKey(parsed.error.issues[0]?.code ?? ''));
      return;
    }

    inFlight.current = true;
    setNameError(null);
    rename.mutate(
      { name: parsed.data.name },
      {
        onSuccess: (family) => {
          inFlight.current = false;
          setName(family.name);
          setSaved(true);
        },
        onError: (error) => {
          inFlight.current = false;
          const field =
            error instanceof ApiError
              ? error.fields?.find((item) => item.path === 'name')
              : undefined;
          if (field) {
            showNameError(nameErrorKey(field.code));
            return;
          }
          setFormError(errorMessageKey(error));
        },
      },
    );
  }

  return (
    <form className="form" noValidate onSubmit={handleSubmit}>
      <FormField
        ref={nameInput}
        id="family-rename-name"
        label={t('family.rename.label')}
        name="familyName"
        type="text"
        autoComplete="off"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setSaved(false);
        }}
        error={nameError ? t(nameError) : undefined}
      />
      <button type="submit" disabled={rename.isPending}>
        {t('family.rename.save')}
      </button>
      {saved && (
        <p role="status" className="form-status">
          {t('family.rename.saved')}
        </p>
      )}
      {formError && (
        <p role="alert" className="form-error">
          {t(formError)}
        </p>
      )}
    </form>
  );
}
