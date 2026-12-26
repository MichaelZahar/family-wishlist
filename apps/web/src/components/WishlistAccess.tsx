import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { useFamilyMembers } from '../api/family';
import {
  useIssueLink,
  useRevokeLink,
  useShareWishlist,
  useUnshareWishlist,
  useWishlistAccess,
} from '../api/wishlist-access';
import { useMe } from '../auth/use-me';
import { useSelectedProfile } from '../profiles/selected-profile';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { ConfirmDialog } from './ConfirmDialog';
import { useFocusLossOnRemoval } from './focus-loss';
import { SecretLinkPanel } from './SecretLinkPanel';

type LinkConfirm = 'reissue' | 'revoke';

// Ссылка для гостя: L-14, L-15 (specs/006-wishlist-access/contracts/api.md, «Страницы web»;
// research.md, R-9, R-15, R-17; FR-016…FR-021, ✅ Q-56). Ссылки нет — «Выпустить ссылку» без
// подтверждения; ссылка активна — «Новая ссылка» и «Отозвать ссылку» через `ConfirmDialog`.
// Ссылка из ответа L-14 живёт только в состоянии блока, пока открыта `SecretLinkPanel`: мутация
// сбрасывается сразу после ответа и в кэше не остаётся (S-11). `429` L-14 — `errors.rateLimited`
// (✅ S-8); состояние ссылки не меняется. F8 FR-043, RK-4: на вишлисте выбранного ребёнка с активной
// ссылкой — подсказка `childKeptHint` сразу после статуса: ссылка переживает смену управляющего.
// Ошибку L-14, L-15 хранит и показывает `WishlistAccess`: после `WISHLIST_ARCHIVED` блок ссылки
// исчезает, сообщение остаётся (F9, R-14).
interface WishlistLinkBlockProps {
  wishlistId: string;
  active: boolean;
  onError: (error: ErrorMessageKey | null) => void;
}

