import type { GiftNoteInput } from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';

import { useSaveGiftNote } from '../api/gift-notes';
import { GiftNoteForm } from '../components/GiftNoteForm';

// Новая идея подарка, GN-2 (specs/016-gift-notes/spec.md, US1).
export function GiftNoteCreatePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const save = useSaveGiftNote();

  async function handleSubmit(input: GiftNoteInput) {
    await save.mutateAsync(input);
    await navigate('/gift-notes');
  }

  return (
    <main className="page">
      <h1>{t('giftNotes.new.title')}</h1>
      <GiftNoteForm onSubmit={handleSubmit} />
      <p className="form-footer">
        <Link to="/gift-notes">{t('giftNotes.edit.backToList')}</Link>
      </p>
    </main>
  );
}
