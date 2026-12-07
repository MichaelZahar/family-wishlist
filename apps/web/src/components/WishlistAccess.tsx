import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  useFamilyMembers,
  useIssueLink,
  useRevokeLink,
  useShareWishlist,
  useWishlistAccess,
} from '../api/wishlist-access';
import { useMe } from '../auth/use-me';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { ConfirmDialog } from './ConfirmDialog';
import { SecretLinkPanel } from './SecretLinkPanel';

type LinkConfirm = 'reissue' | 'revoke';

// Ссылка для гостя: L-14, L-15 (specs/006-wishlist-access/contracts/api.md, «Страницы web»;
// research.md, R-9, R-15, R-17; FR-016…FR-021, ✅ Q-56). Ссылки нет — «Выпустить ссылку» без
// подтверждения; ссылка активна — «Новая ссылка» и «Отозвать ссылку» через `ConfirmDialog`.
// Ссылка из ответа L-14 живёт только в состоянии блока, пока открыта `SecretLinkPanel`: мутация
// сбрасывается сразу после ответа и в кэше не остаётся (S-11). `429` L-14 — `errors.rateLimited`
// (✅ S-8); состояние ссылки не меняется.
function WishlistLinkBlock({ wishlistId, active }: { wishlistId: string; active: boolean }) {
  const { t } = useTranslation();
  const issue = useIssueLink(wishlistId);
  const revoke = useRevokeLink(wishlistId);
  const [url, setUrl] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<LinkConfirm | null>(null);
  const [error, setError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторного запроса до перерисовки кнопки.
  const inFlight = useRef(false);
  const issueButton = useRef<HTMLButtonElement>(null);
  const reissueButton = useRef<HTMLButtonElement>(null);
  const { reset: resetIssue } = issue;
  const busy = issue.isPending || revoke.isPending;

  async function handleIssue() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    try {
      const created = await issue.mutateAsync();
      setUrl(created.url);
    } catch (cause) {
      setError(errorMessageKey(cause));
    } finally {
      // Ответ с токеном уходит из кэша мутаций; ссылка остаётся только в состоянии блока.
      resetIssue();
      inFlight.current = false;
      setConfirm(null);
    }
  }

  async function handleRevoke() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    try {
      await revoke.mutateAsync();
      setUrl(null);
    } catch (cause) {
      setError(errorMessageKey(cause));
    } finally {
      inFlight.current = false;
      setConfirm(null);
    }
  }

  return (
    <>
      <h3>{t('wishlists.access.link.title')}</h3>
      {active ? (
        <>
          <p>{t('wishlists.access.link.active')}</p>
          <p className="button-row">
            <button
              ref={reissueButton}
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null);
                setConfirm('reissue');
              }}
            >
              {t('wishlists.access.link.reissue')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null);
                setConfirm('revoke');
              }}
            >
              {t('wishlists.access.link.revoke')}
            </button>
          </p>
        </>
      ) : (
        <>
          <p>{t('wishlists.access.link.none')}</p>
          <p className="form-footer">
            <button
              ref={issueButton}
              type="button"
              disabled={busy}
              onClick={() => {
                void handleIssue();
              }}
            >
              {t('wishlists.access.link.issue')}
            </button>
          </p>
        </>
      )}
      {url !== null && (
        <SecretLinkPanel
          key={url}
          url={url}
          title={t('wishlists.access.link.panelTitle')}
          labels={{
            link: t('wishlists.access.link.panelLink'),
            hint: t('wishlists.access.link.panelHint'),
            copy: t('wishlists.access.link.copy'),
            copied: t('wishlists.access.link.copied'),
            close: t('wishlists.access.link.close'),
          }}
          onClose={() => {
            setUrl(null);
            (reissueButton.current ?? issueButton.current)?.focus();
          }}
        />
      )}
      {error && (
        <p role="alert" className="form-error">
          {t(error)}
        </p>
      )}
      {confirm === 'reissue' && (
        <ConfirmDialog
          title={t('wishlists.access.link.reissueConfirmTitle')}
          confirmLabel={t('wishlists.access.link.reissueConfirm')}
          cancelLabel={t('wishlists.access.link.reissueCancel')}
          busy={busy}
          onConfirm={() => {
            void handleIssue();
          }}
          onCancel={() => {
            setConfirm(null);
          }}
        >
          <p>{t('wishlists.access.link.reissueConfirmText')}</p>
        </ConfirmDialog>
      )}
      {confirm === 'revoke' && (
        <ConfirmDialog
          title={t('wishlists.access.link.revokeConfirmTitle')}
          confirmLabel={t('wishlists.access.link.revokeConfirm')}
          cancelLabel={t('wishlists.access.link.revokeCancel')}
          busy={busy}
          // После отзыва «Новая ссылка» и «Отозвать ссылку» исчезают: фокус — на «Выпустить ссылку».
          restoreFocusTo={issueButton}
          onConfirm={() => {
            void handleRevoke();
          }}
          onCancel={() => {
            setConfirm(null);
          }}
        >
          <p>{t('wishlists.access.link.revokeConfirmText')}</p>
        </ConfirmDialog>
      )}
    </>
  );
}

