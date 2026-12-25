import { describe, expect, it } from 'vitest';

import { translation } from '../test/render';

// F6 T020 · тексты бронирования (specs/010-reservations/contracts/api.md, «Ключи i18n»; spec.md
// FR-051, SC-015; N-UX-04; AC-20).

// Таблица контракта дословно.
const KEYS: readonly (readonly [key: string, ru: string, en: string])[] = [
  ['reservations.reserve', 'Забронировать', 'Reserve'],
  ['reservations.reserveLabel', 'Забронировать: {{title}}', 'Reserve: {{title}}'],
  ['reservations.cancel', 'Отменить', 'Cancel'],
  ['reservations.cancelLabel', 'Отменить бронь: {{title}}', 'Cancel reservation: {{title}}'],
  ['reservations.mine', 'Вы забронировали', 'Reserved by you'],
  ['reservations.taken', 'Занято', 'Taken'],
  ['reservations.takenBy', 'Занято:', 'Taken:'],
  ['reservations.guestLabel', 'гость', 'guest'],
  ['reservations.wishUnavailable', 'Желание недоступно.', 'This wish is unavailable.'],
  ['reservations.loadError', 'Не удалось загрузить брони.', 'Could not load reservations.'],
  ['reservations.retry', 'Повторить', 'Retry'],
  ['reservations.confirm.title', 'Отменить бронь?', 'Cancel the reservation?'],
  [
    'reservations.confirm.text',
    'Желание снова станет свободным.',
    'The wish will become available again.',
  ],
  [
    'reservations.confirm.guestText',
    'Бронь гостя будет снята. Гость увидит, что брони больше нет.',
    'The guest’s reservation will be removed. The guest will see it is gone.',
  ],
  ['reservations.confirm.submit', 'Отменить бронь', 'Cancel reservation'],
  ['reservations.confirm.back', 'Не отменять', 'Keep it'],
  ['reservations.my.title', 'Мои брони', 'My reservations'],
  ['reservations.my.empty', 'У вас нет броней.', 'You have no reservations.'],
  ['reservations.my.loadMore', 'Показать ещё', 'Show more'],
  ['reservations.reservedAt', 'Забронировано: {{date}}', 'Reserved: {{date}}'],
  ['reservations.mark.changed', 'изменено', 'changed'],
  ['reservations.mark.unavailable', 'недоступно', 'unavailable'],
  ['reservations.mark.deleted', 'удалено', 'deleted'],
  ['reservations.guest.showTaken', 'Показать занятые', 'Show taken wishes'],
  [
    'reservations.guest.ownerWarning',
    'Если это ваш вишлист, не нажимайте: показ раскроет сюрприз.',
    'If this is your wishlist, do not press: it will spoil the surprise.',
  ],
  ['reservations.guest.takenShown', 'Занятые желания отмечены.', 'Taken wishes are marked.'],
  ['reservations.guest.name', 'Ваше имя', 'Your name'],
  [
    'reservations.guest.nameNotice',
    'Имя увидят администраторы семьи с доступом к вишлисту и управляющий детским профилем.',
    'Your name is visible to family admins with access and to a child profile manager.',
  ],
  ['reservations.guest.close', 'Закрыть', 'Close'],
  ['reservations.guest.linkLabel', 'Личная ссылка брони', 'Your reservation link'],
  [
    'reservations.guest.linkHint',
    'Сохраните ссылку: по ней можно отменить бронь с любого устройства.',
    'Save this link: it lets you cancel from any device.',
  ],
  ['reservations.guest.copyLink', 'Скопировать ссылку', 'Copy link'],
  ['reservations.guest.linkCopied', 'Ссылка скопирована.', 'Link copied.'],
  ['reservations.guest.hideLink', 'Скрыть ссылку', 'Hide link'],
  ['reservations.guest.showLink', 'Показать личную ссылку', 'Show reservation link'],
  [
    'reservations.guest.browserList',
    'Мои брони в этом браузере',
    'My reservations in this browser',
  ],
  [
    'reservations.guest.browserListEmpty',
    'В этом браузере броней нет.',
    'No reservations in this browser.',
  ],
  ['reservations.link.title', 'Ваша бронь', 'Your reservation'],
  [
    'reservations.link.notFound',
    'Брони нет. Она отменена или ссылка неверна.',
    'No reservation. It was cancelled or the link is invalid.',
  ],
  ['reservations.cancelled', 'Бронь отменена.', 'Reservation cancelled.'],
  ['errors.wishAlreadyReserved', 'Желание уже занято.', 'This wish is already taken.'],
];

const NAME_NOTICE = 'reservations.guest.nameNotice';

describe('F6 T020 тексты бронирования', () => {
  it.each(KEYS)('F6 T020 AC-20, FR-051, SC-015: %s — в ru и en по контракту', (key, ru, en) => {
    expect(translation('ru', key)).toBe(ru);
    expect(translation('en', key)).toBe(en);
  });

  // Текст один для всех ссылок: управляющий назван как возможный читатель, о владельце — ничего.
  it.each([
    ['ru', ['администраторы семьи', 'управляющий детским профилем'], /владел|взросл|реб[её]н/i],
    [
      'en',
      ['family admins', 'child profile manager'],
      /owner|adult|\bkid|child(?! profile manager)/i,
    ],
  ] as const)(
    'F6 T020 FR-025, N-PRV-05: nameNotice (%s) называет, кто видит имя, и не называет владельца взрослым или ребёнком',
    (language, readers, ownerWords) => {
      const notice = translation(language, NAME_NOTICE);

      for (const reader of readers) expect(notice).toContain(reader);
      expect(notice).not.toMatch(ownerWords);
    },
  );
});
