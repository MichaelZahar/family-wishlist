import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';

import { isNotFoundError } from '../api/client';
import { usePublicWishlist, useReservedWishes } from '../api/public';
import {
  guestReservationsQueryKey,
  publicWishlistQueryKey,
  reservedWishesQueryKey,
} from '../api/query-keys';
import { mergePages } from '../api/wishlists';
import { useMe } from '../auth/use-me';
import { BrowserReservations } from '../components/BrowserReservations';
import { GuestWishReservation } from '../components/GuestWishReservation';
import { SharedWishlistView } from '../components/SharedWishlistView';
import i18n, { detectLanguage } from '../i18n';
import { browserLocale } from '../i18n/browser-locale';
import { errorMessageKey } from '../i18n/error-message';

// User Story 3, гостевой просмотр `/s#<token>`, G-1 `GET /api/public/wishlist`
// (specs/006-wishlist-access/contracts/api.md, «Страницы web» → `/s`; research.md, R-5, R-6, R-15,
// R-17; FR-018, FR-024, FR-026, FR-031). Свой каркас: навигации приложения и ссылок на данные
// семьи нет; страница вне `RequireAuth`, `RequireGuest` и `SessionLayout` — переадресации нет,
// язык профиля не применяется.
//
// Токен — весь фрагмент адреса (ADR-009, R-4). Он остаётся в адресной строке, уходит только в
// заголовке G-1…G-3 и не попадает в ключ кэша, хранилища браузера и тексты ошибок (R-15, S-11).
//
// F6 US3 (specs/010-reservations/contracts/api.md, «Страницы web», «Итог действия и фокус»;
// research.md, R-12): занятые желания — только после «Показать занятые», гостевая бронь, личная
// ссылка, «Мои брони в этом браузере».

// Формат токена R-4: 43 символа base64url. Фрагмент не декодируется: `%`-последовательность —
// просто не токен, исключения разбора нет (S-11).
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function tokenFromHash(hash: string): string | null {
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  return TOKEN_PATTERN.test(fragment) ? fragment : null;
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

interface GuestWishlistProps {
  token: string;
  // E-2 ответил `401`. Вошёл, загрузка, другая ошибка — `false` (S-2).
  signedOut: boolean;
  onRecordsChanged: () => void;
}

function GuestWishlist({ token, signedOut, onRecordsChanged }: GuestWishlistProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = usePublicWishlist(token);
  const [takenShown, setTakenShown] = useState(false);
  const reserved = useReservedWishes(token, takenShown);
  const [announcement, setAnnouncement] = useState('');
  const warningId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusLost = useRef(false);

  // Строка с фокусом исчезла после перечитывания — фокус на `h1`. Без зависимостей: она исчезает
  // только при рендере страницы.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    headingRef.current?.focus();
  });

  if (query.status === 'pending') return <p role="status">{t('app.loading')}</p>;

  const header = query.data?.pages[0]?.wishlist;
  // `404`, в том числе следующей страницы и G-2, — ссылка недействительна; загруженные желания
  // скрыты.
  if (isNotFoundError(reserved.error)) return <InvalidLink />;
  if (query.status === 'error' || query.isFetchNextPageError || !header) {
    if (isNotFoundError(query.error)) return <InvalidLink />;
    return (
      <p role="alert" className="form-error">
        {t(errorMessageKey(query.error))}
      </p>
    );
  }

  // Повторное нажатие перечитывает G-2; запрос, который уже идёт, не дублируется.
  async function showTaken() {
    setTakenShown(true);
    setAnnouncement('');
    const result = await reserved.refetch({ cancelRefetch: false });
    if (result.isSuccess) setAnnouncement(t('reservations.guest.takenShown'));
  }

  const wishes = mergePages(query.data.pages);
  const taken = new Set(takenShown ? reserved.data?.wishIds : undefined);

  return (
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
          {wishes.length > 0 && (
            <div className="guest-reservations">
              <button
                type="button"
                aria-describedby={warningId}
                onClick={() => {
                  void showTaken();
                }}
              >
                {t('reservations.guest.showTaken')}
              </button>
              <p id={warningId} className="item-line">
                {t('reservations.guest.ownerWarning')}
              </p>
              {reserved.isError && !reserved.isFetching && (
                <p role="alert" className="form-error">
                  {t(errorMessageKey(reserved.error))}
                </p>
              )}
            </div>
          )}
        </>
      }
      renderReservation={(wish, titleId) => (
        <GuestWishReservation
          wish={wish}
          titleId={titleId}
          linkToken={token}
          ownAllowed={signedOut || takenShown}
          taken={taken.has(wish.id)}
          // Инвалидация перечитывает только включённый запрос: до «Показать занятые» G-2 нет
          // (FR-023, ✅ Q-100).
          onTaken={() => queryClient.invalidateQueries({ queryKey: reservedWishesQueryKey })}
          onUnavailable={() => queryClient.invalidateQueries({ queryKey: publicWishlistQueryKey })}
          onRecordsChanged={onRecordsChanged}
          onAnnounce={setAnnouncement}
        />
      )}
      hasNextPage={query.hasNextPage}
      loadingMore={query.isFetchingNextPage}
      onLoadMore={() => {
        void query.fetchNextPage();
      }}
      locale={browserLocale()}
    />
  );
}

