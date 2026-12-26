import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

// Нет связи в открытом приложении (F11, R-PWA-04): на всех страницах, в том числе гостевых.
export function OfflineNotice() {
  const { t } = useTranslation();
  const online = useSyncExternalStore(subscribe, () => navigator.onLine);

  if (online) return null;
  return (
    <p role="alert" className="offline-notice">
      {t('offline.notice')}
    </p>
  );
}
