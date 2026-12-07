import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useFamilyMembers, useShareWishlist, useWishlistAccess } from '../api/wishlist-access';
import { useMe } from '../auth/use-me';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';

// Блок «Доступ» на странице вишлиста, только владелец: получатели L-11 и открытие участникам E-4
// через L-12 (specs/006-wishlist-access/contracts/api.md, «Страницы web»; research.md, R-8, R-17;
// FR-001, FR-002). Кандидаты — взрослые семьи без владельца и текущих получателей. Имена — в `<bdi>`:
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
    </section>
  );
}
