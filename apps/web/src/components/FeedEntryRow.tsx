import type { FeedEntry } from '@family-wishlist/shared';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { DateTime } from './DateTime';
import { OwnerName } from './OwnerName';

// Запись ленты (specs/009-updates-feed/contracts/api.md, «Страницы web», «Ключи i18n»;
// research.md, R-15). Названия и имя владельца — в `<bdi>` (FR-043). `isNew` — пометка «Новое»
// текстом, а не только цветом (FR-026).
export function FeedEntryRow({ entry, isNew = false }: { entry: FeedEntry; isNew?: boolean }) {
  const { t } = useTranslation();
  // «Открыт вишлист» и «добавлено» — об одном вишлисте; несколько ссылок добавляет US5 (T077).
  const [wishlist] = entry.wishlists;

  return (
    <li className="item-row">
      <div className="wish-info feed-entry">
        {isNew && <p className="feed-new">{t('feed.new')}</p>}
        <p className="item-line">
          <FeedEntryText entry={entry} />
        </p>
        {wishlist && (
          <Link to={`/shared/${encodeURIComponent(wishlist.id)}`} className="wish-title">
            <bdi>{wishlist.title}</bdi>
          </Link>
        )}
        <OwnerName name={entry.ownerDisplayName} />
        <p className="item-line">
          <DateTime value={entry.time} />
        </p>
      </div>
    </li>
  );
}

// `Trans` повторно подставляет значения и разбирает теги в уже подставленной строке: название из
// `values` исказилось бы («{{fields}}», «&lt;b&gt;»). Поэтому в `values` — пустая строка, а название
// выводит компонент тега: `children` от `Trans` он не использует.
function WishTitle({ value }: { value: string }) {
  return <bdi>{value}</bdi>;
}

function FeedEntryText({ entry }: { entry: FeedEntry }) {
  const { t } = useTranslation();

  switch (entry.type) {
    case 'wish_added':
      return (
        <Trans
          i18nKey="feed.addedOne"
          values={{ title: '' }}
          components={{ bdi: <WishTitle value={entry.wishTitles[0] ?? ''} /> }}
        />
      );
    case 'wish_updated':
      return (
        <Trans
          i18nKey="feed.updated"
          values={{
            title: '',
            fields: entry.changedFields.map((field) => t(`feed.field.${field}`)).join(', '),
          }}
          components={{ bdi: <WishTitle value={entry.wishTitle} /> }}
        />
      );
    case 'wish_removed':
      return (
        <Trans
          i18nKey="feed.removed"
          values={{ title: '' }}
          components={{ bdi: <WishTitle value={entry.wishTitle} /> }}
        />
      );
    case 'wishlist_opened':
      return t('feed.opened');
  }
}
