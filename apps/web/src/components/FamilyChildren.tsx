import {
  childProfileCreateInputSchema,
  childProfileManagerInputSchema,
  childProfileRenameInputSchema,
  stripInvisible,
  type ChildProfile,
} from '@family-wishlist/shared';
import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import {
  useChangeChildManager,
  useChildProfiles,
  useCreateChildProfile,
  useDeleteChildProfile,
  useRenameChildProfile,
} from '../api/children';
import { ApiError } from '../api/client';
import { useFamilyMembers } from '../api/family';
import { useMe } from '../auth/use-me';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';
import { ConfirmDialog } from './ConfirmDialog';
import { FormField } from './FormField';

// F8 US1: блок «Детские профили» страницы семьи — CH-1 список, CH-2 создание для admin
// (specs/007-child-profiles/contracts/api.md, «Страницы web», «Ключи i18n»; research.md, R-11).
// Управляющий выбирается из участников E-4, в том числе сам admin (FR-001). US6: admin в строке
// ребёнка — «Сменить управляющего» (CH-4, FR-023); после `200` — `manager.linksKept` (FR-043).
// US7: admin — «Изменить имя» (CH-3, FR-029) и «Удалить» через `ConfirmDialog` (CH-5, FR-030).
// US8: member видит все детские профили; «Изменить имя» — в строках детей, которыми управляет
// (`manager.profileId` = `Me.profile.id`, FR-029); смена управляющего, удаление и создание — только
// admin (по `Me.role`, FR-003, FR-023, FR-030). Права проверяет сервер; UI скрывает недоступное.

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

// Смена управляющего (CH-4): выбор из участников E-4, в том числе себя; по умолчанию — текущий.
// Тот же управляющий — форма закрывается без запроса.
function ManagerForm({
  child,
  onDone,
  onError,
}: {
  child: ChildProfile;
  onDone: (changed: boolean) => void;
  onError: (key: ErrorMessageKey, close: boolean) => void;
}) {
  const { t } = useTranslation();
  const selectId = useId();
  const members = useFamilyMembers();
  const change = useChangeChildManager();
  const [manager, setManager] = useState(child.manager.profileId);
  // Защита от повторной отправки до перерисовки кнопки.
  const inFlight = useRef(false);
  const select = useRef<HTMLSelectElement>(null);
  const options = members.data?.members ?? [];

  useEffect(() => {
    select.current?.focus();
  }, []);

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const parsed = childProfileManagerInputSchema.safeParse({ managerProfileId: manager });
    if (!parsed.success) return;
    if (parsed.data.managerProfileId === child.manager.profileId) {
      onDone(false);
      return;
    }
    inFlight.current = true;
    change.mutate(
      { childId: child.id, body: parsed.data },
      {
        onSuccess: () => {
          inFlight.current = false;
          onDone(true);
        },
        onError: (error) => {
          inFlight.current = false;
          const code = error instanceof ApiError ? error.code : undefined;
          // `404`, `403`: CH-1 перезапрашивается, форма закрывается.
          onError(errorMessageKey(error), code === 'NOT_FOUND' || code === 'FORBIDDEN');
        },
      },
    );
  }

  return (
    <form className="form child-manager-form" noValidate onSubmit={handleSubmit}>
      <div className="form-field">
        <label htmlFor={selectId}>{t('family.children.manager.select')}</label>
        <select
          ref={select}
          id={selectId}
          name="managerProfileId"
          value={manager}
          onChange={(event) => {
            setManager(event.target.value);
          }}
        >
          {options.map((member) => (
            <option key={member.profileId} value={member.profileId}>
              {stripInvisible(member.displayName)}
            </option>
          ))}
        </select>
      </div>
      <p className="button-row">
        <button type="submit" disabled={change.isPending || !members.isSuccess}>
          {t('family.children.manager.save')}
        </button>
        <button
          type="button"
          disabled={change.isPending}
          onClick={() => {
            onDone(false);
          }}
        >
          {t('family.children.manager.cancel')}
        </button>
      </p>
    </form>
  );
}

