import type { Me } from '@family-wishlist/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useMe } from './use-me';

interface SessionGateProps {
  children: (me: Me | null) => ReactNode;
}

// Общая часть RequireAuth и RequireGuest: ожидание и ошибка запроса `me`.
export function SessionGate({ children }: SessionGateProps) {
  const { t } = useTranslation();
  const { status, data } = useMe();

  // Данные загружены (`null` — гость): неудачное фоновое обновление страницу не размонтирует,
  // её локальное состояние — например, ссылку, показанную один раз, — второй раз не получить.
  if (data !== undefined) return children(data);
  if (status === 'error') {
    return (
      <p role="alert" className="session-state">
        {t('errors.generic')}
      </p>
    );
  }
  return (
    <p role="status" className="session-state">
      {t('app.loading')}
    </p>
  );
}
