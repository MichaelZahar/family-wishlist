import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SecretLinkPanel } from './SecretLinkPanel';

interface PersonalReservationLinkProps {
  // Токен гостевой брони.
  token: string;
  // `id` названия желания.
  titleId: string;
  // Сразу после брони ссылка показана без действия (FR-030).
  defaultOpen?: boolean;
}

// Личная ссылка гостевой брони в строке желания и в блоке броней браузера
// (specs/010-reservations/research.md, R-12; FR-030). Фокус в поле ссылки переводит
// `SecretLinkPanel`, на «Показать личную ссылку» — этот компонент.
export function PersonalReservationLink({
  token,
  titleId,
  defaultOpen = false,
}: PersonalReservationLinkProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const button = useRef<HTMLButtonElement>(null);
  // Панель закрыта кнопкой «Скрыть ссылку».
  const closed = useRef(false);

  useLayoutEffect(() => {
    if (open || !closed.current) return;
    closed.current = false;
    button.current?.focus();
  }, [open]);

  if (!open) {
    return (
      <button
        ref={button}
        type="button"
        aria-describedby={titleId}
        onClick={() => {
          setOpen(true);
        }}
      >
        {t('reservations.guest.showLink')}
      </button>
    );
  }
  return (
    <div className="personal-reservation-link">
      <SecretLinkPanel
        url={`${window.location.origin}/s/reservation#${token}`}
        labels={{
          link: t('reservations.guest.linkLabel'),
          hint: t('reservations.guest.linkHint'),
          copy: t('reservations.guest.copyLink'),
          copied: t('reservations.guest.linkCopied'),
          close: t('reservations.guest.hideLink'),
        }}
        onClose={() => {
          closed.current = true;
          setOpen(false);
        }}
      />
    </div>
  );
}
