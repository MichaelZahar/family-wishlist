import {
  membersResponseSchema,
  passwordResetLinkSchema,
  type Member,
  type MembersResponse,
  type PasswordResetLink,
} from '@family-wishlist/shared';
import { useQuery } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiFetch } from '../api/client';
import { familyMembersQueryKey } from '../api/query-keys';
import { useMe } from '../auth/use-me';
import { DateTime } from '../components/DateTime';
import { SecretLinkPanel } from '../components/SecretLinkPanel';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';

// FR-030, E-4 `GET /api/family/members`; User Story 4, E-5
// `POST /api/family/members/:profileId/password-reset` (contracts/api.md).

async function fetchMembers(): Promise<MembersResponse> {
  return membersResponseSchema.parse(await apiFetch<unknown>('/api/family/members'));
}

interface IssuedLink extends PasswordResetLink {
  displayName: string;
}

export function FamilyPage() {
  const { t } = useTranslation();
  const { data: me } = useMe();
  const members = useQuery({ queryKey: familyMembersQueryKey, queryFn: fetchMembers });
  const nameIdPrefix = useId();

  // Ссылка с токеном — только в состоянии страницы, не в кэше запросов.
  const [resetLink, setResetLink] = useState<IssuedLink | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [resetError, setResetError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторного запроса до перерисовки кнопки: повторный выпуск гасит прежнюю ссылку (FR-024).
  const inFlight = useRef(false);
  // Кнопка, выпустившая ссылку: на неё возвращается фокус после закрытия панели.
  const issuedBy = useRef<HTMLButtonElement | null>(null);

  const isAdmin = me?.role === 'admin';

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
      <h2>{t('family.membersTitle')}</h2>
      {members.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {members.status === 'error' && (
        <p role="alert" className="form-error">
          {t('errors.generic')}
        </p>
      )}
      {members.status === 'success' && (
        <ul className="item-list">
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
