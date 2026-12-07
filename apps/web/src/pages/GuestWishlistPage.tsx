import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';

import { isNotFoundError } from '../api/client';
import { usePublicWishlist } from '../api/public';
import { publicWishlistQueryKey } from '../api/query-keys';
import { mergePages } from '../api/wishlists';
import { useMe } from '../auth/use-me';
import { SharedWishlistView } from '../components/SharedWishlistView';
import i18n, { detectLanguage } from '../i18n';
import { errorMessageKey } from '../i18n/error-message';

// User Story 3, гостевой просмотр `/s#<token>`, G-1 `GET /api/public/wishlist`
// (specs/006-wishlist-access/contracts/api.md, «Страницы web» → `/s`; research.md, R-5, R-6, R-15,
// R-17; FR-018, FR-024, FR-026, FR-031). Свой каркас: навигации приложения и ссылок на данные
// семьи нет; страница вне `RequireAuth`, `RequireGuest` и `SessionLayout` — переадресации нет,
// язык профиля не применяется.
//
// Токен — весь фрагмент адреса (ADR-009, R-4). Он остаётся в адресной строке, уходит только в
// заголовке G-1 и не попадает в ключ кэша, хранилища браузера и тексты ошибок (R-15, S-11).

// Формат токена R-4: 43 символа base64url. Фрагмент не декодируется: `%`-последовательность —
// просто не токен, исключения разбора нет (S-11).
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function tokenFromHash(hash: string): string | null {
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  return TOKEN_PATTERN.test(fragment) ? fragment : null;
}

// Локаль дат и цен — первая локаль браузера (FR-031, R-17); недопустимая или пустая — язык
// интерфейса.
function browserLocale(): string | undefined {
  const [first] = navigator.languages;
  if (!first) return undefined;
  try {
    return Intl.getCanonicalLocales(first)[0];
  } catch {
    return undefined;
  }
}

function InvalidLink() {
  const { t } = useTranslation();
  return (
    <>
      <h1>{t('guest.invalid.title')}</h1>
      <p>{t('guest.invalid.text')}</p>
    </>
  );
}

function GuestWishlist({ token }: { token: string }) {
  const { t } = useTranslation();
  const query = usePublicWishlist(token);

  if (query.status === 'pending') return <p role="status">{t('app.loading')}</p>;

  const header = query.data?.pages[0]?.wishlist;
  // `404`, в том числе следующей страницы, — ссылка недействительна; загруженные желания скрыты.
  if (query.status === 'error' || query.isFetchNextPageError || !header) {
    if (isNotFoundError(query.error)) return <InvalidLink />;
    return (
      <p role="alert" className="form-error">
        {t(errorMessageKey(query.error))}
      </p>
    );
  }

  return (
    <SharedWishlistView
      wishlist={header}
      wishes={mergePages(query.data.pages)}
      hasNextPage={query.hasNextPage}
      loadingMore={query.isFetchingNextPage}
      onLoadMore={() => {
        void query.fetchNextPage();
      }}
      locale={browserLocale()}
    />
  );
}

export function GuestWishlistPage() {
  const { t } = useTranslation();
  const { hash } = useLocation();
  const queryClient = useQueryClient();
  const me = useMe();
  const token = tokenFromHash(hash);

  // Смена фрагмента, в том числе переходом внутри приложения без `hashchange`, и первое открытие
  // страницы удаляют кэш G-1 до рендера данных: ключ без токена, данные прежней ссылки не
  // показываются под новой (S-12). Сравнение с прежним фрагментом — во время рендера: React
  // повторяет рендер страницы с новым состоянием до рендера дочерних компонентов.
  const [cacheHash, setCacheHash] = useState<string | null>(null);
  if (cacheHash !== hash) {
    queryClient.removeQueries({ queryKey: publicWishlistQueryKey });
    setCacheHash(hash);
  }

  // Язык интерфейса — браузера (FR-031): `ru`, `en`, иначе `en`.
  useEffect(() => {
    const language = detectLanguage();
    if (i18n.language !== language) void i18n.changeLanguage(language);
  }, []);

  return (
    <main className="page">
      {me.data && (
        <p className="form-footer">
          <Link to="/shared">{t('guest.openInApp')}</Link>
        </p>
      )}
      {token !== null ? <GuestWishlist key={token} token={token} /> : <InvalidLink />}
    </main>
  );
}
