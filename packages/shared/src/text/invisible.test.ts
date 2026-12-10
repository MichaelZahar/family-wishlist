import { describe, expect, it } from 'vitest';

import { INVISIBLE_CHARS, stripInvisible } from './invisible.js';

// T003: contracts/api.md, «Невидимые символы»; research.md, R-16; FR-043, FR-044; AC-18.
// Символы записаны escape-последовательностями: в исходнике их не видно.

/** Строка из одной кодовой точки. */
function char(codePoint: number): string {
  return String.fromCodePoint(codePoint);
}

/** Запись U+XXXX для названий тестов. */
function hex(codePoint: number): string {
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
}

// FR-043: одиночные символы и границы каждого диапазона.
const REMOVED = [
  0x061c, 0x200b, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2061, 0x2062,
  0x2063, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff, 0xe0000, 0xe0001, 0xe007e, 0xe007f,
];

// Соседи набора FR-043, не входящие в него.
const NEIGHBOURS = [0x200a, 0x2010, 0x2029, 0x202f, 0x205f, 0x206a, 0xfefe, 0xe0080];

// FR-044: соединители и мягкий перенос сохраняются.
const KEPT = [0x200c, 0x200d, 0x00ad];

describe('T003 INVISIBLE_CHARS (R-16)', () => {
  it('T003, R-16: регулярное выражение с флагом u', () => {
    expect(INVISIBLE_CHARS).toBeInstanceOf(RegExp);
    expect(INVISIBLE_CHARS.flags).toContain('u');
  });
});

describe('T003 stripInvisible (FR-043, FR-044, AC-18)', () => {
  it.each(REMOVED.map((cp) => [hex(cp), cp]))('T003, FR-043: %s удаляется', (_name, cp) => {
    expect(stripInvisible(`a${char(cp)}b`)).toBe('ab');
    expect(stripInvisible(char(cp))).toBe('');
  });

  it('T003, FR-043: все символы набора подряд удаляются', () => {
    expect(stripInvisible(REMOVED.map(char).join(''))).toBe('');
  });

  it('T003, AC-18: "А\\u202EБ\\u200BВ" → "АБВ"', () => {
    expect(stripInvisible('А\u202EБ\u200BВ')).toBe('АБВ');
  });

  it.each(KEPT.map((cp) => [hex(cp), cp]))('T003, FR-044: %s сохраняется', (_name, cp) => {
    const value = `a${char(cp)}b`;

    expect(stripInvisible(value)).toBe(value);
  });

  it('T003, FR-044: эмодзи семьи с U+200D сохраняется', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';

    expect(stripInvisible(family)).toBe(family);
  });

  it.each(NEIGHBOURS.map((cp) => [hex(cp), cp]))(
    'T003, FR-043: сосед набора %s сохраняется',
    (_name, cp) => {
      const value = `a${char(cp)}b`;

      expect(stripInvisible(value)).toBe(value);
    },
  );

  it('T003, R-16: управляющие символы ASCII не удаляются', () => {
    const value = 'a\u0000\u0009\u000A\u001F\u007Fb';

    expect(stripInvisible(value)).toBe(value);
  });

  it('T003, R-16: пробелы по краям не обрезаются', () => {
    expect(stripInvisible(' \u200Ba ')).toBe(' a ');
  });

  it('T003, R-16: повторный вызов не меняет результат', () => {
    const value = `\u200B А\u202EБ ${REMOVED.map(char).join('')}\u200D${NEIGHBOURS.map(char).join('')}`;
    const once = stripInvisible(value);

    expect(stripInvisible(once)).toBe(once);
  });

  it('T003, R-16: глобальный поиск не зависит от предыдущего вызова', () => {
    expect(stripInvisible('\u200Ba')).toBe('a');
    expect(stripInvisible('\u200Bb')).toBe('b');
  });
});