// Содержимое одной ссылки и одного пользователя. Блок броней браузера есть всегда, в том числе при
// недействительной ссылке (FR-030).
function GuestContent({ token, signedOut }: { token: string | null; signedOut: boolean }) {
  const [recordsVersion, setRecordsVersion] = useState(0);
  return (
    <>
      {token !== null ? (
        <GuestWishlist
          token={token}
          signedOut={signedOut}
          onRecordsChanged={() => {
            setRecordsVersion((version) => version + 1);
          }}
        />
      ) : (
        <InvalidLink />
      )}
      <BrowserReservations recordsVersion={recordsVersion} locale={browserLocale()} />
    </>
  );
}

export function GuestWishlistPage() {
  const { t } = useTranslation();
  const { hash } = useLocation();
  const queryClient = useQueryClient();
  const me = useMe();
  // `undefined` — E-2 ещё не ответил, `null` — сессии нет.
  const userId = me.data === undefined ? undefined : (me.data?.user.id ?? null);

  // Смена фрагмента, в том числе переходом внутри приложения без `hashchange`, и первое открытие
  // страницы удаляют кэш G-1 и гостевых броней до рендера данных: ключи без токена, данные прежней
  // ссылки не показываются под новой (S-12; F6 S-5). Сменился пользователь — то же с гостевыми
  // бронями; первый ответ E-2 сменой не считается (F6 S-2). Новый `id` сбрасывает показ, раскрытие
  // и итог брони. Сравнение — во время рендера: React повторяет рендер страницы с новым состоянием
  // до рендера дочерних компонентов.
  const [view, setView] = useState<{
    id: number;
    hash: string | null;
    userId: string | null | undefined;
  }>({ id: 0, hash: null, userId });
  const hashChanged = view.hash !== hash;
  const userChanged = userId !== undefined && view.userId !== userId;
  if (hashChanged || userChanged) {
    const reset = hashChanged || view.userId !== undefined;
    if (hashChanged) queryClient.removeQueries({ queryKey: publicWishlistQueryKey });
    if (reset) queryClient.removeQueries({ queryKey: guestReservationsQueryKey });
    setView({
      id: reset ? view.id + 1 : view.id,
      hash,
      userId: userId === undefined ? view.userId : userId,
    });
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
      <GuestContent
        key={view.id}
        token={tokenFromHash(hash)}
        signedOut={me.isSuccess && me.data === null}
      />
    </main>
  );
}
