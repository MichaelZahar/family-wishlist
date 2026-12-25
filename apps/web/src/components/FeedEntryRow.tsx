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

  return (
    <li className="item-row">
      <div className="wish-info feed-entry">
        {isNew && <p className="feed-new">{t('feed.new')}</p>}
        <p className="item-line">
          <FeedEntryText entry={entry} />
        </p>
        {entry.type === 'wish_added' && entry.wishCount > 1 && (
          <AddedTitles titles={entry.wishTitles} />
        )}
        {/* Порядок — порядок ответа: открытые последними первыми (FR-037). */}
        <div className="feed-wishlists">
          {entry.wishlists.map((wishlist) => (
            <Link
              key={wishlist.id}
              to={`/shared/${encodeURIComponent(wishlist.id)}`}
              className="wish-title"
            >
              <bdi>{wishlist.title}</bdi>
            </Link>
          ))}
        </div>
        <OwnerName name={entry.ownerDisplayName} />
        <p className="item-line">
          <DateTime value={entry.time} />
        </p>
      </div>
    </li>
  );
}

// Первые три названия пакетного добавления (FR-035) — списком: в самих названиях бывают запятые, а
// длинные переносятся на узком экране. Ключ — место: названия могут совпадать.
function AddedTitles({ titles }: { titles: readonly string[] }) {
  return (
    <ul className="feed-titles">
      {titles.map((title, index) => (
        <li key={index}>
          <bdi>{title}</bdi>
        </li>
      ))}
    </ul>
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
      // По числу, а не по форме `_one`: в `ru` она есть и у 21.
      if (entry.wishCount > 1) return t('feed.added', { count: entry.wishCount });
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
