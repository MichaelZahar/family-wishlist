import { invitationCreatedSchema, type InvitationHistoryItem } from '@family-wishlist/shared';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiFetch } from '../api/client';
import {
  mergeHistoryPages,
  useInvitationHistory,
  useRefreshInvitations,
  useRevokeInvitation,
} from '../api/invitations';
import { useMe } from '../auth/use-me';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DateTime } from '../components/DateTime';
import { SecretLinkPanel } from '../components/SecretLinkPanel';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';

// User Story 3 F1: E-7 `POST /api/invitations`, E-8 `DELETE /api/invitations/:id`
// (specs/001-auth-family/contracts/api.md). F7: E-6 — история приглашений вместо списка
// действующих (specs/005-admin-panel/contracts/api.md, «Страницы web»; research.md, R-10, R-11).
// Доступ — admin (`docs/permissions.md`).

function HistoryEntry({
  invitation,
  onRevoke,
}: {
  invitation: InvitationHistoryItem;
  onRevoke: (invitation: InvitationHistoryItem) => void;
}) {
  const { t } = useTranslation();
  const deleted = t('invitations.history.deletedMember');

  return (
    <li className="item-row">
      <div>
        <p className="item-line invitation-status">
          {t(`invitations.history.status.${invitation.status}`)}
        </p>
        <p className="item-line">
          {t('invitations.history.createdBy')} {invitation.createdByName ?? deleted}
        </p>
        {invitation.status === 'used' && (
          <p className="item-line">
            {t('invitations.history.usedBy')} {invitation.usedByName ?? deleted}
          </p>
        )}
        <p className="item-line">
          {t('invitations.history.createdAt')} <DateTime value={invitation.createdAt} />
        </p>
        <p className="item-line">
          {t('invitations.history.expiresAt')} <DateTime value={invitation.expiresAt} />
        </p>
        {invitation.usedAt !== null && (
          <p className="item-line">
            {t('invitations.history.usedAt')} <DateTime value={invitation.usedAt} />
          </p>
        )}
        {invitation.revokedAt !== null && (
          <p className="item-line">
            {t('invitations.history.revokedAt')} <DateTime value={invitation.revokedAt} />
          </p>
        )}
      </div>
      {/* FR-025: отозвать можно только действующее. */}
      {invitation.status === 'active' && (
        <button
          type="button"
          onClick={() => {
            onRevoke(invitation);
          }}
        >
          {t('invitations.revoke')}
        </button>
      )}
    </li>
  );
}

