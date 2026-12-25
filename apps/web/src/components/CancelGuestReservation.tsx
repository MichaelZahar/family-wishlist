import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCancelAsGuest } from '../api/public';
import type { CancelReservationResult } from '../api/reservations';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { cancelReservationKeys } from './cancel-reservation-keys';
import { CancelReservationDialog } from './CancelReservationDialog';

interface CancelGuestReservationProps {
  // Токен гостевой брони.
  token: string;
  // Название желания.
  title: string;
  // Подаренная бронь — «Не подарил(а)» (F9, FR-033).
  gifted: boolean;
  // `204` или `404`: брони нет, состояние перечитано. Родитель убирает бронь с экрана.
  onCancelled: (result: CancelReservationResult) => void;
  onAnnounce: (message: string) => void;
}

// «Отменить» гостя, G-5, с подтверждением: строка желания и блок броней на `/s`, `/s/reservation`
// (specs/010-reservations/contracts/api.md, «Итог действия и фокус»; FR-007, FR-032, FR-052).
// Фокус после отмены переводит родитель.
export function CancelGuestReservation({
  token,
  title,
  gifted,
  onCancelled,
  onAnnounce,
}: CancelGuestReservationProps) {
  const { t } = useTranslation();
  const { cancel, isPending } = useCancelAsGuest();
  const keys = cancelReservationKeys(gifted);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<ErrorMessageKey | null>(null);
  // Второе нажатие раньше перерисовки: `isPending` ещё прежний.
  const busy = useRef(false);

  async function handleCancel() {
    if (busy.current) return;
    busy.current = true;
    onAnnounce('');
    setError(null);
    // Диалог закрывается сразу: фокус возвращается на «Отменить» и ждёт там ответа.
    setConfirming(false);
    try {
      const result = await cancel(token);
      onCancelled(result);
      if (result === 'cancelled') onAnnounce(t(keys.done));
    } catch (reason) {
      setError(errorMessageKey(reason));
    } finally {
      busy.current = false;
    }
  }

  return (
    <>
      {/* `aria-disabled`, не `disabled`: отключённая кнопка теряет фокус. Safari не переводит
          фокус на кнопку при нажатии мышью. */}
      <button
        type="button"
        aria-label={t(keys.label, { title })}
        aria-disabled={isPending}
        onClick={(event) => {
          event.currentTarget.focus();
          if (!busy.current) setConfirming(true);
        }}
      >
        {t(keys.action)}
      </button>
      {confirming && (
        <CancelReservationDialog
          title={title}
          gifted={gifted}
          onConfirm={() => {
            void handleCancel();
          }}
          onCancel={() => {
            setConfirming(false);
          }}
        />
      )}
      {error && (
        <p role="alert" className="form-error">
          {t(error)}
        </p>
      )}
    </>
  );
}
