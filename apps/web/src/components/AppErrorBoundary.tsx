import { ErrorBoundary } from '@sentry/react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

// D5 (фаза 3, деплой; N-OBS-02): ошибка рендера не оставляет пустой экран. Без DSN Sentry
// не инициализирован, граница работает без отправки. Текст и стек ошибки не показываются (C14).

function FatalScreen() {
  const { t } = useTranslation();
  return (
    <p role="alert" className="session-state">
      {t('errors.fatal')}
    </p>
  );
}

export function AppErrorBoundary({ children }: { children: ReactNode }) {
  return <ErrorBoundary fallback={<FatalScreen />}>{children}</ErrorBoundary>;
}
