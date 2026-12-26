import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useGoogleError, useGoogleStatus, useGoToGoogle, useUnlinkGoogle } from '../api/google';
import { errorMessageKey } from '../i18n/error-message';

// Блок «Вход через Google» на `/settings` (F13, US1). Не настроен и не привязан — блока нет.
export function GoogleSettingsBlock({ email }: { email: string }) {
  const { t } = useTranslation();
  const titleId = useId();
  const status = useGoogleStatus();
  const link = useGoToGoogle('link');
  const unlink = useUnlinkGoogle();
  const returned = useGoogleError();

  const linked = status.data?.linked;
  const error = link.error ?? unlink.error;
  const busy = link.busy || unlink.isPending;

  // Нажатая кнопка исчезает вместе с привязкой: фокус переходит на заголовок блока.
  const title = useRef<HTMLHeadingElement>(null);
  const acted = useRef(false);
  useEffect(() => {
    if (acted.current && document.activeElement === document.body) title.current?.focus();
    acted.current = false;
  }, [linked]);

  if (!status.data || (!status.data.available && !linked)) return null;

  // Кнопки не выключаются через `disabled` на время запроса: выключенная кнопка теряет фокус.
  function change() {
    if (busy) return;
    if (linked) {
      acted.current = true;
      link.reset();
      unlink.mutate();
    } else {
      unlink.reset();
      link.go();
    }
  }

  return (
    <section className="settings-section" aria-labelledby={titleId}>
      <h2 id={titleId} ref={title} tabIndex={-1}>
        {t('settings.google.title')}
      </h2>
      <p role="status">{t(linked ? 'settings.google.linked' : 'settings.google.off', { email })}</p>
      {error ? (
        <p role="alert" className="form-error">
          {t(errorMessageKey(error))}
        </p>
      ) : (
        returned &&
        !linked && (
          <p role="alert" className="form-error">
            {t(`settings.google.errors.${returned}`, { email })}
          </p>
        )
      )}
      <div className="button-row">
        <button type="button" aria-disabled={busy} onClick={change}>
          {t(linked ? 'settings.google.unlink' : 'settings.google.link')}
        </button>
      </div>
    </section>
  );
}
