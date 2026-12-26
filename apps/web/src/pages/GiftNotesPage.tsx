import type { GiftNote } from '@family-wishlist/shared';
import { Fragment, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import {
  useDeleteGiftNote,
  useForgetGiftNoteName,
  useGiftNoteRecipients,
  useGiftNotes,
} from '../api/gift-notes';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { recipientKey } from '../components/gift-note-recipients';
import { WishImage } from '../components/WishImage';
import { WishUrl } from '../components/WishUrl';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';

// Идеи подарков вошедшего, GN-1 и GN-4; запомненные имена, GN-5 и GN-6
// (specs/016-gift-notes/spec.md, US1, US2).
export function GiftNotesPage() {
  const { t } = useTranslation();
  const query = useGiftNotes();
  const names = useGiftNoteRecipients().data?.names ?? [];
  const deleteNote = useDeleteGiftNote();
  const forgetName = useForgetGiftNoteName();
  const [deleting, setDeleting] = useState<GiftNote | null>(null);
  const [actionError, setActionError] = useState<ErrorMessageKey | null>(null);
  // Удалённый элемент исчезает вместе с кнопкой: фокус — на заголовок.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const namesRef = useRef<HTMLHeadingElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const notes = query.data?.notes;

  async function handleDelete(noteId: string) {
    if (deleteNote.isPending) return;
    try {
      await deleteNote.mutateAsync(noteId);
      restoreFocusRef.current = headingRef.current;
    } catch (error) {
      setActionError(errorMessageKey(error));
    }
    setDeleting(null);
  }

  async function handleForget(nameId: string) {
    if (forgetName.isPending) return;
    setActionError(null);
    try {
      await forgetName.mutateAsync(nameId);
      // Последнее имя убирает и блок имён.
      (names.length > 1 ? namesRef : headingRef).current?.focus();
    } catch (error) {
      setActionError(errorMessageKey(error));
    }
  }

  return (
    <main className="page">
      <h1 ref={headingRef} tabIndex={-1}>
        {t('giftNotes.list.title')}
      </h1>
      <p className="field-hint">{t('giftNotes.list.private')}</p>
      <p className="form-footer">
        <Link to="/gift-notes/new" className="button-primary">
          {t('giftNotes.list.create')}
        </Link>
      </p>
      {query.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {query.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(query.error))}
        </p>
      )}
      {actionError && (
        <p role="alert" className="form-error">
          {t(actionError)}
        </p>
      )}
      {notes?.length === 0 && <p>{t('giftNotes.list.empty')}</p>}
      {notes && notes.length > 0 && (
        <ul className="item-list">
          {notes.map((note) => (
            <li key={note.id} className="item-row gift-note-row">
              <WishImage
                src={note.imageUrl}
                width={64}
                height={64}
                loading="lazy"
                className="wish-image-thumbnail"
              />
              <div className="wish-info">
                <span className="wish-title">{note.title}</span>
                {note.description !== null && (
                  <p className="item-line wish-description">{note.description}</p>
                )}
                {note.url !== null && (
                  <p className="item-line">
                    <WishUrl url={note.url} />
                  </p>
                )}
                <p className="item-line gift-note-recipients">
                  {note.recipients.length === 0
                    ? t('giftNotes.list.noRecipients')
                    : note.recipients.map((recipient, index) => (
                        <Fragment key={recipientKey(recipient)}>
                          {index === 0 ? `${t('giftNotes.list.recipients')} ` : ', '}
                          <bdi>{recipient.name}</bdi>
                        </Fragment>
                      ))}
                </p>
              </div>
              <div className="button-row">
                <Link to={`/gift-notes/${encodeURIComponent(note.id)}/edit`}>
                  {t('giftNotes.list.edit')}
                </Link>
                <button
                  type="button"
                  className="button-danger"
                  onClick={() => {
                    setActionError(null);
                    restoreFocusRef.current = null;
                    setDeleting(note);
                  }}
                >
                  {t('giftNotes.list.delete')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {names.length > 0 && (
        <section className="settings-section" aria-labelledby="gift-note-names">
          <h2 id="gift-note-names" ref={namesRef} tabIndex={-1}>
            {t('giftNotes.names.title')}
          </h2>
          <p className="field-hint">{t('giftNotes.names.hint')}</p>
          <ul className="item-list">
            {names.map(({ id, name }) => (
              <li key={id} className="item-row">
                <bdi>{name}</bdi>
                <button
                  type="button"
                  aria-label={t('giftNotes.names.forgetLabel', { name })}
                  disabled={forgetName.isPending}
                  onClick={() => {
                    void handleForget(id);
                  }}
                >
                  {t('giftNotes.names.forget')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {deleting && (
        <ConfirmDialog
          title={t('giftNotes.delete.confirmTitle')}
          confirmLabel={t('giftNotes.delete.confirm')}
          cancelLabel={t('giftNotes.delete.cancel')}
          busy={deleteNote.isPending}
          restoreFocusTo={restoreFocusRef}
          onConfirm={() => {
            void handleDelete(deleting.id);
          }}
          onCancel={() => {
            setDeleting(null);
          }}
        >
          <p>{t('giftNotes.delete.confirmText')}</p>
        </ConfirmDialog>
      )}
    </main>
  );
}
