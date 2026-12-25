import type { SharedEvent, SharedWish, SharedWishlistHeader } from '@family-wishlist/shared';
import { useId, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { EventDate } from './EventDate';
import { OwnerName } from './OwnerName';
import { SharedWishRow } from './SharedWishRow';

// Событие открытого вишлиста: название и дата (FR-010, ✅ Q-59). Название — в `<bdi>` (S-10).
export function SharedEventLine({
  event,
  locale,
}: {
  event: SharedEvent;
  locale?: string | undefined;
}) {
  return (
    <p className="item-line">
      <bdi>{event.title}</bdi> ·{' '}
      <EventDate date={event.date} yearly={event.yearly} locale={locale} />
    </p>
  );
}

interface SharedWishlistViewProps {
  wishlist: SharedWishlistHeader;
  wishes: readonly SharedWish[];
  hasNextPage: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  // F6 (specs/010-reservations/contracts/api.md, «Страницы web»): сообщения броней между
  // заголовком и желаниями; состояние и действие в строке желания.
  notice?: ReactNode;
  // `titleId` — `id` названия желания для `aria-describedby`.
  renderReservation?: ((wish: SharedWish, titleId: string) => ReactNode) | undefined;
  // Строка с фокусом исчезла — страница переводит фокус на `h1` («Итог действия и фокус»).
  headingRef?: RefObject<HTMLHeadingElement | null> | undefined;
  focusLost?: RefObject<boolean> | undefined;
  // Локаль дат и цен гостевой страницы `/s` (R-17, FR-031); без неё — язык интерфейса.
  locale?: string | undefined;
}

// Открытый вишлист для получателя (`/shared/:wishlistId`) и гостя (`/s`): название, имя владельца,
// событие, желания (specs/006-wishlist-access/contracts/api.md, «Страницы web»; research.md, R-17;
// FR-010…FR-015). Действий изменения нет. Название и имя владельца — в `<bdi>` (S-10).
export function SharedWishlistView({
  wishlist,
  wishes,
  hasNextPage,
  loadingMore,
  onLoadMore,
  notice,
  renderReservation,
  headingRef,
  focusLost,
  locale,
}: SharedWishlistViewProps) {
  const { t } = useTranslation();
  const listId = useId();

  return (
    <>
      <h1 ref={headingRef} tabIndex={headingRef && -1}>
        <bdi>{wishlist.title}</bdi>
      </h1>
      <OwnerName name={wishlist.ownerDisplayName} />
      {wishlist.event && <SharedEventLine event={wishlist.event} locale={locale} />}
      {notice}
      {wishes.length === 0 ? (
        <p>{t('shared.view.empty')}</p>
      ) : (
        <ul className="item-list">
          {wishes.map((wish, index) => {
            const titleId = `${listId}-title-${String(index)}`;
            return (
              <SharedWishRow
                key={wish.id}
                wish={wish}
                titleId={titleId}
                locale={locale}
                reservation={renderReservation?.(wish, titleId)}
                focusLost={focusLost}
              />
            );
          })}
        </ul>
      )}
      {hasNextPage && (
        <p className="form-footer">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => {
              if (!loadingMore) onLoadMore();
            }}
          >
            {t('shared.view.loadMore')}
          </button>
        </p>
      )}
    </>
  );
}