// Блок «Доступ» на странице вишлиста, только владелец: получатели L-11, открытие участникам E-4
// через L-12 и ссылка для гостя L-14, L-15 (specs/006-wishlist-access/contracts/api.md, «Страницы
// web»; research.md, R-8, R-9, R-17; FR-001, FR-002, FR-016…FR-021). Кандидаты — взрослые семьи без владельца и текущих получателей. Имена — в `<bdi>`:
// строки до F5 могут содержать U+202E (S-10).
export function WishlistAccess({ wishlistId }: { wishlistId: string }) {
  const { t } = useTranslation();
  const headingId = useId();
  const choiceIdPrefix = useId();
  const me = useMe();
  const access = useWishlistAccess(wishlistId);
  const members = useFamilyMembers();
  const share = useShareWishlist(wishlistId);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторного запроса до перерисовки кнопки.
  const inFlight = useRef(false);

  const recipients = access.data?.recipients ?? [];
  const recipientIds = new Set(recipients.map((recipient) => recipient.profileId));
  const ownerId = me.data?.profile.id;
  const candidates = (members.data?.members ?? []).filter(
    (member) => member.profileId !== ownerId && !recipientIds.has(member.profileId),
  );
  const candidatesReady = access.isSuccess && members.isSuccess && !me.isPending;
  const chosen = candidates
    .map((member) => member.profileId)
    .filter((profileId) => selected.has(profileId));

  function toggle(profileId: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(profileId);
      else next.delete(profileId);
      return next;
    });
  }

  async function handleOpen() {
    if (inFlight.current || chosen.length === 0) return;
    inFlight.current = true;
    setError(null);
    try {
      await share.mutateAsync(chosen);
      setSelected(new Set());
    } catch (cause) {
      setError(errorMessageKey(cause));
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <section className="settings-section access-block" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('wishlists.access.title')}</h2>
      <h3>{t('wishlists.access.recipients')}</h3>
      {access.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {access.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(access.error))}
        </p>
      )}
      {access.status === 'success' && recipients.length === 0 && (
        <p>{t('wishlists.access.noRecipients')}</p>
      )}
      {recipients.length > 0 && (
        <ul className="item-list">
          {recipients.map((recipient) => (
            <li key={recipient.profileId} className="item-row">
              <bdi>{recipient.displayName}</bdi>
            </li>
          ))}
        </ul>
      )}
      <h3>{t('wishlists.access.candidates')}</h3>
      {members.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(members.error))}
        </p>
      )}
      {candidatesReady && candidates.length === 0 && <p>{t('wishlists.access.noCandidates')}</p>}
      {candidatesReady && candidates.length > 0 && (
        <>
          <ul className="item-list">
            {candidates.map((member) => {
              const id = `${choiceIdPrefix}-${member.profileId}`;
              return (
                <li key={member.profileId} className="item-row">
                  <div className="choice">
                    <input
                      id={id}
                      type="checkbox"
                      checked={selected.has(member.profileId)}
                      disabled={share.isPending}
                      onChange={(event) => {
                        toggle(member.profileId, event.target.checked);
                      }}
                    />
                    <label htmlFor={id}>
                      <bdi>{member.displayName}</bdi>
                    </label>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="form-footer">
            <button
              type="button"
              disabled={share.isPending || chosen.length === 0}
              onClick={() => {
                void handleOpen();
              }}
            >
              {t('wishlists.access.open')}
            </button>
          </p>
        </>
      )}
      {error && (
        <p role="alert" className="form-error">
          {t(error)}
        </p>
      )}
      {access.status === 'success' && (
        <WishlistLinkBlock wishlistId={wishlistId} active={access.data.link.active} />
      )}
    </section>
  );
}
