import type { SharedWish } from '@family-wishlist/shared';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError, isNotFoundError } from '../api/client';
import { useGuestReservation, useReserveAsGuest } from '../api/public';
import { readGuestReservation } from '../guest/reservation-store';
import { useAnnounceWhenGone } from './announce-when-gone';
import { GuestReservationForm } from './GuestReservationForm';
import { PersonalReservationLink } from './PersonalReservationLink';
import { ReservationAction } from './ReservationAction';

interface GuestWishReservationProps {
  wish: Pick<SharedWish, 'id' | 'title'>;
  titleId: string;
  linkToken: string;
  // Отметка «Вы забронировали» без брони на этой странице разрешена (S-2).
  ownAllowed: boolean;
  // Желание занято по ответу G-2.
  taken: boolean;
  // Перечитать занятые (`409`) или желания (`404`); выполнен — ответ получен.
  onTaken: () => Promise<void>;
  onUnavailable: () => Promise<void>;
  // Записи броней браузера изменились.
  onRecordsChanged: () => void;
  onAnnounce: (message: string) => void;
}

// Фокус внутри строки или нигде: пользователь не перевёл его на другой элемент.
function keepsFocus(row: HTMLElement | null): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || (row?.contains(active) ?? false);
}

// Состояние и действие гостя в строке желания `/s` (specs/010-reservations/contracts/api.md,
// «Страницы web», «Итог действия и фокус»; research.md, R-12, S-2; FR-023, FR-029, FR-030, FR-052).
export function GuestWishReservation({
  wish,
  titleId,
  linkToken,
  ownAllowed,
  taken,
  onTaken,
  onUnavailable,
  onRecordsChanged,
  onAnnounce,
}: GuestWishReservationProps) {
  const { t } = useTranslation();
  const { reserve } = useReserveAsGuest(linkToken);
  // Бронь, созданная на этой открытой странице: итог действия до ухода со страницы.
  const [created, setCreated] = useState<{ token: string | undefined; open: boolean } | null>(null);
  // После отправки состояние — итог действия, G-4 строки не нужен.
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<'taken' | 'unavailable' | null>(null);

  const record = useMemo(
    () => (ownAllowed ? readGuestReservation(wish.id) : undefined),
    [ownAllowed, wish.id],
  );
  const own = useGuestReservation(wish.id, record?.token ?? '', record !== undefined && !attempted);
  // Ответ G-4 в кэше мог появиться от блока броней: отметку решает `ownAllowed` (S-2).
  const mine =
    created ?? (record && own.data && !attempted ? { token: record.token, open: false } : null);

  const rowRef = useRef<HTMLDivElement>(null);
  const actionRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<HTMLParagraphElement>(null);
  const focusLost = useRef(false);
  const announceWhenGone = useAnnounceWhenGone(onAnnounce);

  // Форма или «Забронировать» с фокусом исчезли — фокус на действие строки, а если его нет — на
  // текст состояния. В открытую личную ссылку фокус переводит её панель.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    if (created?.open) return;
    (actionRef.current?.querySelector('button') ?? stateRef.current)?.focus();
  });

  async function handleSubmit(guestName: string): Promise<void> {
    announceWhenGone(null);
    onAnnounce('');
    setError(null);
    setAttempted(true);
    try {
      await reserve({ wishId: wish.id, guestName });
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === 'WISH_ALREADY_RESERVED') {
        onRecordsChanged();
        await onTaken();
        setError('taken');
        return;
      }
      if (isNotFoundError(reason)) {
        await onUnavailable();
        setError('unavailable');
        // Сообщение показывает строка; исчезла и она — страница.
        announceWhenGone(t('reservations.wishUnavailable'));
        return;
      }
      throw reason;
    }
    const token = readGuestReservation(wish.id)?.token;
    setCreated({ token, open: token !== undefined && keepsFocus(rowRef.current) });
    onRecordsChanged();
    onAnnounce(t('reservations.mine'));
  }

  return (
    <div ref={rowRef} className="wish-reservation">
      {(mine ?? taken) && (
        <p ref={stateRef} className="reservation-state" tabIndex={mine?.token ? undefined : -1}>
          {t(mine ? 'reservations.mine' : 'reservations.taken')}
        </p>
      )}
      {mine?.token && (
        <div ref={actionRef} className="reservation-action">
          <PersonalReservationLink token={mine.token} titleId={titleId} defaultOpen={mine.open} />
        </div>
      )}
      {!mine && !taken && (
        <ReservationAction focusLost={focusLost}>
          <GuestReservationForm wish={wish} onSubmit={handleSubmit} />
        </ReservationAction>
      )}
      {error && (
        <p role="alert" className="form-error reservation-error">
          {t(error === 'taken' ? 'errors.wishAlreadyReserved' : 'reservations.wishUnavailable')}
        </p>
      )}
    </div>
  );
}
