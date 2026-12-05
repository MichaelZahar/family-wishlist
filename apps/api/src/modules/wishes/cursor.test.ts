import { describe, expect, it } from 'vitest';

import { decodeCursor, encodeCursor } from './cursor.js';

// F2 T012: курсор пула (research.md, R-3, R-4). Курсор — base64url строки
// `<created_at, ISO 8601 с миллисекундами и Z>|<id>`. Невалидный курсор — результат null, не исключение.

const ID = '0f8e2c4a-6b1d-4e3f-9a7c-5d2b1e0f3a49';
const CREATED_AT = new Date('2026-12-05T10:20:30.123Z');

function base64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

describe('F2 T012 encodeCursor', () => {
  it('F2 T012 R-3: курсор — base64url строки «ISO с миллисекундами и Z|uuid»', () => {
    const cursor = encodeCursor({ createdAt: CREATED_AT, id: ID });

    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(cursor, 'base64url').toString('utf8')).toBe(
      `2026-12-05T10:20:30.123Z|${ID}`,
    );
  });

  it('F2 T012 R-4: время с нулевыми миллисекундами записывается с «.000Z»', () => {
    const cursor = encodeCursor({ createdAt: new Date('2026-01-01T00:00:00Z'), id: ID });

    expect(Buffer.from(cursor, 'base64url').toString('utf8')).toBe(
      `2026-01-01T00:00:00.000Z|${ID}`,
    );
  });

  it('F2 T012 R-3: длина курсора не больше 128 (wishPoolQuerySchema)', () => {
    const cursor = encodeCursor({ createdAt: new Date('+275760-09-13T00:00:00.000Z'), id: ID });

    expect(cursor.length).toBeLessThanOrEqual(128);
    expect(encodeCursor({ createdAt: CREATED_AT, id: ID }).length).toBeLessThanOrEqual(128);
  });
});

describe('F2 T012 decodeCursor', () => {
  it('F2 T012 R-3 R-4: decodeCursor(encodeCursor(x)) равен x с точностью до миллисекунды', () => {
    const decoded = decodeCursor(encodeCursor({ createdAt: CREATED_AT, id: ID }));

    expect(decoded).not.toBeNull();
    expect(decoded!.id).toBe(ID);
    expect(decoded!.createdAt).toBeInstanceOf(Date);
    expect(decoded!.createdAt.getTime()).toBe(CREATED_AT.getTime());
  });

  it.each([
    { label: 'пустая строка', cursor: '' },
    { label: 'не base64url', cursor: '!!!не-base64url!!!' },
    { label: 'base64 со знаками + и /', cursor: 'ab+/cd==' },
    { label: 'без разделителя |', cursor: base64url(`2026-12-05T10:20:30.123Z${ID}`) },
    { label: 'невалидная дата', cursor: base64url(`not-a-date|${ID}`) },
    { label: 'дата вне календаря', cursor: base64url(`2026-13-45T10:20:30.123Z|${ID}`) },
    { label: 'пустая дата', cursor: base64url(`|${ID}`) },
    { label: 'невалидный UUID', cursor: base64url('2026-12-05T10:20:30.123Z|not-a-uuid') },
    { label: 'пустой UUID', cursor: base64url('2026-12-05T10:20:30.123Z|') },
    { label: 'лишний разделитель', cursor: base64url(`2026-12-05T10:20:30.123Z|${ID}|x`) },
  ])('F2 T012 R-3: $label → null, без исключения', ({ cursor }) => {
    let result: unknown;

    expect(() => {
      result = decodeCursor(cursor);
    }).not.toThrow();
    expect(result).toBeNull();
  });
});
