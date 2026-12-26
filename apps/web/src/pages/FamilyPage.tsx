import {
  passwordResetLinkSchema,
  type Member,
  type PasswordResetLink,
} from '@family-wishlist/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';

import { apiFetch } from '../api/client';
import { useChangeRole, useFamilyMembers, useRemoveMember } from '../api/family';
import { endSession } from '../auth/session-cache';
import { useMe } from '../auth/use-me';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DateTime } from '../components/DateTime';
import { FamilyChildren } from '../components/FamilyChildren';
import { SecretLinkPanel } from '../components/SecretLinkPanel';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { FamilyRenameForm } from './FamilyRenameForm';

// FR-030, E-4 `GET /api/family/members`; User Story 4, E-5
// `POST /api/family/members/:profileId/password-reset` (contracts/api.md).
// F7: E-11 смена роли, E-12 удаление участника (specs/005-admin-panel/contracts/api.md,
// «Страницы web»; research.md, R-11). F8: блок «Детские профили» после списка участников
// (specs/007-child-profiles/contracts/api.md, «Страницы web»; research.md, R-11, R-13).

interface IssuedLink extends PasswordResetLink {
  displayName: string;
}

export function FamilyPage() {
  const { t } = useTranslation();
  const { data: me } = useMe();
  const members = useFamilyMembers();
  const nameIdPrefix = useId();
  const membersHeadingId = useId();

  // Ссылка с токеном — только в состоянии страницы, не в кэше запросов.
  const [resetLink, setResetLink] = useState<IssuedLink | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [resetError, setResetError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторного запроса до перерисовки кнопки: повторный выпуск гасит прежнюю ссылку (FR-024).
  const inFlight = useRef(false);
  // Кнопка, выпустившая ссылку: на неё возвращается фокус после закрытия панели.
  const issuedBy = useRef<HTMLButtonElement | null>(null);

  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const changeRole = useChangeRole();
  const removeMember = useRemoveMember();
  // Участник, удаление которого ждёт подтверждения (FR-010).
  const [removing, setRemoving] = useState<Member | null>(null);
  // Ошибка E-11 или E-12 — над списком (contracts/api.md F7, «Страницы web»).
  const [actionError, setActionError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторного E-11 или E-12 до перерисовки кнопки.
  const actionInFlight = useRef(false);
  // Строка удалённого участника исчезает вместе с кнопкой, открывшей диалог: фокус — на заголовок.
  const membersHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterDialog = useRef<HTMLElement | null>(null);

  const isAdmin = me?.role === 'admin';
  const actionBusy = changeRole.isPending || removeMember.isPending;
  // FR-008: единственный admin не видит у себя «Снять роль администратора» и «Удалить».
  // Число admin — по ответу E-4, свой профиль — `Me.profile.id`.
  const adminCount = members.data?.members.filter((member) => member.role === 'admin').length ?? 0;

  function canDropSelf(member: Member): boolean {
    return member.profileId !== me?.profile.id || adminCount > 1;
  }

  function startAction(): boolean {
    if (actionInFlight.current) return false;
    actionInFlight.current = true;
    setActionError(null);
    return true;
  }

  function finishAction(error?: unknown) {
    actionInFlight.current = false;
    if (error !== undefined) setActionError(errorMessageKey(error));
  }

  // E-11 без подтверждения: действие обратимо (R-11).
  function handleChangeRole(member: Member) {
    if (!startAction()) return;
    changeRole.mutate(
      { profileId: member.profileId, role: member.role === 'admin' ? 'member' : 'admin' },
      {
        onSuccess: () => {
          finishAction();
        },
        onError: (error) => {
          finishAction(error);
        },
      },
    );
  }

  function handleRemove(member: Member) {
    if (!startAction()) return;
    const self = member.profileId === me?.profile.id;
    removeMember.mutate(member.profileId, {
      onSuccess: () => {
        if (self) {
          // AC-9: как выход B-2 F1 — кэш, `me` = null, язык браузера, `/login`.
          void endSession(queryClient).then(() => navigate('/login', { replace: true }));
          return;
        }
        actionInFlight.current = false;
        focusAfterDialog.current = membersHeading.current;
        setRemoving(null);
      },
      onError: (error) => {
        finishAction(error);
        setRemoving(null);
      },
    });
  }

  async function handleIssue(member: Member, button: HTMLButtonElement) {
    if (inFlight.current) return;
    inFlight.current = true;
    setIssuing(true);
    setResetError(null);
    try {
      const link = passwordResetLinkSchema.parse(
        await apiFetch<unknown>(`/api/family/members/${member.profileId}/password-reset`, {
          method: 'POST',
        }),
      );
      issuedBy.current = button;
      setResetLink({ ...link, displayName: member.displayName });
    } catch (error) {
      setResetError(errorMessageKey(error));
    } finally {
      inFlight.current = false;
      setIssuing(false);
    }
  }

  return (
    <main className="page">
      <h1>{t('family.title')}</h1>
      {me && <p className="family-name">{me.family.name}</p>}
      {/* F7 US6: переименование — только admin (FR-034). */}
      {me && isAdmin && <FamilyRenameForm currentName={me.family.name} />}
      <h2 id={membersHeadingId} ref={membersHeading} tabIndex={-1}>
        {t('family.membersTitle')}
      </h2>
      {members.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {members.status === 'error' && (
        <p role="alert" className="form-error">
          {t('errors.generic')}
        </p>
      )}
      {actionError && (
        <p role="alert" className="form-error">
          {t(actionError)}
        </p>
      )}
      {members.status === 'success' && (
        <ul className="item-list" aria-labelledby={membersHeadingId}>
          {members.data.members.map((member) => {
            const nameId = `${nameIdPrefix}-${member.profileId}`;
            return (
              <li key={member.profileId} className="item-row">
                <div className="member-info">
                  <span id={nameId} className="member-name">
                    {member.displayName}
                  </span>
                  <span className="member-role">{t(`family.roles.${member.role}`)}</span>
                </div>
                {isAdmin && (
                  <div className="button-row member-actions">
                    {member.role === 'member' && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        aria-describedby={nameId}
                        onClick={() => {
                          handleChangeRole(member);
                        }}
                      >
                        {t('family.actions.makeAdmin')}
                      </button>
                    )}
                    {member.role === 'admin' && canDropSelf(member) && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        aria-describedby={nameId}
                        onClick={() => {
                          handleChangeRole(member);
                        }}
                      >
                        {t('family.actions.removeAdmin')}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={issuing}
                      aria-describedby={nameId}
                      onClick={(event) => {
                        void handleIssue(member, event.currentTarget);
                      }}
                    >
                      {t('family.reset.action')}
                    </button>
                    {canDropSelf(member) && (
                      <button
                        type="button"
                        className="button-danger"
                        disabled={actionBusy}
                        aria-describedby={nameId}
                        onClick={() => {
                          focusAfterDialog.current = null;
                          setActionError(null);
                          setRemoving(member);
                        }}
                      >
                        {t('family.actions.remove')}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {resetError && (
        <p role="alert" className="form-error">
          {t(resetError)}
        </p>
      )}
      <FamilyChildren />
      {/* F12 (R-FAM-09). */}
      <p className="form-footer">
        <Link to="/families/new">{t('families.create.link')}</Link>
      </p>
      {removing && (
        <ConfirmDialog
          title={
            removing.profileId === me?.profile.id
              ? t('family.remove.confirmSelfTitle')
              : t('family.remove.confirmTitle', { name: removing.displayName })
          }
          confirmLabel={t('family.remove.confirm')}
          cancelLabel={t('family.remove.cancel')}
          busy={removeMember.isPending}
          restoreFocusTo={focusAfterDialog}
          onConfirm={() => {
            handleRemove(removing);
          }}
          onCancel={() => {
            if (!removeMember.isPending) setRemoving(null);
          }}
        >
          <p>{t('family.remove.confirmText')}</p>
        </ConfirmDialog>
      )}
      {resetLink && (
        <SecretLinkPanel
          key={resetLink.url}
          url={resetLink.url}
          title={t('family.reset.title', { name: resetLink.displayName })}
          labels={{
            link: t('family.reset.linkLabel'),
            hint: t('family.reset.linkHint'),
            copy: t('family.reset.copy'),
            copied: t('family.reset.copied'),
            close: t('family.reset.close'),
          }}
          onClose={() => {
            setResetLink(null);
            if (issuedBy.current?.isConnected) issuedBy.current.focus();
          }}
        >
          <p className="item-line">
            {t('family.reset.expiresAt')} <DateTime value={resetLink.expiresAt} />
          </p>
        </SecretLinkPanel>
      )}
    </main>
  );
}
