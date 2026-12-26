import type { SharedReservation, SharedWish } from '@family-wishlist/shared';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { isAlreadyReservedError, isNotFoundError } from '../api/client';
import { useCancelReservation, useReserveWish } from '../api/reservations';
import { errorMessageKey } from '../i18n/error-message';
import { useAnnounceWhenGone } from './announce-when-gone';
import { cancelReservationKeys } from './cancel-reservation-keys';
import { CancelReservationDialog } from './CancelReservationDialog';
import { ReservationAction } from './ReservationAction';

interface WishReservationProps {
  wish: Pick<SharedWish, 'id' | 'title'>;
  // Элемент SH-3 или L-16; `undefined` — желание свободно. До ответа компонент не рендерится.
  reservation: SharedReservation | undefined;
  // Итог действия для `role="status"` страницы: он не исчезает вместе со строкой. Пустая строка —
  // началось новое действие.
  onAnnounce: (message: string) => void;
  // Вишлист в архиве: забронировать нельзя, снять бронь можно (F9, FR-030, FR-031).
  archived?: boolean | undefined;
  // Действие с фокусом исчезло, а в строке ничего не осталось — фокус переводит страница.
  focusLost?: RefObject<boolean> | undefined;
}

// Состояние и действие брони в строке желания (specs/010-reservations/contracts/api.md, «Страницы
// web», «Итог действия и фокус»; research.md, R-12; FR-004, FR-006, FR-007, FR-052).
// Состояние меняет только ответ SH-3 или L-16. Имя дарящего получают admin и управляющий (FR-017,
// FR-018); оно — только в тексте, не в атрибутах (R-14). Гостевую бронь они отменяют (FR-035).
// F9 (specs/011-gift-history/contracts/api.md, «Страницы web»; FR-017, FR-032, FR-034): подаренное —
// «Вы подарили», «Подарено», «Подарено:» с именем; вместо «Отменить» — «Не подарил(а)».
export function WishReservation({
  wish,
  reservation,
  onAnnounce,
  archived = false,
  focusLost: pageFocusLostRef,
}: WishReservationProps) {
  const { t } = useTranslation();
  const reserve = useReserveWish();
  const cancel = useCancelReservation();
  // Бронь, для которой открыт диалог: перечитанное состояние могло заменить её другой.
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  // Второе нажатие раньше перерисовки: `isPending` ещё прежний.
  const busy = useRef(false);
  const pending = reserve.isPending || cancel.isPending;

  const focusLost = useRef(false);
  const actionRef = useRef<HTMLButtonElement>(null);
  const stateRef = useRef<HTMLParagraphElement>(null);

  // Действие с фокусом исчезло после перечитывания SH-3 — фокус на новое действие строки, а если
  // его нет — на текст состояния; нет и его — фокус переводит страница. Завершения мутации ждать
  // нельзя: она заканчивается раньше, чем React покажет новый ответ. Без зависимостей: действие исчезает только при рендере компонента.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    const target = actionRef.current ?? stateRef.current;
    if (target) target.focus();
    else if (pageFocusLostRef) pageFocusLostRef.current = true;
  });

  // Занявшая желание бронь снята и состояние перечитано: «уже занято» больше не верно.
  const wasReserved = useRef(false);
  const { error: reserveError, reset: resetReserve } = reserve;
  useEffect(() => {
    const released = wasReserved.current && !reservation;
    wasReserved.current = reservation !== undefined;
    if (released && isAlreadyReservedError(reserveError)) resetReserve();
  }, [reservation, reserveError, resetReserve]);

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

  async function handleCancel(reservationId: string, gifted: boolean) {
    if (busy.current) return;
    busy.current = true;
    announceWhenGone(null);
    onAnnounce('');
    reserve.reset();
    // Диалог закрывается сразу: фокус возвращается на «Отменить» и ждёт там ответа.
    setConfirmingId(null);
    try {
      const result = await cancel.mutateAsync(reservationId);
      if (result === 'cancelled') onAnnounce(t(cancelReservationKeys(gifted).done));
    } catch {
      // Сообщение показывает строка.
    } finally {
      busy.current = false;
    }
  }

  const error = reserve.error ?? cancel.error;
  const cancellable = reservation && 'reservationId' in reservation ? reservation : null;
  const cancelKeys = cancelReservationKeys(cancellable?.gifted ?? false);

  return (
    <div className="wish-reservation">
      {reservation && (
        <p ref={stateRef} className="reservation-state" tabIndex={cancellable ? undefined : -1}>
          <ReservationState reservation={reservation} />
        </p>
      )}
      {/* `aria-disabled`, не `disabled`: отключённая кнопка теряет фокус. Safari не переводит
          фокус на кнопку при нажатии мышью. */}
      {!reservation && !archived && (
        <ReservationAction key="reserve" focusLost={focusLost}>
          <button
            ref={actionRef}
            type="button"
            className="button-primary"
            aria-label={t('reservations.reserveLabel', { title: wish.title })}
            aria-disabled={pending}
            onClick={(event) => {
              event.currentTarget.focus();
              void handleReserve();
            }}
          >
            {t('reservations.reserve')}
          </button>
          {/* F9: что увидит владелец, — до подтверждения брони (FR-021). */}
          <p className="reservation-notice">{t('history.ownerNotice')}</p>
        </ReservationAction>
      )}
      {cancellable && (
        <ReservationAction key={cancellable.reservationId} focusLost={focusLost}>
          <button
            ref={actionRef}
            type="button"
            aria-label={t(cancelKeys.label, { title: wish.title })}
            aria-disabled={pending}
            onClick={(event) => {
              event.currentTarget.focus();
              if (!busy.current) setConfirmingId(cancellable.reservationId);
            }}
          >
            {t(cancelKeys.action)}
          </button>
          {confirmingId === cancellable.reservationId && (
            <CancelReservationDialog
              title={wish.title}
              gifted={cancellable.gifted}
              guestName={
                cancellable.state === 'takenByGuest' ? cancellable.reserverName : undefined
              }
              onConfirm={() => {
                void handleCancel(cancellable.reservationId, cancellable.gifted);
              }}
              onCancel={() => {
                setConfirmingId(null);
              }}
            />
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

// Имя — в `<bdi>`, метка «гость» — отдельным элементом после него (S-8).
function ReservationState({ reservation }: { reservation: SharedReservation }) {
  const { t } = useTranslation();
  const { gifted } = reservation;
  if (reservation.state === 'mine') {
    return t(gifted ? 'history.giftedByYou' : 'reservations.mine');
  }
  if (reservation.state === 'taken') return t(gifted ? 'history.gifted' : 'reservations.taken');
  return (
    <>
      {t(gifted ? 'history.giftedBy' : 'reservations.takenBy')}{' '}
      <bdi>{reservation.reserverName}</bdi>
      {reservation.state === 'takenByGuest' && (
        <>
          {' '}
          <span className="reservation-guest-label">{t('reservations.guestLabel')}</span>
        </>
      )}
    </>
  );
}
