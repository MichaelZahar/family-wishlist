// Тексты снятия брони (specs/011-gift-history/contracts/api.md, «Ключи i18n»): активную отменяют,
// подаренную отмечают «Не подарил(а)». Запрос один — RS-3 или G-5.
const ACTIVE = {
  action: 'reservations.cancel',
  label: 'reservations.cancelLabel',
  done: 'reservations.cancelled',
} as const;

const GIFTED = {
  action: 'history.notGifted.action',
  label: 'history.notGifted.label',
  done: 'history.notGifted.done',
} as const;

export function cancelReservationKeys(gifted: boolean) {
  return gifted ? GIFTED : ACTIVE;
}
