import { useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';

import { isNotFoundError } from '../api/client';
import { usePublicWishlist, useReservedWishes } from '../api/public';
import {
  guestReservationQueryKey,
  guestReservationsQueryKey,
  publicWishlistQueryKey,
  reservedWishesQueryKey,
} from '../api/query-keys';
import { mergePages } from '../api/wishlists';
import { useMe } from '../auth/use-me';
import { BrowserReservations } from '../components/BrowserReservations';
import { GuestWishReservation } from '../components/GuestWishReservation';
import { SharedWishlistView } from '../components/SharedWishlistView';
import { tokenFromHash } from '../guest/token';
import { browserLocale } from '../i18n/browser-locale';
import { errorMessageKey } from '../i18n/error-message';
import { useBrowserLanguage } from '../i18n/use-browser-language';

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
  cancelledTokens: ReadonlySet<string>;
  onCancelled: (wishId: string, reservationToken: string) => void;
  onRecordsChanged: () => void;
  onAnnounce: (message: string) => void;
}

function GuestWishlist({
  token,
  signedOut,
  cancelledTokens,
  onCancelled,
  onRecordsChanged,
  onAnnounce,
}: GuestWishlistProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = usePublicWishlist(token);
  const [takenShown, setTakenShown] = useState(false);
  const reserved = useReservedWishes(token, takenShown);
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
    onAnnounce('');
    const result = await reserved.refetch({ cancelRefetch: false });
    if (result.isSuccess) onAnnounce(t('reservations.guest.takenShown'));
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
        wishes.length > 0 && (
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
        )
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
          cancelledTokens={cancelledTokens}
          onCancelled={onCancelled}
          onAnnounce={onAnnounce}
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

// Содержимое одной ссылки и одного пользователя. Блок броней браузера и `role="status"` есть всегда,
// в том числе при недействительной ссылке (FR-030, FR-052).
function GuestContent({ token, signedOut }: { token: string | null; signedOut: boolean }) {
  const queryClient = useQueryClient();
  const [recordsVersion, setRecordsVersion] = useState(0);
  const [cancelledTokens, setCancelledTokens] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState('');

  function handleRecordsChanged() {
    setRecordsVersion((version) => version + 1);
  }

  // Строка и раскрытый блок показывают одну бронь: отмена в любом из них убирает её из обоих.
  function handleCancelled(wishId: string, reservationToken: string) {
    queryClient.removeQueries({ queryKey: guestReservationQueryKey(wishId), exact: true });
    setCancelledTokens((tokens) => new Set(tokens).add(reservationToken));
    handleRecordsChanged();
  }

  return (
    <>
      <p role="status" className="reservation-status">
        {announcement}
      </p>
      {token !== null ? (
        <GuestWishlist
          token={token}
          signedOut={signedOut}
          cancelledTokens={cancelledTokens}
          onCancelled={handleCancelled}
          onRecordsChanged={handleRecordsChanged}
          onAnnounce={setAnnouncement}
        />
      ) : (
        <InvalidLink />
      )}
      <BrowserReservations
        recordsVersion={recordsVersion}
        locale={browserLocale()}
        onCancelled={handleCancelled}
        onAnnounce={setAnnouncement}
      />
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

  useBrowserLanguage();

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
