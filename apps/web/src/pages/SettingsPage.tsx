import {
  displayNameSchema,
  meSchema,
  type Language,
  type Me,
  type UpdateMeBody,
} from '@family-wishlist/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError, apiFetch } from '../api/client';
import { familyMembersQueryKey } from '../api/query-keys';
import { meQueryKey, useMe } from '../auth/use-me';
import { EmailSettingsBlock } from '../components/EmailSettingsBlock';
import { FormField } from '../components/FormField';
import { GoogleSettingsBlock } from '../components/GoogleSettingsBlock';
import { SUPPORTED_LANGUAGES } from '../i18n';
import {
  errorMessageKey,
  fieldErrorKey,
  type ErrorMessageKey,
  type FieldErrorKey,
} from '../i18n/error-message';
import { InstallBlock } from '../pwa/InstallBlock';

// User Story 5, E-3 `PATCH /api/me` (contracts/api.md; research.md, R-11).

async function updateMe(body: UpdateMeBody): Promise<Me> {
  return meSchema.parse(await apiFetch<unknown>('/api/me', { method: 'PATCH', body }));
}

function isLanguage(value: string): value is Language {
  return SUPPORTED_LANGUAGES.some((language) => language === value);
}

interface SettingsFormProps {
  me: Me;
}

function SettingsForm({ me }: SettingsFormProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  const [displayName, setDisplayName] = useState(me.profile.displayName);
  const [nameError, setNameError] = useState<FieldErrorKey | null>(null);
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [saved, setSaved] = useState(false);
  // Запрос E-3 идёт: имя и язык сохраняются по одному, ответы не перекрывают друг друга.
  const [busy, setBusy] = useState(false);
  // Язык, выбранный до ответа сервера.
  const [pendingLanguage, setPendingLanguage] = useState<Language | null>(null);
  // Защита от повторной отправки до перерисовки.
  const inFlight = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);

  function showNameError(key: FieldErrorKey) {
    setNameError(key);
    nameInput.current?.focus();
  }

  // F12: пока ответ шёл, могла открыться другая семья.
  function storeMe(updated: Me) {
    queryClient.setQueryData<Me | null>(meQueryKey, (current) =>
      current && current.family.id !== updated.family.id ? current : updated,
    );
  }

  async function handleSaveName(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;

    setSaved(false);
    setFormError(null);
    const parsed = displayNameSchema.safeParse(displayName);
    if (!parsed.success) {
      showNameError(fieldErrorKey(parsed.error.issues[0]?.code ?? ''));
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setNameError(null);
    try {
      const updated = await updateMe({ displayName: parsed.data });
      storeMe(updated);
      // Новое имя должно дойти до списка участников семьи (US5-2).
      void queryClient.invalidateQueries({ queryKey: familyMembersQueryKey });
      setDisplayName(updated.profile.displayName);
      setSaved(true);
    } catch (error) {
      const field =
        error instanceof ApiError
          ? error.fields?.find((item) => item.path === 'displayName')
          : undefined;
      if (field) showNameError(fieldErrorKey(field.code));
      else setFormError(errorMessageKey(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  // FR-028: язык интерфейса меняется сразу; при отказе сервера возвращается язык профиля.
  async function handleLanguageChange(language: Language) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setSaved(false);
    setFormError(null);
    setPendingLanguage(language);
    try {
      await i18n.changeLanguage(language);
      storeMe(await updateMe({ language }));
    } catch (error) {
      await i18n.changeLanguage(me.profile.language);
      setFormError(errorMessageKey(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
      setPendingLanguage(null);
    }
  }

  return (
    <>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          void handleSaveName(event);
        }}
      >
        <FormField
          ref={nameInput}
          id="settings-display-name"
          label={t('settings.displayName')}
          name="displayName"
          type="text"
          autoComplete="name"
          value={displayName}
          onChange={(event) => {
            setDisplayName(event.target.value);
            setSaved(false);
          }}
          error={nameError ? t(nameError) : undefined}
        />
        <button type="submit" disabled={busy}>
          {t('settings.save')}
        </button>
        {saved && (
          <p role="status" className="form-status">
            {t('settings.saved')}
          </p>
        )}
      </form>
      <div className="form settings-section">
        <div className="form-field">
          <label htmlFor="settings-language">{t('settings.language')}</label>
          <select
            id="settings-language"
            name="language"
            value={pendingLanguage ?? me.profile.language}
            disabled={busy}
            onChange={(event) => {
              const { value } = event.target;
              if (isLanguage(value)) void handleLanguageChange(value);
            }}
          >
            {SUPPORTED_LANGUAGES.map((language) => (
              <option key={language} value={language} lang={language}>
                {t(`settings.languages.${language}`)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {formError && (
        <p role="alert" className="form-error">
          {t(formError)}
        </p>
      )}
    </>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const { data: me } = useMe();
  const deleteAccountTitleId = useId();

  return (
    <main className="page">
      <h1>{t('settings.title')}</h1>
      {me && <SettingsForm me={me} />}
      {me && <EmailSettingsBlock email={me.user.email} />}
      {me && <GoogleSettingsBlock email={me.user.email} />}
      <InstallBlock />
      {/* F7 US7 (FR-031; specs/005-admin-panel/research.md, R-11): процедура удаления аккаунта
          через admin семьи; действия самоудаления нет. Одинаков для member и admin. */}
      <section className="settings-section" aria-labelledby={deleteAccountTitleId}>
        <h2 id={deleteAccountTitleId}>{t('settings.deleteAccount.title')}</h2>
        <p>{t('settings.deleteAccount.text')}</p>
      </section>
    </main>
  );
}