// Изменение имени (CH-3): поле с текущим именем; то же имя — форма закрывается без запроса.
function RenameForm({
  child,
  onDone,
  onError,
}: {
  child: ChildProfile;
  onDone: () => void;
  onError: (key: ErrorMessageKey, close: boolean) => void;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const rename = useRenameChildProfile();
  const [name, setName] = useState(() => stripInvisible(child.displayName));
  const [error, setError] = useState<NameErrorKey | undefined>();
  // Защита от повторной отправки до перерисовки кнопки.
  const inFlight = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  function showError(key: NameErrorKey) {
    setError(key);
    input.current?.focus();
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    // Проверка схемой контракта до запроса; тело — результат схемы (FR-006).
    const parsed = childProfileRenameInputSchema.safeParse({ displayName: name });
    if (!parsed.success) {
      const { displayName } = toFieldErrors(
        parsed.error.issues.map((issue) => ({
          path: String(issue.path[0] ?? ''),
          code: issue.code,
        })),
      );
      showError(displayName ?? 'family.children.errors.nameRequired');
      return;
    }
    if (parsed.data.displayName === child.displayName) {
      onDone();
      return;
    }
    inFlight.current = true;
    setError(undefined);
    rename.mutate(
      { childId: child.id, body: parsed.data },
      {
        onSuccess: () => {
          inFlight.current = false;
          onDone();
        },
        onError: (failure) => {
          inFlight.current = false;
          const fields = failure instanceof ApiError ? toFieldErrors(failure.fields ?? []) : {};
          if (fields.displayName) {
            showError(fields.displayName);
            return;
          }
          const code = failure instanceof ApiError ? failure.code : undefined;
          // `404`, `403`: CH-1 перезапрашивается, форма закрывается.
          onError(errorMessageKey(failure), code === 'NOT_FOUND' || code === 'FORBIDDEN');
        },
      },
    );
  }

  return (
    <form className="form child-rename-form" noValidate onSubmit={handleSubmit}>
      <FormField
        ref={input}
        id={inputId}
        label={t('family.children.rename.name')}
        name="displayName"
        type="text"
        autoComplete="off"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
        }}
        error={error ? t(error) : undefined}
      />
      <p className="button-row">
        <button type="submit" disabled={rename.isPending}>
          {t('family.children.rename.save')}
        </button>
        <button type="button" disabled={rename.isPending} onClick={onDone}>
          {t('family.children.rename.cancel')}
        </button>
      </p>
    </form>
  );
}

type EditKind = 'rename' | 'manager';

