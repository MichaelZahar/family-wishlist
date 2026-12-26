import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { useWishlistGiftNotes } from '../api/gift-notes';
import { WishImage } from './WishImage';
import { WishUrl } from './WishUrl';

// «Ваши идеи» в открытом вишлисте (specs/016-gift-notes/spec.md, US3): идеи в один ряд, лишние —
// прокруткой (Q-157). Идей нет, запрос идёт или не удался — блока нет: вишлист от него не зависит.
export function GiftIdeas({ wishlistId }: { wishlistId: string }) {
  const { t } = useTranslation();
  const titleId = useId();
  const notes = useWishlistGiftNotes(wishlistId).data?.notes ?? [];
  if (notes.length === 0) return null;

  return (
    <section className="gift-ideas" aria-labelledby={titleId}>
      <h2 id={titleId}>{t('giftNotes.ideas.title')}</h2>
      <p className="field-hint">{t('giftNotes.ideas.private')}</p>
      {/* Прокрутка с клавиатуры, когда ссылок в ряду нет (N-UX-02). */}
      <div className="gift-ideas-scroll" role="group" aria-labelledby={titleId} tabIndex={0}>
        <ul>
          {notes.map(({ id, title, url, imageUrl }) => (
            <li key={id}>
              <WishImage
                src={imageUrl}
                width={128}
                height={96}
                loading="lazy"
                className="gift-idea-image"
              />
              {url === null ? (
                <span className="gift-idea-title">{title}</span>
              ) : (
                <WishUrl url={url} label={title} className="gift-idea-title" />
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
