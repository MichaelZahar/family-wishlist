import type { WishlistInput } from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import { useCreateWishlist } from '../api/wishlists';
import { WishlistForm } from '../components/WishlistForm';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 1, L-2 `POST /api/wishlists` (specs/003-wishlists/contracts/api.md, «Страницы web»;
// R-19). После создания — переход на вишлист.
export function WishlistCreatePage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const navigate = useNavigate();
  const createWishlist = useCreateWishlist();

  // Отказ API возвращается в форму: ошибки полей — под полями, прочее — над формой.
  async function handleSubmit(input: WishlistInput) {
    const wishlist = await createWishlist.mutateAsync(input);
    await navigate(profilePath(`/wishlists/${encodeURIComponent(wishlist.id)}`));
  }

  return (
    <main className="page">
      <h1>{t('wishlists.new.title')}</h1>
      <ProfileLabel />
      <WishlistForm onSubmit={handleSubmit} />
    </main>
  );
}
