import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';

import { isNotFoundError } from '../api/client';
import { useGuestReservationLink } from '../api/public';
import { guestReservationLinkQueryKey, guestReservationsQueryKey } from '../api/query-keys';
import type { CancelReservationResult } from '../api/reservations';
import { CancelGuestReservation } from '../components/CancelGuestReservation';
import { ReservationAction } from '../components/ReservationAction';
import { ReservationItem } from '../components/ReservationItem';
import { tokenFromHash } from '../guest/token';
import { browserLocale } from '../i18n/browser-locale';
import { errorMessageKey } from '../i18n/error-message';
import { useBrowserLanguage } from '../i18n/use-browser-language';

// F6 US6, личная ссылка гостевой брони `/s/reservation#<токен>`, G-4 и G-5
// (specs/010-reservations/contracts/api.md, «Страницы web», «Итог действия и фокус»; research.md,
// R-12, S-5; FR-032…FR-034, FR-040, FR-052). Вне каркаса приложения, как `/s`. Токен остаётся в
// адресной строке и уходит только в заголовке; в ключ кэша не попадает (FR-031).
// F9 (specs/011-gift-history/contracts/api.md, G-4, G-5; FR-033, FR-037): подаренная бронь — «Вы
// подарили» и «Не подарил(а)».

// Одна ссылка. Неверный фрагмент — тот же экран, что `404`, без запроса (FR-034).
function GuestReservation({ token }: { token: string | null }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [result, setResult] = useState<CancelReservationResult | null>(null);
  const [announcement, setAnnouncement] = useState('');
  // После отмены G-4 не повторяется.
  const enabled = token !== null && result === null;
  const query = useGuestReservationLink(token ?? '', enabled);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusLost = useRef(false);

  // Бронь с фокусом исчезла — фокус на `h1`. Без зависимостей: она исчезает только при рендере
  // страницы.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    headingRef.current?.focus();
  });

  const reservation = enabled ? query.data : undefined;
  const missing = token === null || result === 'gone' || (enabled && isNotFoundError(query.error));

  return (
    <>
      <h1 ref={headingRef} tabIndex={-1}>
        {t('reservations.link.title')}
      </h1>
      {/* Элемент есть до действия и не исчезает вместе с бронью. */}
      <p role="status" className="reservation-status">
        {enabled && query.isPending ? t('app.loading') : announcement}
      </p>
      {missing && <p>{t('reservations.link.notFound')}</p>}
      {enabled && query.isError && !missing && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(query.error))}
        </p>
      )}
      {token !== null && reservation && (
        <ReservationAction focusLost={focusLost}>
          <ReservationItem
            reservation={reservation}
            locale={browserLocale()}
            guest
            actions={
              <CancelGuestReservation
                token={token}
                title={reservation.title}
                gifted={reservation.gifted}
                onCancelled={(next) => {
                  queryClient.removeQueries({ queryKey: guestReservationLinkQueryKey });
                  setResult(next);
                }}
                onAnnounce={setAnnouncement}
              />
            }
          />
        </ReservationAction>
      )}
    </>
  );
}

export function GuestReservationPage() {
  const { hash } = useLocation();
  const queryClient = useQueryClient();

  // Первое открытие и смена фрагмента удаляют гостевые брони до рендера данных: ключ без токена,
  // бронь прежней ссылки не показывается под новой (S-5). Сравнение — во время рендера, как в
  // `GuestWishlistPage`.
  const [shownHash, setShownHash] = useState<string | null>(null);
  if (shownHash !== hash) {
    queryClient.removeQueries({ queryKey: guestReservationsQueryKey });
    setShownHash(hash);
  }

  useBrowserLanguage();

  return (
    <main className="page">
      <GuestReservation key={hash} token={tokenFromHash(hash)} />
    </main>
  );
}
