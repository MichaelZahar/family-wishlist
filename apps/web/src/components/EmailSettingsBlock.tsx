import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useEmailSettings, useSetEmails } from '../api/emails';
import { errorMessageKey } from '../i18n/error-message';

// Блок «Письма» на `/settings` (F10, US1; R-MAIL-01, R-MAIL-02, R-MAIL-11).
export function EmailSettingsBlock({ email }: { email: string }) {
  const { t } = useTranslation();
  const titleId = useId();
  const settings = useEmailSettings();
  const setEmails = useSetEmails();

  const status = settings.data?.status;
  const error = setEmails.error ?? settings.error;
  // Без настройки включить нельзя, а выключить прежнее согласие можно.
  const canEnable = settings.data?.available === true && status !== 'active';

  // Нажатая кнопка исчезает вместе с прежним состоянием: фокус переходит на заголовок блока.
  const title = useRef<HTMLHeadingElement>(null);
  const acted = useRef(false);
  useEffect(() => {
    if (acted.current && document.activeElement === document.body) title.current?.focus();
    acted.current = false;
  }, [status]);

  // Кнопки не выключаются через `disabled` на время запроса: выключенная кнопка теряет фокус.
  function change(enabled: boolean) {
    if (setEmails.isPending) return;
    acted.current = true;
    setEmails.mutate(enabled);
  }

  return (
    <section className="settings-section" aria-labelledby={titleId}>
      <h2 id={titleId} ref={title} tabIndex={-1}>
        {t('settings.emails.title')}
      </h2>
      <p>{t('settings.emails.text')}</p>
      {settings.data?.available === false && <p>{t('settings.emails.unavailable')}</p>}
      <p role="status">
        {status !== undefined &&
          (settings.data?.available === true || status !== 'off') &&
          t(`settings.emails.${status}`, { email })}
      </p>
      {error && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(error))}
        </p>
      )}
      <div className="button-row">
        {canEnable && (
          <button
            key="enable"
            type="button"
            aria-disabled={setEmails.isPending}
            onClick={() => {
              change(true);
            }}
          >
            {t(status === 'pending' ? 'settings.emails.resend' : 'settings.emails.enable')}
          </button>
        )}
        {status !== undefined && status !== 'off' && (
          <button
            key="disable"
            type="button"
            aria-disabled={setEmails.isPending}
            onClick={() => {
              change(false);
            }}
          >
            {t('settings.emails.disable')}
          </button>
        )}
      </div>
    </section>
  );
}
