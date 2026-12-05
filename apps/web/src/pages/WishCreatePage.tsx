import type { WishInput } from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import { useCreateWish } from '../api/wishes';
import { WishForm } from '../components/WishForm';

// User Story 1, W-2 `POST /api/wishes` (contracts/api.md, «Страницы web»; R-15).
export function WishCreatePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const createWish = useCreateWish();

  // Отказ API возвращается в форму: ошибки полей — под полями.
  async function handleSubmit(input: WishInput) {
    await createWish.mutateAsync(input);
    await navigate('/wishes');
  }

  return (
    <main className="page">
      <h1>{t('wishes.new.title')}</h1>
      <WishForm onSubmit={handleSubmit} />
    </main>
  );
}
