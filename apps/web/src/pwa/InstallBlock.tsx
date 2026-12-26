import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { openInstallPrompt, useInstallWay } from './install';

// Блок «Приложение» на `/settings` (F11, US1; R-PWA-02).
export function InstallBlock() {
  const { t } = useTranslation();
  const titleId = useId();
  const way = useInstallWay();

  // Кнопка исчезает после ответа в окне браузера: фокус — на заголовок блока.
  const title = useRef<HTMLHeadingElement>(null);
  const acted = useRef(false);
  useEffect(() => {
    if (acted.current && document.activeElement === document.body) title.current?.focus();
    acted.current = false;
  }, [way]);

  if (way === 'installed') return null;
  return (
    <section className="settings-section" aria-labelledby={titleId}>
      <h2 id={titleId} ref={title} tabIndex={-1}>
        {t('settings.install.title')}
      </h2>
      <p>{t('settings.install.text')}</p>
      {way === 'prompt' ? (
        <button
          type="button"
          onClick={() => {
            acted.current = true;
            // Отказ браузера открыть окно: вместо кнопки появится инструкция.
            openInstallPrompt().catch(() => undefined);
          }}
        >
          {t('settings.install.button')}
        </button>
      ) : (
        <p>{t(`settings.install.${way}`)}</p>
      )}
    </section>
  );
}
