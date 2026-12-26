import type { SharedWish } from '@family-wishlist/shared';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isAlreadyReservedError, isNotFoundError } from '../api/client';
import { useGuestReservation, useReserveAsGuest } from '../api/public';
import { readGuestReservation } from '../guest/reservation-store';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { useAnnounceWhenGone } from './announce-when-gone';
import { CancelGuestReservation } from './CancelGuestReservation';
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
  // Токены броней, отменённых на этой открытой странице — в строке или в блоке броней.
  cancelledTokens: ReadonlySet<string>;
  onCancelled: (wishId: string, token: string) => void;
  onAnnounce: (message: string) => void;
}

// Фокус внутри строки или нигде: пользователь не перевёл его на другой элемент.
function keepsFocus(row: HTMLElement | null): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || (row?.contains(active) ?? false);
}

// Состояние и действие гостя в строке желания `/s` (specs/010-reservations/contracts/api.md,
// «Страницы web», «Итог действия и фокус»; research.md, R-12, S-2; FR-023, FR-029, FR-030, FR-052).
// F9: желание, подаренное этим гостем через другой вишлист, — «Вы подарили» и «Не подарил(а)»
// (specs/011-gift-history/spec.md, FR-033, FR-037).
export function GuestWishReservation({
  wish,
  titleId,
  linkToken,
  ownAllowed,
  taken,
  onTaken,
  onUnavailable,
  onRecordsChanged,
  cancelledTokens,
  onCancelled,
  onAnnounce,
}: GuestWishReservationProps) {
  const { t } = useTranslation();
  const { reserve } = useReserveAsGuest(linkToken);
  // Бронь, созданная на этой открытой странице: итог действия до ухода со страницы.
  const [created, setCreated] = useState<{
    token: string | undefined;
    open: boolean;
    gifted: boolean;
  } | null>(null);
  // После отправки состояние — итог действия, G-4 строки не нужен. Исход неизвестен (сеть, `5xx`,
  // `429`) — запись читается заново: бронь могла быть создана (R-3).
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<ErrorMessageKey | 'reservations.wishUnavailable' | null>(null);

  const stored = useMemo(
    () => (ownAllowed && !attempted ? readGuestReservation(wish.id) : undefined),
    [ownAllowed, attempted, wish.id],
  );
  // Отменённая бронь: G-4 не повторяется.
  const isCancelled = (token: string | undefined) =>
    token !== undefined && cancelledTokens.has(token);
  const record = isCancelled(stored?.token) ? undefined : stored;
  const own = useGuestReservation(wish.id, record?.token ?? '', record !== undefined);
  // Ответ G-4 в кэше мог появиться от блока броней: отметку решает `ownAllowed` (S-2).
  const mine =
    created && !isCancelled(created.token)
      ? created
      : record && own.data
        ? { token: record.token, open: false, gifted: own.data.gifted }
        : null;
  const mineToken = mine?.token;

  const rowRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<HTMLParagraphElement>(null);
  const focusLost = useRef(false);
  const announceWhenGone = useAnnounceWhenGone(onAnnounce);

  // Действие с фокусом исчезло — фокус на первое действие строки, а если его нет — на текст
  // состояния. В открытую личную ссылку фокус переводит её панель.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    if (mine?.open) return;
    (rowRef.current?.querySelector('button') ?? stateRef.current)?.focus();
  });

  async function handleSubmit(guestName: string): Promise<void> {
    announceWhenGone(null);
    onAnnounce('');
    setError(null);
    setAttempted(true);
    const existing: { gifted: boolean } = { gifted: false };
    try {
      await reserve({
        wishId: wish.id,
        guestName,
        onExisting: (view) => {
          existing.gifted = view.gifted;
        },
      });
    } catch (reason) {
      if (isAlreadyReservedError(reason)) {
        onRecordsChanged();
        await onTaken();
        setError(errorMessageKey(reason));
        return;
      }
      if (isNotFoundError(reason)) {
        onRecordsChanged();
        await onUnavailable();
        setError('reservations.wishUnavailable');
        // Сообщение показывает строка; исчезла и она — страница.
        announceWhenGone(t('reservations.wishUnavailable'));
        return;
      }
      setAttempted(false);
      onRecordsChanged();
      throw reason;
    }
    const { gifted } = existing;
    const token = readGuestReservation(wish.id)?.token;
    setCreated({
      token,
      open: !gifted && token !== undefined && keepsFocus(rowRef.current),
      gifted,
    });
    onRecordsChanged();
    onAnnounce(t(gifted ? 'history.giftedByYou' : 'reservations.mine'));
  }

  return (
    <div ref={rowRef} className="wish-reservation">
      {(mine ?? taken) && (
        <p ref={stateRef} className="reservation-state" tabIndex={mineToken ? undefined : -1}>
          {t(
            !mine
              ? 'reservations.taken'
              : mine.gifted
                ? 'history.giftedByYou'
                : 'reservations.mine',
          )}
        </p>
      )}
      {mineToken && (
        <ReservationAction key={mineToken} className="reservation-action" focusLost={focusLost}>
          <PersonalReservationLink token={mineToken} titleId={titleId} defaultOpen={mine.open} />
          <CancelGuestReservation
            token={mineToken}
            title={wish.title}
            gifted={mine.gifted}
            onCancelled={() => {
              onCancelled(wish.id, mineToken);
            }}
            onAnnounce={onAnnounce}
          />
        </ReservationAction>
      )}
      {!mine && !taken && (
        <ReservationAction key="reserve" focusLost={focusLost}>
          <GuestReservationForm wish={wish} onSubmit={handleSubmit} />
        </ReservationAction>
      )}
      {error && (
        <p role="alert" className="form-error reservation-error">
          {t(error)}
        </p>
      )}
    </div>
  );
}
