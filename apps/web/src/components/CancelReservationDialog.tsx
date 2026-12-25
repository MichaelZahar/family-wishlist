import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from './ConfirmDialog';

interface CancelReservationDialogProps {
  // Название желания.
  title: string;
  // Имя гостя: отменяется чужая гостевая бронь (FR-035).
  guestName?: string | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}

// Подтверждение отмены брони (specs/010-reservations/contracts/api.md, «Страницы web»; FR-007).
// Название и имя — в теле диалога и в `<bdi>`, не в заголовке (S-8).
export function CancelReservationDialog({
  title,
  guestName,
  onConfirm,
  onCancel,
}: CancelReservationDialogProps) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      title={t('reservations.confirm.title')}
      confirmLabel={t('reservations.confirm.submit')}
      cancelLabel={t('reservations.confirm.back')}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p className="reservation-dialog-title">
        <bdi>{title}</bdi>
      </p>
      {guestName !== undefined && (
        <p className="reservation-dialog-guest">
          <bdi>{guestName}</bdi> <span>{t('reservations.guestLabel')}</span>
        </p>
      )}
      <p>
        {t(
          guestName === undefined ? 'reservations.confirm.text' : 'reservations.confirm.guestText',
        )}
      </p>
    </ConfirmDialog>
  );
}