function WishlistLinkBlock({ wishlistId, active, onError }: WishlistLinkBlockProps) {
  const { t } = useTranslation();
  const { profileId: selectedProfileId } = useSelectedProfile();
  const childSelected = selectedProfileId !== undefined;
  const issue = useIssueLink(wishlistId);
  const revoke = useRevokeLink(wishlistId);
  const [url, setUrl] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<LinkConfirm | null>(null);
  // Защита от повторного запроса до перерисовки кнопки.
  const inFlight = useRef(false);
  const issueButton = useRef<HTMLButtonElement>(null);
  const reissueButton = useRef<HTMLButtonElement>(null);
  const revoked = useRef(false);
  const { reset: resetIssue } = issue;
  const busy = issue.isPending || revoke.isPending;

  async function handleIssue() {
    if (inFlight.current) return;
    inFlight.current = true;
    onError(null);
    try {
      const created = await issue.mutateAsync();
      setUrl(created.url);
    } catch (cause) {
      onError(errorMessageKey(cause));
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
    onError(null);
    try {
      await revoke.mutateAsync();
      revoked.current = true;
      setUrl(null);
    } catch (cause) {
      onError(errorMessageKey(cause));
    } finally {
      inFlight.current = false;
      setConfirm(null);
    }
  }

  // «Новая ссылка» и «Отозвать ссылку» исчезают после перечитывания L-11, «Выпустить ссылку»
  // доступна после завершения мутации — порядок не определён. Фокус переводится, когда диалог закрыт
  // и кнопка доступна, если пользователь не увёл его сам. Без зависимостей: `revoked` — не состояние.
  useLayoutEffect(() => {
    const button = issueButton.current;
    if (!revoked.current || confirm !== null || busy || !button) return;
    revoked.current = false;
    if (document.activeElement === null || document.activeElement === document.body) button.focus();
  });

  return (
    <>
      <h3>{t('wishlists.access.link.title')}</h3>
      {active ? (
        <>
          <p>{t('wishlists.access.link.active')}</p>
          {childSelected && <p>{t('wishlists.access.link.childKeptHint')}</p>}
          <p className="button-row">
            <button
              ref={reissueButton}
              type="button"
              disabled={busy}
              onClick={() => {
                onError(null);
                setConfirm('reissue');
              }}
            >
              {t('wishlists.access.link.reissue')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                onError(null);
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
// web»; research.md, R-8, R-9, R-17; FR-001, FR-002, FR-006, FR-016…FR-021). «Отозвать доступ»
// (L-13) — без подтверждения (FR-006, Clarifications). Кандидаты — взрослые семьи без владельца и текущих получателей. Имена — в `<bdi>`:
// строки до F5 могут содержать U+202E (S-10).
// F9 (specs/011-gift-history/contracts/api.md, «Страницы web»; FR-028, FR-029): `archived` — только
// получатели и отзыв доступа; открытия участникам и ссылки нет.
interface WishlistAccessProps {
  wishlistId: string;
  archived?: boolean | undefined;
}

export function WishlistAccess({ wishlistId, archived = false }: WishlistAccessProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const choiceIdPrefix = useId();
  const me = useMe();
  const access = useWishlistAccess(wishlistId);
  const members = useFamilyMembers();
  const share = useShareWishlist(wishlistId);
  const unshare = useUnshareWishlist(wishlistId);
  const recipientsHeading = useRef<HTMLHeadingElement>(null);
  const focusLost = useRef(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<ErrorMessageKey | null>(null);
  const [linkError, setLinkError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторного запроса до перерисовки кнопки.
  const inFlight = useRef(false);

  const recipients = access.data?.recipients ?? [];
  const recipientIds = new Set(recipients.map((recipient) => recipient.profileId));
  // Исключается вошедший (`Me.profile.id`): на своём вишлисте — владелец (F5 FR-002), на вишлисте
  // выбранного ребёнка — управляющий (F8 R-11, FR-020). Детей E-4 не отдаёт.
  const ownerId = me.data?.profile.id;
  const candidates = (members.data?.members ?? []).filter(
    (member) => member.profileId !== ownerId && !recipientIds.has(member.profileId),
  );
  // Владелец известен только после успешного E-2: иначе он попал бы в кандидаты (FR-002).
  const candidatesReady = access.isSuccess && members.isSuccess && me.isSuccess;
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

  // Фокус исчез вместе со строкой получателя — на заголовок «Кому открыт», начало списка.
  // Без зависимостей: строки исчезают только при рендере этого компонента, позже ответа L-13.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    recipientsHeading.current?.focus();
  });

  async function handleRevoke(profileId: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    try {
      await unshare.mutateAsync(profileId);
    } catch (cause) {
      setError(errorMessageKey(cause));
    } finally {
      inFlight.current = false;
    }
  }

  const busy = share.isPending || unshare.isPending;

  return (
    <section className="settings-section access-block" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('wishlists.access.title')}</h2>
      <h3 ref={recipientsHeading} tabIndex={-1}>
        {t('wishlists.access.recipients')}
      </h3>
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
            <RecipientRow
              key={recipient.profileId}
              displayName={recipient.displayName}
              busy={busy}
              focusLost={focusLost}
              onRevoke={() => {
                void handleRevoke(recipient.profileId);
              }}
            />
          ))}
        </ul>
      )}
      {!archived && (
        <>
          <h3>{t('wishlists.access.candidates')}</h3>
          {members.status === 'error' && (
            <p role="alert" className="form-error">
              {t(errorMessageKey(members.error))}
            </p>
          )}
          {me.status === 'error' && members.status !== 'error' && (
            <p role="alert" className="form-error">
              {t(errorMessageKey(me.error))}
            </p>
          )}
          {candidatesReady && candidates.length === 0 && (
            <p>{t('wishlists.access.noCandidates')}</p>
          )}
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
                          disabled={busy}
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
                  className="button-primary"
                  disabled={busy || chosen.length === 0}
                  onClick={() => {
                    void handleOpen();
                  }}
                >
                  {t('wishlists.access.open')}
                </button>
              </p>
            </>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="form-error">
          {t(error)}
        </p>
      )}
      {!archived && access.status === 'success' && (
        <WishlistLinkBlock
          wishlistId={wishlistId}
          active={access.data.link.active}
          onError={setLinkError}
        />
      )}
      {linkError && (
        <p role="alert" className="form-error">
          {t(linkError)}
        </p>
      )}
    </section>
  );
}

interface RecipientRowProps {
  displayName: string;
  busy: boolean;
  focusLost: RefObject<boolean>;
  onRevoke: () => void;
}

function RecipientRow({ displayName, busy, focusLost, onRevoke }: RecipientRowProps) {
  const { t } = useTranslation();
  const nameId = useId();
  const rowRef = useRef<HTMLLIElement>(null);
  useFocusLossOnRemoval(rowRef, focusLost);

  return (
    <li ref={rowRef} className="item-row">
      <bdi id={nameId}>{displayName}</bdi>
      {/* `aria-disabled`, не `disabled`: отключённая кнопка теряет фокус. Safari не переводит
          фокус на кнопку при нажатии мышью. */}
      <button
        type="button"
        aria-disabled={busy}
        aria-describedby={nameId}
        onClick={(event) => {
          event.currentTarget.focus();
          onRevoke();
        }}
      >
        {t('wishlists.access.revoke')}
      </button>
    </li>
  );
}
