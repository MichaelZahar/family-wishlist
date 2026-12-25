import type { MyReservation } from '@family-wishlist/shared';
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import {
  mergeMyReservations,
  useCancelReservation,
  useGiftedReservations,
  useMyReservations,
} from '../api/reservations';
import { cancelReservationKeys } from '../components/cancel-reservation-keys';
import { CancelReservationDialog } from '../components/CancelReservationDialog';
import { useFocusLossOnRemoval } from '../components/focus-loss';
import { ReservationItem } from '../components/ReservationItem';
import { errorMessageKey } from '../i18n/error-message';

// F6 US4, RS-2 `GET /api/reservations`, RS-3 — «Мои брони» (specs/010-reservations/contracts/api.md,
// «Страницы web», «Итог действия и фокус»; research.md, R-11, R-12; FR-007, FR-038…FR-044, FR-052).
// Порядок — порядок ответа.
// F9 US5, RS-4 `GET /api/reservations/gifted` — раздел «Подаренные» и «Не подарил(а)»
// (specs/011-gift-history/contracts/api.md, «Страницы web»; FR-032, FR-036, FR-037).
export function MyReservationsPage() {
  const { t } = useTranslation();
  const query = useMyReservations();
  const gifted = useGiftedReservations();
  const giftedHeadingId = useId();
  const [announcement, setAnnouncement] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusLost = useRef(false);

  // Бронь с фокусом исчезла после перечитывания — фокус на `h1`. Без зависимостей: она исчезает
  // только при рендере страницы.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    headingRef.current?.focus();
  });

  return (
    <main className="page">
      <h1 ref={headingRef} tabIndex={-1}>
        {t('reservations.my.title')}
      </h1>
      {/* Элемент есть до действия и не исчезает вместе с бронью. */}
      <p role="status" className="reservation-status">
        {query.isPending ? t('app.loading') : announcement}
      </p>
      <ReservationList
        query={query}
        emptyText={t('reservations.my.empty')}
        focusLost={focusLost}
        onAnnounce={setAnnouncement}
      />
      <section aria-labelledby={giftedHeadingId}>
        <h2 id={giftedHeadingId}>{t('history.my.title')}</h2>
        {/* Без `role="status"`: он на странице один. */}
        {gifted.isPending && !query.isPending && <p>{t('app.loading')}</p>}
        <ReservationList
          query={gifted}
          emptyText={t('history.my.empty')}
          headingId={giftedHeadingId}
          focusLost={focusLost}
          onAnnounce={setAnnouncement}
        />
      </section>
    </main>
  );
}

interface ReservationListProps {
  query: ReturnType<typeof useMyReservations>;
  emptyText: string;
  // Заголовок раздела: отличает его «Показать ещё».
  headingId?: string | undefined;
  focusLost: RefObject<boolean>;
  onAnnounce: (message: string) => void;
}

function ReservationList({
  query,
  emptyText,
  headingId,
  focusLost,
  onAnnounce,
}: ReservationListProps) {
  const { t } = useTranslation();
  const reservations = mergeMyReservations(query.data?.pages);

  return (
    <>
      {query.isError && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(query.error))}
        </p>
      )}
      {query.isSuccess && reservations.length === 0 && <p>{emptyText}</p>}
      {reservations.length > 0 && (
        <ul className="item-list">
          {reservations.map((reservation) => (
            <MyReservationRow
              key={reservation.id}
              reservation={reservation}
              focusLost={focusLost}
              onAnnounce={onAnnounce}
            />
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <p className="form-footer">
          <button
            type="button"
            aria-describedby={headingId}
            disabled={query.isFetchingNextPage}
            onClick={() => {
              if (query.isFetchingNextPage) return;
              void query.fetchNextPage();
            }}
          >
            {t('reservations.my.loadMore')}
          </button>
        </p>
      )}
    </>
  );
}

interface MyReservationRowProps {
  reservation: MyReservation;
  focusLost: RefObject<boolean>;
  onAnnounce: (message: string) => void;
}

function MyReservationRow({ reservation, focusLost, onAnnounce }: MyReservationRowProps) {
  const { t } = useTranslation();
  const cancel = useCancelReservation();
  const keys = cancelReservationKeys(reservation.gifted);
  const [confirming, setConfirming] = useState(false);
  // Второе нажатие раньше перерисовки: `isPending` ещё прежний.
  const busy = useRef(false);
  const rowRef = useRef<HTMLLIElement>(null);
  useFocusLossOnRemoval(rowRef, focusLost);

  async function handleCancel() {
    if (busy.current) return;
    busy.current = true;
    onAnnounce('');
    // Диалог закрывается сразу: фокус возвращается на «Отменить» и ждёт там ответа.
    setConfirming(false);
    try {
      const result = await cancel.mutateAsync(reservation.id);
      if (result === 'cancelled') onAnnounce(t(keys.done));
    } catch {
      // Сообщение показывает строка.
    } finally {
      busy.current = false;
    }
  }

  return (
    <li ref={rowRef} className="item-row">
      <ReservationItem
        reservation={reservation}
        actions={
          <>
            {/* `aria-disabled`, не `disabled`: отключённая кнопка теряет фокус. Safari не переводит
                фокус на кнопку при нажатии мышью. */}
            <button
              type="button"
              aria-label={t(keys.label, { title: reservation.title })}
              aria-disabled={cancel.isPending}
              onClick={(event) => {
                event.currentTarget.focus();
                if (!busy.current) setConfirming(true);
              }}
            >
              {t(keys.action)}
            </button>
            {confirming && (
              <CancelReservationDialog
                title={reservation.title}
                gifted={reservation.gifted}
                onConfirm={() => {
                  void handleCancel();
                }}
                onCancel={() => {
                  setConfirming(false);
                }}
              />
            )}
            {cancel.error && (
              <p role="alert" className="form-error">
                {t(errorMessageKey(cancel.error))}
              </p>
            )}
          </>
        }
      />
    </li>
  );
}