function InvitationsManager() {
  const { t } = useTranslation();
  const history = useInvitationHistory();
  const refresh = useRefreshInvitations();
  const revoke = useRevokeInvitation();

  // FR-038: ссылка с токеном — только в состоянии страницы, не в кэше запросов.
  const [created, setCreated] = useState<{ id: string; url: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<InvitationHistoryItem | null>(null);
  const [actionError, setActionError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторного запроса до перерисовки кнопки.
  const createInFlight = useRef(false);
  const revokeInFlight = useRef(false);
  const createButton = useRef<HTMLButtonElement>(null);
  // Куда вернуть фокус после диалога, если кнопка «Отозвать» исчезла.
  const focusAfterDialog = useRef<HTMLElement | null>(null);

  const invitations = mergeHistoryPages(history.data?.pages);
  // U-1: приглашение отозвано или использовано в другом месте — ссылка уже не работает.
  const linkIsDead = invitations.some(
    ({ id, status }) => id === created?.id && status !== 'active',
  );

  async function handleCreate() {
    if (createInFlight.current) return;
    createInFlight.current = true;
    setCreating(true);
    setActionError(null);
    try {
      const { id, url } = invitationCreatedSchema.parse(
        await apiFetch<unknown>('/api/invitations', { method: 'POST' }),
      );
      setCreated({ id, url });
      // Запись нового приглашения — из ответа E-6, без ссылки (FR-024, FR-038).
      void refresh();
    } catch (error) {
      setActionError(errorMessageKey(error));
    } finally {
      createInFlight.current = false;
      setCreating(false);
    }
  }

  function invitationMailto(url: string): string {
    const subject = encodeURIComponent(t('invitations.mail.subject'));
    const body = encodeURIComponent(t('invitations.mail.body', { url }));
    return `mailto:?subject=${subject}&body=${body}`;
  }

  function openRevokeDialog(invitation: InvitationHistoryItem) {
    focusAfterDialog.current = null;
    setRevokeTarget(invitation);
  }

  function handleRevoke(invitation: InvitationHistoryItem) {
    if (revokeInFlight.current) return;
    revokeInFlight.current = true;
    setActionError(null);
    revoke.mutate(invitation.id, {
      onSuccess: () => {
        // Запись остаётся в состоянии `revoked`, её «Отозвать» исчезает.
        focusAfterDialog.current = createButton.current;
        // U-1: ссылка отозванного приглашения не работает, показывать её нечего.
        setCreated((current) => (current?.id === invitation.id ? null : current));
      },
      onError: (error) => {
        setActionError(errorMessageKey(error));
      },
      onSettled: () => {
        revokeInFlight.current = false;
        setRevokeTarget(null);
      },
    });
  }

  return (
    <>
      <button
        ref={createButton}
        type="button"
        className="button-primary"
        disabled={creating}
        onClick={() => {
          void handleCreate();
        }}
      >
        {t('invitations.create')}
      </button>
      {actionError && (
        <p role="alert" className="form-error">
          {t(actionError)}
        </p>
      )}
      {created !== null && !linkIsDead && (
        <SecretLinkPanel
          key={created.id}
          url={created.url}
          labels={{
            link: t('invitations.linkLabel'),
            hint: t('invitations.linkHint'),
            copy: t('invitations.copy'),
            copied: t('invitations.copied'),
            close: t('invitations.close'),
          }}
          onClose={() => {
            setCreated(null);
            createButton.current?.focus();
          }}
        >
          {/* F10, R-MAIL-10: письмо отправляет почтовая программа admin, адрес система не получает. */}
          <p>
            <a href={invitationMailto(created.url)}>{t('invitations.mail.action')}</a>
          </p>
        </SecretLinkPanel>
      )}
      <h2>{t('invitations.history.title')}</h2>
      {history.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {history.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(history.error))}
        </p>
      )}
      {/* FR-027: пустая история — текст; «Создать приглашение» — кнопка выше. */}
      {history.status === 'success' && invitations.length === 0 && (
        <p>{t('invitations.history.empty')}</p>
      )}
      {/* Ревью T045, R-1: ошибка следующей страницы или перезапроса не скрывает загруженные
          записи — TanStack Query сохраняет `data` при `status === 'error'`. */}
      {invitations.length > 0 && (
        <ul className="item-list">
          {invitations.map((invitation) => (
            <HistoryEntry key={invitation.id} invitation={invitation} onRevoke={openRevokeDialog} />
          ))}
        </ul>
      )}
      {history.hasNextPage && (
        <button
          type="button"
          disabled={history.isFetchingNextPage}
          onClick={() => {
            void history.fetchNextPage();
          }}
        >
          {t('invitations.history.loadMore')}
        </button>
      )}
      {revokeTarget && (
        <ConfirmDialog
          title={t('invitations.revokeConfirm.title')}
          confirmLabel={t('invitations.revokeConfirm.confirm')}
          cancelLabel={t('invitations.revokeConfirm.cancel')}
          busy={revoke.isPending}
          restoreFocusTo={focusAfterDialog}
          onConfirm={() => {
            handleRevoke(revokeTarget);
          }}
          onCancel={() => {
            setRevokeTarget(null);
          }}
        >
          <p>{t('invitations.revokeConfirm.description')}</p>
        </ConfirmDialog>
      )}
    </>
  );
}

export function InvitationsPage() {
  const { t } = useTranslation();
  const { data: me } = useMe();

  return (
    <main className="page">
      <h1>{t('invitations.title')}</h1>
      {me?.role === 'admin' ? (
        <InvitationsManager />
      ) : (
        // member запросов к приглашениям не делает (FR-012, FR-037).
        <p role="alert" className="form-error">
          {t('errors.forbidden')}
        </p>
      )}
    </main>
  );
}
