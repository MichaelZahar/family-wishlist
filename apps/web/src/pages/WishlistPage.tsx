import type { WishlistWishesResponse } from '@family-wishlist/shared';
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';

import { isNotFoundError } from '../api/client';
import { useWishlistReservations } from '../api/reservations';
import {
  mergePages,
  useDeleteWishlist,
  useRemoveWish,
  useWishlist,
  useWishlistWishes,
} from '../api/wishlists';
import { ArchivesOn } from '../components/ArchivesOn';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EventDate } from '../components/EventDate';
import { useFocusLossOnRemoval } from '../components/focus-loss';
import { GiftIdeas } from '../components/GiftIdeas';
import { GiftedMark } from '../components/GiftedMark';
import { Price } from '../components/Price';
import { ReservationsError } from '../components/ReservationsError';
import { WishlistAccess } from '../components/WishlistAccess';
import { WishImage } from '../components/WishImage';
import { WishReservation } from '../components/WishReservation';
import { WishUrl } from '../components/WishUrl';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 1, L-3 `GET /api/wishlists/:wishlistId`, L-6 `GET /api/wishlists/:wishlistId/wishes`
// (specs/003-wishlists/contracts/api.md, «Страницы web»; FR-013, FR-017…FR-019, FR-021).
// «Показать ещё» — пока у последней страницы есть `nextCursor` (R-5). «Исключить» — User Story 3,
// L-8 без подтверждения (FR-016); «Изменить» и «Удалить» с подтверждением — User Story 4, L-5
// (FR-022, FR-024).
// F3, User Story 3: миниатюра 64 × 64 или заглушка и магазин — как в строке пула
// (specs/004-link-parsing/spec.md FR-049; research.md R-29, R-22).
// F6 (specs/010-reservations/contracts/api.md, «Страницы web»; research.md, R-12): под
// `/profiles/:profileId` — состояния и действия броней по L-16; о своём вишлисте ничего (FR-012).
// F9 (specs/011-gift-history/contracts/api.md, «Страницы web»; FR-009, FR-028, FR-029): архивный
// вишлист только читается; остаются «Удалить» и отзыв доступа.
export function WishlistPage() {
  const { profileId } = useSelectedProfile();
  const { wishlistId = '' } = useParams();
  // Итог действия и открытый диалог не переходят в другой вишлист или профиль.
  return <WishlistView key={`${profileId ?? ''}/${wishlistId}`} wishlistId={wishlistId} />;
}

