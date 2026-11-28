import {
  invitationCreatedSchema,
  invitationsResponseSchema,
  type Invitation,
  type InvitationsResponse,
} from '@family-wishlist/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiFetch } from '../api/client';
import { invitationsQueryKey } from '../api/query-keys';
import { useMe } from '../auth/use-me';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DateTime } from '../components/DateTime';
import { SecretLinkPanel } from '../components/SecretLinkPanel';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';

// User Story 3: E-6 `GET /api/invitations`, E-7 `POST /api/invitations`,
// E-8 `DELETE /api/invitations/:id` (contracts/api.md). Доступ — admin (`docs/permissions.md`).

async function fetchInvitations(): Promise<InvitationsResponse> {
  return invitationsResponseSchema.parse(await apiFetch<unknown>('/api/invitations'));
}

function InvitationsManager() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: invitationsQueryKey, queryFn: fetchInvitations });

  // FR-038: ссылка с токеном — только в состоянии страницы, не в кэше запросов.
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<Invitation | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [actionError, setActionError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторного запроса до перерисовки кнопки.
  const createInFlight = useRef(false);
  const revokeInFlight = useRef(false);
  const createButton = useRef<HTMLButtonElement>(null);
  // Куда вернуть фокус после диалога, если строка приглашения исчезла.
  const focusAfterDialog = useRef<HTMLElement | null>(null);

  async function handleCreate() {
    if (createInFlight.current) return;
    createInFlight.current = true;
    setCreating(true);
    setActionError(null);
    try {
      const { url, ...invitation } = invitationCreatedSchema.parse(
        await apiFetch<unknown>('/api/invitations', { method: 'POST' }),
      );
      setCreatedUrl(url);
      // Новое приглашение — первая строка; в кэш попадает без ссылки.
      queryClient.setQueryData<InvitationsResponse>(
        invitationsQueryKey,
        (current) =>
          current && {
            invitations: [
              invitation,
              ...current.invitations.filter((item) => item.id !== invitation.id),
            ],
          },
      );
      void queryClient.invalidateQueries({ queryKey: invitationsQueryKey });
    } catch (error) {
      setActionError(errorMessageKey(error));
    } finally {
      createInFlight.current = false;
      setCreating(false);
    }
  }

  function openRevokeDialog(invitation: Invitation) {
    focusAfterDialog.current = null;
    setRevokeTarget(invitation);
  }

  async function handleRevoke(invitation: Invitation) {
    if (revokeInFlight.current) return;
    revokeInFlight.current = true;
    setRevoking(true);
    setActionError(null);
    try {
      await apiFetch<unknown>(`/api/invitations/${invitation.id}`, { method: 'DELETE' });
      queryClient.setQueryData<InvitationsResponse>(
        invitationsQueryKey,
        (current) =>
          current && {
            invitations: current.invitations.filter((item) => item.id !== invitation.id),
          },
      );
      focusAfterDialog.current = createButton.current;
    } catch (error) {
      setActionError(errorMessageKey(error));
    } finally {
      revokeInFlight.current = false;
      setRevoking(false);
      setRevokeTarget(null);
      // И после отказа: приглашение могло стать недействующим (`409`, `404`).
      void queryClient.invalidateQueries({ queryKey: invitationsQueryKey });
    }
  }

  return (
    <>
      <button
        ref={createButton}
        type="button"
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
      {createdUrl !== null && (
        <SecretLinkPanel
          key={createdUrl}
          url={createdUrl}
          labels={{
            link: t('invitations.linkLabel'),
            hint: t('invitations.linkHint'),
            copy: t('invitations.copy'),
            copied: t('invitations.copied'),
            close: t('invitations.close'),
          }}
          onClose={() => {
            setCreatedUrl(null);
            createButton.current?.focus();
          }}
        />
      )}
      <h2>{t('invitations.listTitle')}</h2>
      {list.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {list.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(list.error))}
        </p>
      )}
      {list.status === 'success' &&
        (list.data.invitations.length === 0 ? (
          <p>{t('invitations.empty')}</p>
        ) : (
          <ul className="item-list">
            {list.data.invitations.map((invitation) => (
              <li key={invitation.id} className="item-row">
                <div>
                  <p className="item-line">
                    {t('invitations.createdAt')} <DateTime value={invitation.createdAt} />
                  </p>
                  <p className="item-line">
                    {t('invitations.expiresAt')} <DateTime value={invitation.expiresAt} />
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    openRevokeDialog(invitation);
                  }}
                >
                  {t('invitations.revoke')}
                </button>
              </li>
            ))}
          </ul>
        ))}
      {revokeTarget && (
        <ConfirmDialog
          title={t('invitations.revokeConfirm.title')}
          confirmLabel={t('invitations.revokeConfirm.confirm')}
          cancelLabel={t('invitations.revokeConfirm.cancel')}
          busy={revoking}
          restoreFocusTo={focusAfterDialog}
          onConfirm={() => {
            void handleRevoke(revokeTarget);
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
