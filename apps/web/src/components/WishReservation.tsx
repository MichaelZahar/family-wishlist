import type { SharedReservation, SharedWish } from '@family-wishlist/shared';
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { isNotFoundError } from '../api/client';
import { useCancelReservation, useReserveWish } from '../api/reservations';
import { errorMessageKey } from '../i18n/error-message';
import { ConfirmDialog } from './ConfirmDialog';
import { useFocusLossOnRemoval } from './focus-loss';

interface WishReservationProps {
  wish: Pick<SharedWish, 'id' | 'title'>;
  // Элемент SH-3; `undefined` — желание свободно. До ответа SH-3 компонент не рендерится.
  reservation: SharedReservation | undefined;
  // Итог действия для `role="status"` страницы: он не исчезает вместе со строкой. Пустая строка —
  // началось новое действие.
  onAnnounce: (message: string) => void;
}

// Состояние и действие брони в строке желания (specs/010-reservations/contracts/api.md, «Страницы
// web», «Итог действия и фокус»; research.md, R-12; FR-004, FR-006, FR-007, FR-052).
// Состояние меняет только ответ SH-3. Название в диалоге — в `<bdi>`, не в заголовке (S-8).
export function WishReservation({ wish, reservation, onAnnounce }: WishReservationProps) {
  const { t } = useTranslation();
  const reserve = useReserveWish();
  const cancel = useCancelReservation();
  const [confirming, setConfirming] = useState(false);
  // Второе нажатие раньше перерисовки: `isPending` ещё прежний.
  const busy = useRef(false);
  const pending = reserve.isPending || cancel.isPending;

  const focusLost = useRef(false);
  const actionRef = useRef<HTMLButtonElement>(null);
  const stateRef = useRef<HTMLParagraphElement>(null);

  // Действие с фокусом исчезло после перечитывания SH-3 — фокус на новое действие строки, а если
  // его нет — на текст состояния. Завершения мутации ждать нельзя: она заканчивается раньше, чем
  // React покажет новый ответ. Без зависимостей: действие исчезает только при рендере компонента.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    (actionRef.current ?? stateRef.current)?.focus();
  });

  const announceWhenGone = useAnnounceWhenGone(onAnnounce);

  async function handleReserve() {
    if (busy.current) return;
    busy.current = true;
    announceWhenGone(null);
    onAnnounce('');
    cancel.reset();
    try {
      await reserve.mutateAsync({ wishId: wish.id });
      onAnnounce(t('reservations.mine'));
    } catch (error) {
      // Сообщение показывает строка; исчезла и она — страница.
      if (isNotFoundError(error)) announceWhenGone(t('reservations.wishUnavailable'));
    } finally {
      busy.current = false;
    }
  }

  async function handleCancel(reservationId: string) {
    if (busy.current) return;
    busy.current = true;
    announceWhenGone(null);
    onAnnounce('');
    reserve.reset();
    // Диалог закрывается сразу: фокус возвращается на «Отменить» и ждёт там ответа.
    setConfirming(false);
    try {
      const result = await cancel.mutateAsync(reservationId);
      if (result === 'cancelled') onAnnounce(t('reservations.cancelled'));
    } catch {
      // Сообщение показывает строка.
    } finally {
      busy.current = false;
    }
  }

  const error = reserve.error ?? cancel.error;

  return (
    <div className="wish-reservation">
      {reservation && (
        <p
          ref={stateRef}
          className="reservation-state"
          tabIndex={reservation.state === 'mine' ? undefined : -1}
        >
          {t(reservation.state === 'mine' ? 'reservations.mine' : 'reservations.taken')}
        </p>
      )}
      {/* `aria-disabled`, не `disabled`: отключённая кнопка теряет фокус. Safari не переводит
          фокус на кнопку при нажатии мышью. */}
      {!reservation && (
        <ReservationAction key="reserve" focusLost={focusLost}>
          <button
            ref={actionRef}
            type="button"
            aria-label={t('reservations.reserveLabel', { title: wish.title })}
            aria-disabled={pending}
            onClick={(event) => {
              event.currentTarget.focus();
              void handleReserve();
            }}
          >
            {t('reservations.reserve')}
          </button>
        </ReservationAction>
      )}
      {reservation?.state === 'mine' && (
        <ReservationAction key="cancel" focusLost={focusLost}>
          <button
            ref={actionRef}
            type="button"
            aria-label={t('reservations.cancelLabel', { title: wish.title })}
            aria-disabled={pending}
            onClick={(event) => {
              event.currentTarget.focus();
              if (!busy.current) setConfirming(true);
            }}
          >
            {t('reservations.cancel')}
          </button>
          {confirming && (
            <ConfirmDialog
              title={t('reservations.confirm.title')}
              confirmLabel={t('reservations.confirm.submit')}
              cancelLabel={t('reservations.confirm.back')}
              onConfirm={() => {
                void handleCancel(reservation.reservationId);
              }}
              onCancel={() => {
                setConfirming(false);
              }}
            >
              <p className="reservation-dialog-title">
                <bdi>{wish.title}</bdi>
              </p>
              <p>{t('reservations.confirm.text')}</p>
            </ConfirmDialog>
          )}
        </ReservationAction>
      )}
      {error && (
        <p role="alert" className="form-error reservation-error">
          {t(
            error === reserve.error && isNotFoundError(error)
              ? 'reservations.wishUnavailable'
              : errorMessageKey(error),
          )}
        </p>
      )}
    </div>
  );
}

// Кнопка действия вместе с её диалогом: состояние сменилось при открытом диалоге — фокус тоже
// исчезает.
function ReservationAction({
  focusLost,
  children,
}: {
  focusLost: RefObject<boolean>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusLossOnRemoval(ref, focusLost);
  return <div ref={ref}>{children}</div>;
}

// Строка исчезает раньше или позже завершения мутации — порядок не определён. Заданное сообщение
// объявляется один раз: при удалении строки или сразу, если её уже нет.
function useAnnounceWhenGone(onAnnounce: (message: string) => void) {
  const mounted = useRef(false);
  const message = useRef<string | null>(null);
  const announce = useRef(onAnnounce);
  useLayoutEffect(() => {
    announce.current = onAnnounce;
  });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (message.current !== null) announce.current(message.current);
    };
  }, []);

  return (next: string | null) => {
    message.current = next;
    if (next !== null && !mounted.current) announce.current(next);
  };
}