function ChildRow({
  child,
  isAdmin,
  canRename,
  editing,
  onEdit,
  onDone,
  onError,
  onDelete,
}: {
  child: ChildProfile;
  isAdmin: boolean;
  canRename: boolean;
  editing: EditKind | null;
  onEdit: (kind: EditKind) => void;
  onDone: (changed: boolean) => void;
  onError: (key: ErrorMessageKey, close: boolean) => void;
  onDelete: (opener: HTMLButtonElement) => void;
}) {
  const { t } = useTranslation();
  const nameId = useId();
  const renameAction = useRef<HTMLButtonElement>(null);
  const managerAction = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(editing);

  // Форма закрыта — фокус на кнопку, с которой её открыли (N-UX-02).
  useEffect(() => {
    if (wasEditing.current && !editing) {
      (wasEditing.current === 'rename' ? renameAction : managerAction).current?.focus();
    }
    wasEditing.current = editing;
  }, [editing]);

  return (
    <li className="item-row">
      <div className="member-info">
        <bdi id={nameId} className="member-name">
          {stripInvisible(child.displayName)}
        </bdi>
        <ManagerName name={child.manager.displayName} />
      </div>
      {(canRename || isAdmin) && !editing && (
        <div className="button-row member-actions">
          {canRename && (
            <button
              ref={renameAction}
              type="button"
              aria-describedby={nameId}
              onClick={() => {
                onEdit('rename');
              }}
            >
              {t('family.children.rename.action')}
            </button>
          )}
          {isAdmin && (
            <>
              <button
                ref={managerAction}
                type="button"
                aria-describedby={nameId}
                onClick={() => {
                  onEdit('manager');
                }}
              >
                {t('family.children.manager.action')}
              </button>
              <button
                type="button"
                aria-describedby={nameId}
                onClick={(event) => {
                  onDelete(event.currentTarget);
                }}
              >
                {t('family.children.delete.action')}
              </button>
            </>
          )}
        </div>
      )}
      {canRename && editing === 'rename' && (
        <RenameForm
          child={child}
          onDone={() => {
            onDone(false);
          }}
          onError={onError}
        />
      )}
      {isAdmin && editing === 'manager' && (
        <ManagerForm child={child} onDone={onDone} onError={onError} />
      )}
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
  const removeChild = useDeleteChildProfile();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const isAdmin = me?.role === 'admin';
  // Одна открытая форма за раз; сообщение блока — итог последнего действия.
  const [editing, setEditing] = useState<{ childId: string; kind: EditKind } | null>(null);
  const [notice, setNotice] = useState<'linksKept' | null>(null);
  const [actionError, setActionError] = useState<ErrorMessageKey | null>(null);
  const [deleting, setDeleting] = useState<ChildProfile | null>(null);
  // Фокус после диалога: кнопка «Удалить» строки; после удаления строки нет — заголовок блока.
  const focusAfterDialog = useRef<HTMLElement | null>(null);

  function startEdit(childId: string, kind: EditKind) {
    setNotice(null);
    setActionError(null);
    setEditing({ childId, kind });
  }

  function finishEdit(changed: boolean) {
    setEditing(null);
    if (changed) setNotice('linksKept');
  }

  function failEdit(key: ErrorMessageKey, close: boolean) {
    setActionError(key);
    if (close) setEditing(null);
  }

  function startDelete(child: ChildProfile, opener: HTMLButtonElement) {
    setNotice(null);
    setActionError(null);
    setEditing(null);
    focusAfterDialog.current = opener;
    setDeleting(child);
  }

  function confirmDelete(child: ChildProfile) {
    if (removeChild.isPending) return;
    removeChild.mutate(child.id, {
      onSuccess: () => {
        focusAfterDialog.current = heading.current;
        setDeleting(null);
      },
      onError: (error) => {
        setActionError(errorMessageKey(error));
        setDeleting(null);
      },
    });
  }

  return (
    <section className="settings-section">
      <h2 ref={heading} id={headingId} tabIndex={-1}>
        {t('family.children.title')}
      </h2>
      {children.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {children.status === 'error' && (
        <p role="alert" className="form-error">
          {t('errors.generic')}
        </p>
      )}
      {notice && <p role="status">{t(`family.children.manager.${notice}`)}</p>}
      {actionError && (
        <p role="alert" className="form-error">
          {t(actionError)}
        </p>
      )}
      {children.status === 'success' &&
        (children.data.children.length === 0 ? (
          <p>{t('family.children.empty')}</p>
        ) : (
          <ul className="item-list" aria-labelledby={headingId}>
            {children.data.children.map((child) => {
              // admin — у каждого ребёнка; member — только у детей, которыми управляет (FR-029).
              const canRename =
                isAdmin || (me != null && child.manager.profileId === me.profile.id);
              const editKind = editing?.childId === child.id ? editing.kind : null;
              const allowed = editKind === 'rename' ? canRename : isAdmin;
              return (
                <ChildRow
                  key={child.id}
                  child={child}
                  isAdmin={isAdmin}
                  canRename={canRename}
                  editing={allowed ? editKind : null}
                  onEdit={(kind) => {
                    startEdit(child.id, kind);
                  }}
                  onDone={finishEdit}
                  onError={failEdit}
                  onDelete={(opener) => {
                    startDelete(child, opener);
                  }}
                />
              );
            })}
          </ul>
        ))}
      {isAdmin && <CreateChildForm />}
      {deleting && (
        <ConfirmDialog
          title={t('family.children.delete.confirmTitle', {
            name: stripInvisible(deleting.displayName),
          })}
          confirmLabel={t('family.children.delete.confirm')}
          cancelLabel={t('family.children.delete.cancel')}
          busy={removeChild.isPending}
          restoreFocusTo={focusAfterDialog}
          onConfirm={() => {
            confirmDelete(deleting);
          }}
          onCancel={() => {
            if (!removeChild.isPending) setDeleting(null);
          }}
        >
          <p>
            {t('family.children.delete.confirmText', {
              name: stripInvisible(deleting.displayName),
            })}
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
