import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from './ConfirmDialog';

interface CancelReservationDialogProps {
  // Название желания.
  title: string;
  onConfirm: () => void;
  onCancel: () => void;
}

// Подтверждение отмены брони (specs/010-reservations/contracts/api.md, «Страницы web»; FR-007).
// Название — в теле диалога и в `<bdi>`, не в заголовке (S-8).
export function CancelReservationDialog({
  title,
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
      <p>{t('reservations.confirm.text')}</p>
    </ConfirmDialog>
  );
}
