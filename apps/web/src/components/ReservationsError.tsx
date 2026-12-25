import { useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { useFocusLossOnRemoval } from './focus-loss';

interface ReservationsErrorProps {
  // «Повторить» с фокусом исчезла — фокус переводит страница.
  focusLost: RefObject<boolean>;
  onRetry: () => void;
}

// Ошибка SH-3 или L-16 — одна на страницу (specs/010-reservations/research.md, R-12).
export function ReservationsError({ focusLost, onRetry }: ReservationsErrorProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useFocusLossOnRemoval(ref, focusLost);

  return (
    <div ref={ref} className="reservations-load-error">
      <p role="alert" className="form-error">
        {t('reservations.loadError')}
      </p>
      <button type="button" onClick={onRetry}>
        {t('reservations.retry')}
      </button>
    </div>
  );
}
