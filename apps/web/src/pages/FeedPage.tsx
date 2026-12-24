import { useTranslation } from 'react-i18next';

import { useFeed } from '../api/feed';
import { FeedEntryRow } from '../components/FeedEntryRow';
import { errorMessageKey } from '../i18n/error-message';

// User Story 1, FD-1 `GET /api/feed` — «Обновления» (specs/009-updates-feed/contracts/api.md,
// «Страницы web»; research.md, R-14; FR-001, FR-009, FR-040). Порядок — порядок ответа: новые
// первыми. Ошибка следующей страницы загруженные записи не убирает.
export function FeedPage() {
  const { t } = useTranslation();
  const query = useFeed();
  const entries = query.data?.pages.flatMap((page) => page.entries) ?? [];

  return (
    <main className="page">
      <h1>{t('feed.title')}</h1>
      {query.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {query.status === 'success' && entries.length === 0 && <p>{t('feed.empty')}</p>}
      {entries.length > 0 && (
        <ul className="item-list">
          {entries.map((entry) => (
            <FeedEntryRow key={entry.id} entry={entry} />
          ))}
        </ul>
      )}
      {query.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(query.error))}
        </p>
      )}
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
            {t('feed.loadMore')}
          </button>
        </p>
      )}
    </main>
  );
}