function WishlistView({ wishlistId }: { wishlistId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { profileId, profilePath } = useSelectedProfile();
  const isChild = profileId !== undefined;
  const wishlist = useWishlist(wishlistId);
  const wishesQuery = useWishlistWishes(wishlistId);
  const removeWish = useRemoveWish(wishlistId);
  const deleteWishlist = useDeleteWishlist();
  const wishes = mergePages(wishesQuery.data?.pages);
  const basePath = profilePath(`/wishlists/${encodeURIComponent(wishlistId)}`);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ErrorMessageKey | null>(null);
  const [confirming, setConfirming] = useState(false);
  const reservations = useWishlistReservations(wishlistId);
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

  // `404` — желание уже исключено в другой вкладке: состав перезапрошен, ошибки нет.
  async function handleRemove(wishId: string) {
    if (removingId !== null) return;
    setRemovingId(wishId);
    setActionError(null);
    try {
      await removeWish.mutateAsync(wishId);
    } catch (error) {
      if (!isNotFoundError(error)) setActionError(errorMessageKey(error));
    } finally {
      setRemovingId(null);
    }
  }

  // `404` — вишлист уже удалён в другой вкладке: результат тот же, переход на список.
  async function handleDelete() {
    if (deleteWishlist.isPending) return;
    setActionError(null);
    // Архивный вишлист открывают из архива — туда и возврат.
    const listPath = wishlist.data?.archive ? '/wishlists/archive' : '/wishlists';
    try {
      await deleteWishlist.mutateAsync(wishlistId);
    } catch (error) {
      if (!isNotFoundError(error)) {
        setConfirming(false);
        setActionError(errorMessageKey(error));
        return;
      }
    }
    await navigate(profilePath(listPath));
  }

  if (wishlist.status === 'pending') {
    return (
      <main className="page">
        <p role="status">{t('app.loading')}</p>
      </main>
    );
  }

  if (wishlist.status === 'error') {
    return <WishlistNotAvailable messageKey={errorMessageKey(wishlist.error)} />;
  }

  const { archive, archivesOn } = wishlist.data;
  const archived = archive !== null;
  // У архивного вместо события — его снимок (FR-009).
  const event = archive
    ? { title: archive.eventTitle, date: archive.eventDate, yearly: false }
    : wishlist.data.event;

  // Прежние состояния остаются и при ошибке перечитывания; до первого ответа их нет.
  const states =
    isChild && reservations.data
      ? new Map(
          reservations.data.reservations.map((reservation) => [reservation.wishId, reservation]),
        )
      : undefined;

  return (
    <main className="page">
      <h1 ref={headingRef} tabIndex={isChild ? -1 : undefined}>
        {wishlist.data.title}
      </h1>
      <ProfileLabel />
      {/* Событие вишлиста: название и дата (FR-003, FR-038). */}
      {event && (
        <p className="item-line">
          {event.title} · <EventDate date={event.date} yearly={event.yearly} />
        </p>
      )}
      {archivesOn !== null && <ArchivesOn date={archivesOn} />}
      {archived && <p className="item-line">{t('history.archive.mark')}</p>}
      <div className="button-row">
        {!archived && (
          <>
            <Link to={`${basePath}/add`} className="button-primary">
              {t('wishlists.view.addWishes')}
            </Link>
            <Link to={`${basePath}/edit`}>{t('wishlists.view.edit')}</Link>
          </>
        )}
        <button
          type="button"
          className="button-danger"
          onClick={() => {
            setActionError(null);
            setConfirming(true);
          }}
        >
          {t('wishlists.view.delete')}
        </button>
      </div>
      {actionError && (
        <p role="alert" className="form-error">
          {t(actionError)}
        </p>
      )}
      {/* F16: «Ваши идеи» для ребёнка; о своём вишлисте идей не бывает. */}
      {isChild && <GiftIdeas wishlistId={wishlistId} />}
      {isChild && (
        <p role="status" className="reservation-status">
          {announcement}
        </p>
      )}
      {isChild && reservations.isError && wishes.length > 0 && (
        <ReservationsError
          focusLost={focusLost}
          onRetry={() => {
            void reservations.refetch();
          }}
        />
      )}
      {wishesQuery.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {wishesQuery.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(wishesQuery.error))}
        </p>
      )}
      {wishesQuery.status === 'success' && wishes.length === 0 && (
        <p>{t('wishlists.view.empty')}</p>
      )}
      {wishes.length > 0 && (
        <ul className="item-list">
          {wishes.map((wish) => (
            <WishlistWishRow
              key={wish.id}
              wish={wish}
              // L-6 и L-16 сообщают об одном: «Подарено» показывается один раз (F9).
              giftedMark={wish.gifted && !states?.get(wish.id)?.gifted}
              reservation={
                states && (
                  <WishReservation
                    wish={wish}
                    reservation={states.get(wish.id)}
                    archived={archived}
                    focusLost={focusLost}
                    onAnnounce={setAnnouncement}
                  />
                )
              }
              focusLost={isChild ? focusLost : undefined}
              removeDisabled={removingId !== null}
              onRemove={
                archived
                  ? undefined
                  : () => {
                      void handleRemove(wish.id);
                    }
              }
            />
          ))}
        </ul>
      )}
      {wishesQuery.hasNextPage && (
        <p className="form-footer">
          <button
            type="button"
            disabled={wishesQuery.isFetchingNextPage}
            onClick={() => {
              if (wishesQuery.isFetchingNextPage) return;
              void wishesQuery.fetchNextPage();
            }}
          >
            {t('wishlists.view.loadMore')}
          </button>
        </p>
      )}
      {/* F5: блок «Доступ» — получатели и открытие участникам (specs/006-wishlist-access). */}
      <WishlistAccess wishlistId={wishlistId} archived={archived} />
      <p className="form-footer">
        {archived ? (
          <Link to={profilePath('/wishlists/archive')}>{t('wishlists.view.backToArchive')}</Link>
        ) : (
          <Link to={profilePath('/wishlists')}>{t('wishlists.view.backToList')}</Link>
        )}
      </p>
      {confirming && (
        <ConfirmDialog
          title={t('wishlists.delete.confirmTitle')}
          confirmLabel={t('wishlists.delete.confirm')}
          cancelLabel={t('wishlists.delete.cancel')}
          busy={deleteWishlist.isPending}
          onConfirm={() => {
            void handleDelete();
          }}
          onCancel={() => {
            setConfirming(false);
          }}
        >
          <p>{t('wishlists.delete.confirmText')}</p>
        </ConfirmDialog>
      )}
    </main>
  );
}

interface WishlistWishRowProps {
  wish: WishlistWishesResponse['wishes'][number];
  giftedMark: boolean;
  // Состояние и действие брони; `WishImage` при их смене не перемонтируется (FR-016).
  reservation: ReactNode;
  focusLost: RefObject<boolean> | undefined;
  removeDisabled: boolean;
  // Нет — состав не меняется: вишлист в архиве (F9, FR-028).
  onRemove: (() => void) | undefined;
}

function WishlistWishRow({
  wish,
  giftedMark,
  reservation,
  focusLost,
  removeDisabled,
  onRemove,
}: WishlistWishRowProps) {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const rowRef = useRef<HTMLLIElement>(null);
  useFocusLossOnRemoval(rowRef, focusLost);

  return (
    <li ref={rowRef} className="item-row wish-row">
      <WishImage
        src={wish.imageUrl}
        width={64}
        height={64}
        loading="lazy"
        className="wish-image-thumbnail"
      />
      <div className="wish-info">
        <Link to={profilePath(`/wishes/${encodeURIComponent(wish.id)}`)} className="wish-title">
          {wish.title}
        </Link>
        {wish.store !== null && <p className="item-line wish-store">{wish.store}</p>}
        {wish.price !== null && (
          <p className="item-line">
            <Price price={wish.price} currency={wish.currency} />
          </p>
        )}
        {wish.url !== null && (
          <p className="item-line">
            <WishUrl url={wish.url} />
          </p>
        )}
        {giftedMark && <GiftedMark />}
        {reservation}
      </div>
      {onRemove && (
        <button type="button" disabled={removeDisabled} onClick={onRemove}>
          {t('wishlists.view.removeWish')}
        </button>
      )}
    </li>
  );
}

// Отказ L-3 без данных вишлиста и действий над ним (FR-040…FR-042).
export function WishlistNotAvailable({ messageKey }: { messageKey: ErrorMessageKey }) {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  return (
    <main className="page">
      <p role="alert" className="form-error">
        {t(messageKey)}
      </p>
      <p className="form-footer">
        <Link to={profilePath('/wishlists')}>{t('wishlists.view.backToList')}</Link>
      </p>
    </main>
  );
}
