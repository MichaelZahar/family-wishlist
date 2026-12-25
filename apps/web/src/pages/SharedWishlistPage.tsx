import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';

import { ApiError } from '../api/client';
import { remindersQueryKey, sharedWishlistsQueryKey } from '../api/query-keys';
import { useSharedReservations } from '../api/reservations';
import { useSharedWishlist } from '../api/shared';
import { mergePages } from '../api/wishlists';
import { useFocusLossOnRemoval } from '../components/focus-loss';
import { SharedWishlistView } from '../components/SharedWishlistView';
import { WishReservation } from '../components/WishReservation';
import { errorMessageKey } from '../i18n/error-message';

// User Story 1, SH-2 `GET /api/shared-wishlists/:wishlistId`
// (specs/006-wishlist-access/contracts/api.md, «Страницы web»; research.md, R-17; FR-010…FR-015).
// Ошибка, в том числе следующей страницы, скрывает загруженные желания.
// F6 US1 (specs/010-reservations/contracts/api.md, «Страницы web»; research.md, R-12): состояния
// броней — один SH-3 на вишлист; его ошибка желания не скрывает.
export function SharedWishlistPage() {
  const { t } = useTranslation();
  const { wishlistId = '' } = useParams();
  const queryClient = useQueryClient();
  const query = useSharedWishlist(wishlistId);
  const reservations = useSharedReservations(wishlistId);
  const [announcement, setAnnouncement] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusLost = useRef(false);

  // Фокус исчез вместе со строкой желания или «Повторить» — на `h1` («Итог действия и фокус»).
  // Без зависимостей: они исчезают только при рендере страницы.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    headingRef.current?.focus();
  });

  // User Story 2, FR-042: `404` SH-2 — доступа нет или он отозван при открытой странице.
  const unavailable = query.error instanceof ApiError && query.error.code === 'NOT_FOUND';

  // Список «Открытые мне» устарел. Только точный ключ `['shared']`: префикс задел бы и текущий
  // `['shared', wishlistId]` с активным наблюдателем — повторный SH-2 и снова `404`.
  // Напоминания RM-1 об этом вишлисте тоже устарели (F15, R-9).
  useEffect(() => {
    if (!unavailable) return;
    void queryClient.invalidateQueries({ queryKey: sharedWishlistsQueryKey, exact: true });
    void queryClient.invalidateQueries({ queryKey: remindersQueryKey });
  }, [unavailable, queryClient]);

  if (query.status === 'pending') {
    return (
      <main className="page">
        <p role="status">{t('app.loading')}</p>
      </main>
    );
  }

  const header = query.data?.pages[0]?.wishlist;
  if (query.status === 'error' || query.isFetchNextPageError || !header) {
    return (
      <main className="page">
        <p role="alert" className="form-error">
          {unavailable ? t('shared.view.unavailable') : t(errorMessageKey(query.error))}
        </p>
        <p className="form-footer">
          <Link to="/shared">{t('shared.view.backToList')}</Link>
        </p>
      </main>
    );
  }

  const wishes = mergePages(query.data.pages);
  // Прежние состояния остаются и при ошибке перечитывания; до первого ответа их нет.
  const states =
    reservations.data &&
    new Map(reservations.data.reservations.map((reservation) => [reservation.wishId, reservation]));

  return (
    <main className="page">
      <SharedWishlistView
        wishlist={header}
        wishes={wishes}
        headingRef={headingRef}
        focusLost={focusLost}
        notice={
          <>
            <p role="status" className="reservation-status">
              {announcement}
            </p>
            {reservations.isError && wishes.length > 0 && (
              <ReservationsError
                focusLost={focusLost}
                onRetry={() => {
                  void reservations.refetch();
                }}
              />
            )}
          </>
        }
        renderReservation={
          states &&
          ((wish) => (
            <WishReservation
              wish={wish}
              reservation={states.get(wish.id)}
              onAnnounce={setAnnouncement}
            />
          ))
        }
        hasNextPage={query.hasNextPage}
        loadingMore={query.isFetchingNextPage}
        onLoadMore={() => {
          void query.fetchNextPage();
        }}
      />
    </main>
  );
}

// Ошибка SH-3 — одна на страницу (R-12).
function ReservationsError({
  focusLost,
  onRetry,
}: {
  focusLost: RefObject<boolean>;
  onRetry: () => void;
}) {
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
