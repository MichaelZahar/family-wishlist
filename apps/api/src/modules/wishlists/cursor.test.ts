import { describe, expect, it } from 'vitest';

import { decodePositionCursor, encodePositionCursor } from './cursor.js';

// F4 T017: курсор страниц желаний вишлиста (specs/003-wishlists/research.md, R-5). Курсор —
// base64url десятичной строки position последнего элемента страницы. position — integer > 0
// (data-model.md, «wishlist_item»). Невалидный курсор — результат null, не исключение (как F2).

const INT_MAX = 2147483647;

function base64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

describe('F4 T017 encodePositionCursor', () => {
  it.each([1, 50, 12345, INT_MAX])(
    'F4 T017 R-5: курсор position %i — base64url десятичной строки',
    (position) => {
      const cursor = encodePositionCursor(position);

      expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(cursor).toBe(base64url(String(position)));
      expect(Buffer.from(cursor, 'base64url').toString('utf8')).toBe(String(position));
    },
  );

  it('F4 T017 R-5: длина курсора не больше 32 (wishlistWishesQuerySchema)', () => {
    expect(encodePositionCursor(INT_MAX).length).toBeLessThanOrEqual(32);
    expect(encodePositionCursor(1).length).toBeLessThanOrEqual(32);
  });
});

describe('F4 T017 decodePositionCursor', () => {
  it.each([1, 2, 50, 51, 999, INT_MAX])(
    'F4 T017 R-5: decodePositionCursor(encodePositionCursor(%i)) — то же число',
    (position) => {
      expect(decodePositionCursor(encodePositionCursor(position))).toBe(position);
    },
  );

  it.each([
    { label: 'пустая строка', cursor: '' },
    { label: 'не base64url', cursor: '!!!не-base64url!!!' },
    { label: 'base64 со знаками + и /', cursor: 'ab+/cd==' },
    { label: '"0"', cursor: base64url('0') },
    { label: '"-1"', cursor: base64url('-1') },
    { label: '"1.5"', cursor: base64url('1.5') },
    { label: '"01" — ведущий ноль', cursor: base64url('01') },
    { label: '"abc"', cursor: base64url('abc') },
    { label: '"+1"', cursor: base64url('+1') },
    { label: '" 1" — пробел', cursor: base64url(' 1') },
    { label: '"1e3"', cursor: base64url('1e3') },
    { label: 'больше 2147483647', cursor: base64url('2147483648') },
    { label: 'больше Number.MAX_SAFE_INTEGER', cursor: base64url('99999999999999999999') },
  ])('F4 T017 R-5: $label → null, а не исключение', ({ cursor }) => {
    let result: unknown;

    expect(() => {
      result = decodePositionCursor(cursor);
    }).not.toThrow();
    expect(result).toBeNull();
  });
});
