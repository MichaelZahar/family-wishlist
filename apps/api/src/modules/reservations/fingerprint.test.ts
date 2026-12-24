import { describe, expect, it } from 'vitest';

import { wishFingerprint } from './fingerprint.js';

// F6 T014: specs/010-reservations/research.md, R-2; FR-044, AC-6. Отпечаток — SHA-256 hex от
// JSON.stringify([title, description, url, price, currency]); price — строка numeric(11,2) из БД.

const WISH = {
  title: 'Настольная игра',
  description: 'Для четверых',
  url: 'https://example.test/game',
  price: '1500.00',
  currency: 'RUB',
};

// Посчитаны вне продукта: printf '%s' '[…]' | sha256sum. Менять значения НЕЛЬЗЯ: все сохранённые
// брони получили бы пометку «изменено» (R-2, «Ограничение»).
const WISH_FINGERPRINT = '5edd59e81d8a4d13ba408bbcff27cb12c17d1e04e924daa70dfdc990b677c283';
const EMPTY_FIELDS_FINGERPRINT = 'c9e868c8371b41c9cfc4a57a18db522740027e9132ce598053d2dc9a12dc4981';

describe('F6 T014 wishFingerprint (R-2, FR-044)', () => {
  it('F6 T014 R-2: отпечаток известного набора зафиксирован', () => {
    expect(wishFingerprint(WISH)).toBe(WISH_FINGERPRINT);
  });

  it('F6 T014 R-2: отпечаток желания без необязательных полей зафиксирован', () => {
    expect(
      wishFingerprint({
        title: 'Книга',
        description: null,
        url: null,
        price: null,
        currency: null,
      }),
    ).toBe(EMPTY_FIELDS_FINGERPRINT);
  });

  it.each([
    ['title', 'Настольная игра 2'],
    ['description', 'Для шестерых'],
    ['url', 'https://example.test/game-2'],
    ['price', '1500.01'],
    ['currency', 'USD'],
  ] as const)('F6 T014 FR-044: %s меняет отпечаток, возврат значения — прежний', (field, value) => {
    const changed = { ...WISH, [field]: value };

    expect(wishFingerprint(changed)).not.toBe(WISH_FINGERPRINT);
    expect(wishFingerprint({ ...changed, [field]: WISH[field] })).toBe(WISH_FINGERPRINT);
  });

  it.each(['description', 'url', 'price', 'currency'] as const)(
    'F6 T014 R-2: %s — null отличается от пустой строки',
    (field) => {
      expect(wishFingerprint({ ...WISH, [field]: null })).not.toBe(
        wishFingerprint({ ...WISH, [field]: '' }),
      );
    },
  );

  it('F6 T014 R-2: значение в другом поле — другой отпечаток', () => {
    const base = { ...WISH, description: 'https://example.test/a', url: null };
    const moved = { ...WISH, description: null, url: 'https://example.test/a' };

    expect(wishFingerprint(base)).not.toBe(wishFingerprint(moved));
  });

  it('F6 T014 ✅ Q-106: картинка и магазин отпечаток не меняют', () => {
    // Строка желания целиком, а не пять полей: так функцию вызывают бронь, RS-2 и G-4.
    const row = { ...WISH, imageUrl: 'https://cdn.example.test/a.png', store: 'Example' };
    const other = { ...WISH, imageUrl: null, store: 'Other' };

    expect(wishFingerprint(row)).toBe(WISH_FINGERPRINT);
    expect(wishFingerprint(other)).toBe(WISH_FINGERPRINT);
  });
});
