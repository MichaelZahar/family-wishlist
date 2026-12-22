import {
  childProfileCreateInputSchema,
  stripInvisible,
  type ChildProfile,
} from '@family-wishlist/shared';
import { useId, useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { useChildProfiles, useCreateChildProfile } from '../api/children';
import { ApiError } from '../api/client';
import { useFamilyMembers } from '../api/family';
import { useMe } from '../auth/use-me';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';
import { FormField } from './FormField';

// F8 US1: блок «Детские профили» страницы семьи — CH-1 список, CH-2 создание для admin
// (specs/007-child-profiles/contracts/api.md, «Страницы web», «Ключи i18n»; research.md, R-11).
// Управляющий выбирается из участников E-4, в том числе сам admin (FR-001). Изменение имени,
// смена управляющего и удаление — US6…US8.

// Разделитель шаблона: в переводах и отображаемых именах его нет.
const SLOT = '\u0000';

type NameErrorKey = FieldErrorKey | 'family.children.errors.nameRequired';

// contracts/api.md F7, «Ошибки полей формы»: пустое имя — свой текст, остальное — по коду.
function nameErrorKey(code: string): NameErrorKey {
  if (code === 'too_small') return 'family.children.errors.nameRequired';
  return fieldErrorKey(code);
}

interface FieldErrors {
  displayName?: NameErrorKey;
  managerProfileId?: FieldErrorKey;
}

function toFieldErrors(issues: readonly { path: string; code: string }[]): FieldErrors {
  const errors: FieldErrors = {};
  for (const { path, code } of issues) {
    if (path === 'displayName') errors.displayName ??= nameErrorKey(code);
    if (path === 'managerProfileId') errors.managerProfileId ??= fieldErrorKey(code);
  }
  return errors;
}

// «Управляющий: {{name}}» с именем в `<bdi>` (F5 R-17).
function ManagerName({ name }: { name: string }) {
  const { t } = useTranslation();
  const [before = '', after = ''] = t('family.children.managerName', { name: SLOT }).split(SLOT);
  return (
    <span className="member-role">
      {before}
      <bdi>{stripInvisible(name)}</bdi>
      {after}
    </span>
  );
}

function ChildRow({ child }: { child: ChildProfile }) {
  return (
    <li className="item-row">
      <div className="member-info">
        <bdi className="member-name">{stripInvisible(child.displayName)}</bdi>
        <ManagerName name={child.manager.displayName} />
      </div>
    </li>
  );
}

function CreateChildForm() {
  const { t } = useTranslation();
  const idPrefix = useId();
  const nameId = `${idPrefix}-name`;
  const managerId = `${idPrefix}-manager`;
  const managerErrorId = `${managerId}-error`;

  const members = useFamilyMembers();
  const create = useCreateChildProfile();
  const [name, setName] = useState('');
  const [manager, setManager] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторной отправки до перерисовки кнопки.
  const inFlight = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const managerSelect = useRef<HTMLSelectElement>(null);

  const options = members.data?.members ?? [];
  // До выбора — первый участник E-4.
  const selectedManager = manager || (options[0]?.profileId ?? '');

  function showFieldErrors(next: FieldErrors) {
    setErrors(next);
    if (next.displayName) nameInput.current?.focus();
    else if (next.managerProfileId) managerSelect.current?.focus();
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    setFormError(null);
    // Проверка схемой контракта до запроса; тело — результат схемы (FR-006).
    const parsed = childProfileCreateInputSchema.safeParse({
      displayName: name,
      managerProfileId: selectedManager,
    });
    if (!parsed.success) {
      showFieldErrors(
        toFieldErrors(
          parsed.error.issues.map((issue) => ({
            path: String(issue.path[0] ?? ''),
            code: issue.code,
          })),
        ),
      );
      return;
    }

    inFlight.current = true;
    setErrors({});
    create.mutate(parsed.data, {
      onSuccess: () => {
        inFlight.current = false;
        setName('');
      },
      onError: (error) => {
        inFlight.current = false;
        const fields = error instanceof ApiError ? toFieldErrors(error.fields ?? []) : {};
        if (fields.displayName || fields.managerProfileId) {
          showFieldErrors(fields);
          return;
        }
        setFormError(errorMessageKey(error));
      },
    });
  }

  const managerError = errors.managerProfileId ? t(errors.managerProfileId) : undefined;

  return (
    <form className="form" noValidate onSubmit={handleSubmit}>
      <h3>{t('family.children.create.title')}</h3>
      {formError && (
        <p role="alert" className="form-error">
          {t(formError)}
        </p>
      )}
      <FormField
        ref={nameInput}
        id={nameId}
        label={t('family.children.create.name')}
        name="displayName"
        type="text"
        autoComplete="off"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
        }}
        error={errors.displayName ? t(errors.displayName) : undefined}
      />
      <div className="form-field">
        <label htmlFor={managerId}>{t('family.children.create.manager')}</label>
        <select
          ref={managerSelect}
          id={managerId}
          name="managerProfileId"
          value={selectedManager}
          onChange={(event) => {
            setManager(event.target.value);
          }}
          aria-invalid={managerError ? true : undefined}
          aria-describedby={managerError ? managerErrorId : undefined}
        >
          {options.map((member) => (
            <option key={member.profileId} value={member.profileId}>
              {stripInvisible(member.displayName)}
            </option>
          ))}
        </select>
        {managerError && (
          <p id={managerErrorId} role="alert" className="form-error">
            {managerError}
          </p>
        )}
      </div>
      <button type="submit" disabled={create.isPending}>
        {t('family.children.create.submit')}
      </button>
    </form>
  );
}

export function FamilyChildren() {
  const { t } = useTranslation();
  const { data: me } = useMe();
  const children = useChildProfiles();
  const headingId = useId();
  const isAdmin = me?.role === 'admin';

  return (
    <section className="settings-section">
      <h2 id={headingId}>{t('family.children.title')}</h2>
      {children.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {children.status === 'error' && (
        <p role="alert" className="form-error">
          {t('errors.generic')}
        </p>
      )}
      {children.status === 'success' &&
        (children.data.children.length === 0 ? (
          <p>{t('family.children.empty')}</p>
        ) : (
          <ul className="item-list" aria-labelledby={headingId}>
            {children.data.children.map((child) => (
              <ChildRow key={child.id} child={child} />
            ))}
          </ul>
        ))}
      {isAdmin && <CreateChildForm />}
    </section>
  );
}
