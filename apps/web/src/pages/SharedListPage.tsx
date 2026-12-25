import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { mergeSharedWishlists, useSharedWishlists } from '../api/shared';
import { RemindersBlock } from '../components/RemindersBlock';
import { SharedWishlistItems } from '../components/SharedWishlistItems';
import { errorMessageKey } from '../i18n/error-message';

// User Story 1, SH-1 `GET /api/shared-wishlists` — «Открытые мне»
// (specs/006-wishlist-access/contracts/api.md, «Страницы web»; research.md, R-17; FR-008, FR-009).
// Порядок — порядок ответа: открытые последними первыми (✅ Q-58). Название и имя владельца —
// в `<bdi>` (S-10).
export function SharedListPage() {
  const { t } = useTranslation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const query = useSharedWishlists();
  const wishlists = mergeSharedWishlists(query.data?.pages);

  return (
    <main className="page">
      <h1 ref={headingRef} tabIndex={-1}>
        {t('shared.list.title')}
      </h1>
      {/* F6 (FR-039): есть всегда, в том числе без открытых вишлистов. */}
      <p className="my-reservations-link">
        <Link to="/reservations">{t('reservations.my.title')}</Link>
      </p>
      {/* F15: напоминания — между заголовком и списком (specs/008-event-reminders/contracts/api.md). */}
      <RemindersBlock fallbackFocusRef={headingRef} />
      {query.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {query.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(query.error))}
        </p>
      )}
      {query.status === 'success' && wishlists.length === 0 && <p>{t('shared.list.empty')}</p>}
      {wishlists.length > 0 && <SharedWishlistItems wishlists={wishlists} />}
      {query.hasNextPage && (
        <p className="form-footer">
          <button
            type="button"
            disabled={query.isFetchingNextPage}
            onClick={() => {
              if (query.isFetchingNextPage) return;
              void query.fetchNextPage();
            }}
          >
            {t('shared.list.loadMore')}
          </button>
        </p>
      )}
      {/* F9: архив получателя (FR-026). */}
      <p className="form-footer">
        <Link to="/shared/archive">{t('history.archive.link')}</Link>
      </p>
    </main>
  );
}
