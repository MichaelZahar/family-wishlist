import type { SharedWishlistSummary } from '@family-wishlist/shared';
import { Link } from 'react-router';

import { OwnerName } from './OwnerName';
import { SharedEventLine } from './SharedWishlistView';

// Список открытых вишлистов: `/shared` (SH-1) и `/shared/archive` (SH-4). Порядок — порядок ответа.
// Название и имя владельца — в `<bdi>` (F5, S-10).
export function SharedWishlistItems({
  wishlists,
}: {
  wishlists: readonly SharedWishlistSummary[];
}) {
  return (
    <ul className="item-list">
      {wishlists.map((wishlist) => (
        <li key={wishlist.id} className="item-row">
          <div className="wish-info">
            <Link to={`/shared/${encodeURIComponent(wishlist.id)}`} className="wish-title">
              <bdi>{wishlist.title}</bdi>
            </Link>
            <OwnerName name={wishlist.ownerDisplayName} />
            {wishlist.event && <SharedEventLine event={wishlist.event} />}
          </div>
        </li>
      ))}
    </ul>
  );
}
