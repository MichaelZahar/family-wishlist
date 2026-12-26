import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useWishlistGiftNotes } from '../api/gift-notes';
import { WishUrl } from './WishUrl';

const COLLAPSED_COUNT = 3;

// «Ваши идеи» в открытом вишлисте (specs/016-gift-notes/spec.md, US3). Идей нет, запрос идёт или не
// удался — блока нет: вишлист от него не зависит.
export function GiftIdeas({ wishlistId }: { wishlistId: string }) {
  const { t } = useTranslation();
  const titleId = useId();
  const [showAll, setShowAll] = useState(false);
  const notes = useWishlistGiftNotes(wishlistId).data?.notes ?? [];
  if (notes.length === 0) return null;
  const visible = showAll ? notes : notes.slice(0, COLLAPSED_COUNT);

  return (
    <section className="gift-ideas" aria-labelledby={titleId}>
      <h2 id={titleId}>{t('giftNotes.ideas.title')}</h2>
      <p className="field-hint">{t('giftNotes.ideas.private')}</p>
      <ul>
        {visible.map(({ id, title, description, url }, index) => (
          <li
            key={id}
            // «Показать все» исчезает: фокус — на первую из открытых идей.
            tabIndex={showAll && index === COLLAPSED_COUNT ? -1 : undefined}
            ref={
              showAll && index === COLLAPSED_COUNT
                ? (element) => {
                    element?.focus();
                  }
                : undefined
            }
          >
            <span className="wish-title">{title}</span>
            {description !== null && <p className="item-line wish-description">{description}</p>}
            {url !== null && (
              <p className="item-line">
                <WishUrl url={url} />
              </p>
            )}
            <Link
              to={`/gift-notes/${encodeURIComponent(id)}/edit`}
              aria-label={t('giftNotes.ideas.edit', { title })}
            >
              {t('giftNotes.ideas.editShort')}
            </Link>
          </li>
        ))}
      </ul>
      {visible.length < notes.length && (
        <button
          type="button"
          onClick={() => {
            setShowAll(true);
          }}
        >
          {t('giftNotes.ideas.showAll', { total: notes.length })}
        </button>
      )}
    </section>
  );
}
