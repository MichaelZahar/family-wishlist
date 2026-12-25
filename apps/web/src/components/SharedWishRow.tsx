import type { SharedWish } from '@family-wishlist/shared';
import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { useFocusLossOnRemoval } from './focus-loss';
import { Price } from './Price';
import { WishImage } from './WishImage';
import { WishUrl } from './WishUrl';

// Строка желания получателя и гостя (specs/006-wishlist-access/contracts/api.md, «Страницы web»;
// research.md, R-17; FR-011, FR-012, FR-015). Страницы желания и действий изменения нет. Описание
// свёрнуто: до раскрытия оно в элементе с `hidden`. Название, магазин и описание — в `<bdi>`:
// строки до F5 могут содержать U+202E (S-10). Картинка — `WishImage` (ADR-008, C24).
// `locale` — локаль цены на `/s` (R-17, FR-031); без него — язык интерфейса.
// `reservation` — состояние и действие брони (F6, specs/010-reservations/research.md, R-12): меняет
// только свою часть строки, `WishImage` не перемонтируется (FR-016). `focusLost` — строка с фокусом
// исчезла, фокус переводит страница.
// `titleId` — `id` названия: на него ссылаются действия `reservation`.
interface SharedWishRowProps {
  wish: SharedWish;
  titleId?: string | undefined;
  locale?: string | undefined;
  reservation?: ReactNode;
  focusLost?: RefObject<boolean> | undefined;
}

export function SharedWishRow({
  wish,
  titleId,
  locale,
  reservation,
  focusLost,
}: SharedWishRowProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const descriptionId = useId();
  const rowRef = useRef<HTMLLIElement>(null);
  useFocusLossOnRemoval(rowRef, focusLost);

  return (
    <li ref={rowRef} className="item-row shared-wish-row">
      <WishImage
        src={wish.imageUrl}
        width={64}
        height={64}
        loading="lazy"
        className="wish-image-thumbnail"
      />
      <div className="wish-info shared-wish-info">
        <bdi id={titleId} className="wish-title">
          {wish.title}
        </bdi>
        {wish.store !== null && (
          <p className="item-line wish-store">
            <bdi>{wish.store}</bdi>
          </p>
        )}
        {wish.price !== null && (
          <p className="item-line">
            <Price price={wish.price} currency={wish.currency} locale={locale} />
          </p>
        )}
        {wish.url !== null && (
          <p className="item-line">
            <WishUrl url={wish.url} />
          </p>
        )}
        {reservation}
        {wish.description !== null && (
          <>
            <button
              type="button"
              className="shared-wish-toggle"
              aria-expanded={expanded}
              aria-controls={descriptionId}
              onClick={() => {
                setExpanded((value) => !value);
              }}
            >
              {t(expanded ? 'shared.wish.hideDescription' : 'shared.wish.showDescription')}
            </button>
            <p id={descriptionId} className="shared-wish-description" hidden={!expanded}>
              <bdi>{wish.description}</bdi>
            </p>
          </>
        )}
      </div>
    </li>
  );
}
