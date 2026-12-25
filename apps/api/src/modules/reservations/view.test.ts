import { reservationViewSchema } from '@family-wishlist/shared';
import { describe, expect, it } from 'vitest';

import { wishFingerprint } from './fingerprint.js';
import { reservationView } from './view.js';

// F6 T014: specs/010-reservations/research.md, R-11 — одно правило показа для RS-2 и G-4; FR-038,
// FR-040…FR-044, AC-6…AC-8. Чистая функция: видимость желания дарящему вычисляет запрос.

const RESERVED_AT = new Date('2026-01-01T10:00:00.123Z');
const DELETED_AT = new Date('2026-02-01T10:00:00.000Z');

const ORIGINAL = {
  title: 'Настольная игра',
  description: 'Для четверых',
  url: 'https://example.test/game',
  price: '1500.00',
  currency: 'RUB',
};

// Функция отпечатка общая для брони и показа (R-2); её значения проверяет fingerprint.test.ts.
const reservation = {
  wishTitle: ORIGINAL.title,
  wishFingerprint: wishFingerprint(ORIGINAL),
  createdAt: RESERVED_AT,
};

const wish = {
  ...ORIGINAL,
  imageUrl: 'https://cdn.example.test/game.png',
  store: 'Example',
  deletedAt: null,
};
// Правка владельца после брони: новое название и цена.
const edited = { ...wish, title: 'Новое название', price: '2000.00' };

const base = { reservation, wish, ownerDisplayName: 'Анна', visible: true };

const snapshot = {
  title: 'Настольная игра',
  ownerDisplayName: 'Анна',
  reservedAt: '2026-01-01T10:00:00.123Z',
};

describe('F6 T014 reservationView (R-11)', () => {
  it('F6 T014 FR-038 FR-040: живое и видимое — available, текущие поля без картинки и описания', () => {
    const view = reservationView(base);

    expect(view).toEqual({
      status: 'available',
      changed: false,
      title: 'Настольная игра',
      price: '1500.00',
      currency: 'RUB',
      store: 'Example',
      url: 'https://example.test/game',
      ownerDisplayName: 'Анна',
      reservedAt: '2026-01-01T10:00:00.123Z',
    });
    expect(reservationViewSchema.parse(view)).toEqual(view);
  });

  it('F6 T014 FR-044 AC-6: правка видимого желания — текущие данные и changed: true', () => {
    expect(reservationView({ ...base, wish: edited })).toEqual({
      status: 'available',
      changed: true,
      title: 'Новое название',
      price: '2000.00',
      currency: 'RUB',
      store: 'Example',
      url: 'https://example.test/game',
      ownerDisplayName: 'Анна',
      reservedAt: '2026-01-01T10:00:00.123Z',
    });
  });

  it('F6 T014 FR-044 ✅ Q-106: правка описания — changed: true, описания в ответе нет', () => {
    const view = reservationView({ ...base, wish: { ...wish, description: 'Для шестерых' } });

    expect(view).toMatchObject({ status: 'available', changed: true });
    expect(view).not.toHaveProperty('description');
  });

  it('F6 T014 ✅ Q-106: новая картинка и магазин — текущий магазин, changed: false', () => {
    const current = { ...wish, imageUrl: null, store: 'Other' };
    const view = reservationView({ ...base, wish: current });

    expect(view).toMatchObject({ status: 'available', changed: false, store: 'Other' });
  });

  it.each([
    ['без правок', wish],
    ['с правками', edited],
  ])(
    'F6 T014 FR-042 FR-043 AC-7 AC-8: живое невидимое желание %s — unavailable, название на момент брони и ничего больше',
    (_label, current) => {
      const view = reservationView({ ...base, wish: current, visible: false });

      expect(view).toEqual({ status: 'unavailable', ...snapshot });
      expect(Object.keys(view).sort()).toEqual([
        'ownerDisplayName',
        'reservedAt',
        'status',
        'title',
      ]);
    },
  );

  it.each([
    ['невидимое', false],
    ['с признаком видимости', true],
  ])(
    'F6 T014 FR-041 FR-043 AC-6: удалённое желание, %s, с правками — deleted раньше прочих пометок',
    (_label, visible) => {
      const view = reservationView({
        ...base,
        wish: { ...edited, deletedAt: DELETED_AT },
        visible,
      });

      expect(view).toEqual({ status: 'deleted', ...snapshot });
      expect(Object.keys(view).sort()).toEqual([
        'ownerDisplayName',
        'reservedAt',
        'status',
        'title',
      ]);
    },
  );

  it('F6 T014 FR-042 ✅ Q-105: желание снова видно — available', () => {
    expect(reservationView({ ...base, visible: false }).status).toBe('unavailable');
    expect(reservationView({ ...base, visible: true }).status).toBe('available');
  });

  it('F6 T014 FR-038: у желания без необязательных полей — null', () => {
    const bare = {
      title: 'Книга',
      description: null,
      url: null,
      price: null,
      currency: null,
      store: null,
      deletedAt: null,
    };

    expect(reservationView({ ...base, wish: bare })).toMatchObject({
      status: 'available',
      title: 'Книга',
      price: null,
      currency: null,
      store: null,
      url: null,
    });
  });
});
