// Контракт F5: specs/006-wishlist-access/contracts/api.md, «Невидимые символы»; research.md, R-16.

// FR-043: невидимые символы и символы управления направлением текста.
// U+200C, U+200D, U+00AD в набор не входят (FR-044): ZWNJ, ZWJ эмодзи, мягкий перенос.
// Без флага `g`: `INVISIBLE_CHARS.test()` не хранит состояние между вызовами.
export const INVISIBLE_CHARS =
  /[\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/u;

const INVISIBLE_CHARS_GLOBAL = new RegExp(INVISIBLE_CHARS.source, 'gu');

/** Удаление символов FR-043. Пробелы не обрезаются, прочие символы не меняются (R-16). */
export function stripInvisible(value: string): string {
  return value.replace(INVISIBLE_CHARS_GLOBAL, '');
}
