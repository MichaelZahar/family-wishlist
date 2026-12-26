import type { GiftNoteInput } from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';

import { useGiftNotes, useSaveGiftNote } from '../api/gift-notes';
import { GiftNoteForm } from '../components/GiftNoteForm';
import { errorMessageKey } from '../i18n/error-message';

// Изменение идеи, GN-3 (specs/016-gift-notes/spec.md, US1). Идея — из списка GN-1.
export function GiftNoteEditPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { noteId = '' } = useParams();
  const query = useGiftNotes();
  const save = useSaveGiftNote(noteId);
  const note = query.data?.notes.find(({ id }) => id === noteId);

  async function handleSubmit(input: GiftNoteInput) {
    await save.mutateAsync(input);
    await navigate('/gift-notes');
  }

  return (
    <main className="page">
      <h1>{t('giftNotes.edit.title')}</h1>
      {query.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {!note && query.status !== 'pending' && (
        <p role="alert" className="form-error">
          {query.status === 'error'
            ? t(errorMessageKey(query.error))
            : t('giftNotes.edit.notFound')}
        </p>
      )}
      {/* `key`: форма заполняется данными идеи один раз. */}
      {note && <GiftNoteForm key={note.id} initial={note} onSubmit={handleSubmit} />}
      <p className="form-footer">
        <Link to="/gift-notes">{t('giftNotes.edit.backToList')}</Link>
      </p>
    </main>
  );
}
