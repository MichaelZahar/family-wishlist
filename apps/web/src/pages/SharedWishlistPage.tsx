import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';

import { ApiError } from '../api/client';
import { invalidateFeedCount } from '../api/feed';
import {
  remindersQueryKey,
  sharedArchiveQueryKey,
  sharedWishlistsQueryKey,
} from '../api/query-keys';
import { useSharedReservations } from '../api/reservations';
import { useSharedWishlist } from '../api/shared';
import { mergePages } from '../api/wishlists';
import { GiftIdeas } from '../components/GiftIdeas';
import { ReservationsError } from '../components/ReservationsError';
import { SharedWishlistView } from '../components/SharedWishlistView';
import { WishReservation } from '../components/WishReservation';
import { errorMessageKey } from '../i18n/error-message';

// User Story 1, SH-2 `GET /api/shared-wishlists/:wishlistId`
// (specs/006-wishlist-access/contracts/api.md, «Страницы web»; research.md, R-17; FR-010…FR-015).
// Ошибка, в том числе следующей страницы, скрывает загруженные желания.
// F6 US1 (specs/010-reservations/contracts/api.md, «Страницы web»; research.md, R-12): состояния
// броней — один SH-3 на вишлист; его ошибка желания не скрывает.
// F16 US3 (specs/016-gift-notes): «Ваши идеи» — перед желаниями.
// F9 US4 (specs/011-gift-history/contracts/api.md, «Страницы web»; FR-030, FR-031): в архивном
// вишлисте брони показаны и снимаются, «Забронировать» нет.
export function SharedWishlistPage() {
  const { t } = useTranslation();
  const { wishlistId = '' } = useParams();
  const queryClient = useQueryClient();
  const query = useSharedWishlist(wishlistId);
  const reservations = useSharedReservations(wishlistId);
  const [announcement, setAnnouncement] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusLost = useRef(false);

  // Фокус исчез вместе со строкой желания, её последним действием или «Повторить» — на `h1`
  // («Итог действия и фокус»). Без зависимостей: они исчезают только при рендере страницы.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    headingRef.current?.focus();
  });

  // User Story 2, FR-042: `404` SH-2 — доступа нет или он отозван при открытой странице.
  const unavailable = query.error instanceof ApiError && query.error.code === 'NOT_FOUND';

  // Список «Открытые мне» устарел. Только точный ключ `['shared']`: префикс задел бы и текущий
  // `['shared', wishlistId]` с активным наблюдателем — повторный SH-2 и снова `404`.
  // Архив устарел так же: вишлист мог быть и в нём (F9).
  // Напоминания RM-1 об этом вишлисте (F15, R-9) и счётчик ленты FD-2 (F14, R-14) тоже устарели.
  useEffect(() => {
    if (!unavailable) return;
    void queryClient.invalidateQueries({ queryKey: sharedWishlistsQueryKey, exact: true });
    void queryClient.invalidateQueries({ queryKey: sharedArchiveQueryKey });
    void queryClient.invalidateQueries({ queryKey: remindersQueryKey });
    void invalidateFeedCount(queryClient);
  }, [unavailable, queryClient]);

  if (query.status === 'pending') {
    return (
      <main className="page">
        <p role="status">{t('app.loading')}</p>
      </main>
    );
  }

  const header = query.data?.pages[0]?.wishlist;
  // F11 (R-PWA-08): в окне установленного приложения кнопки браузера «Назад» нет.
  const backLink = header?.archived ? (
    <Link to="/shared/archive">{t('wishlists.view.backToArchive')}</Link>
  ) : (
    <Link to="/shared">{t('shared.view.backToList')}</Link>
  );
  if (query.status === 'error' || query.isFetchNextPageError || !header) {
    return (
      <main className="page">
        <p role="alert" className="form-error">
          {unavailable ? t('shared.view.unavailable') : t(errorMessageKey(query.error))}
        </p>
        <p className="form-footer">{backLink}</p>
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
            {header.archived && <p className="item-line">{t('history.archive.mark')}</p>}
            <GiftIdeas wishlistId={wishlistId} />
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
              archived={header.archived}
              focusLost={focusLost}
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
      <p className="form-footer">{backLink}</p>
    </main>
  );
}
