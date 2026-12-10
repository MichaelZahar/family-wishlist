// Значения для тестов FR-043…FR-046 (specs/006-wishlist-access/spec.md; contracts/api.md,
// «Невидимые символы»; research.md R-16). Символы задаются кодами: в исходнике их не видно.
// Набор выписан из спеки, а не из `stripInvisible`: тест сверяет реализацию со спекой.

const ch = (code: number): string => String.fromCodePoint(code);

// FR-043: каждый одиночный символ и границы каждого диапазона.
export const FR043_CODE_POINTS: readonly number[] = [
  0x061c, 0x200b, 0x200e, 0x200f, 0x202a, 0x202e, 0x2060, 0x2064, 0x2066, 0x2069, 0xfeff, 0xe0000,
  0xe007f,
];

export const RLO = ch(0x202e);
export const ZWSP = ch(0x200b);
export const BOM = ch(0xfeff);

// FR-044: не входят в набор FR-043.
export const ZWNJ = ch(0x200c);
export const ZWJ = ch(0x200d);
export const SHY = ch(0x00ad);
// Эмодзи «семья»: три эмодзи, связанные U+200D.
export const FAMILY_EMOJI = `${ch(0x1f468)}${ZWJ}${ch(0x1f469)}${ZWJ}${ch(0x1f467)}`;

// Все символы FR-043 подряд.
export const ALL_INVISIBLE = FR043_CODE_POINTS.map(ch).join('');

// AC-18, US6 сценарий 1: "А U+202E Б U+200B В" → "АБВ".
export const MIXED_TITLE = `А${RLO}Б${ZWSP}В`;
export const MIXED_TITLE_CLEAN = 'АБВ';

// AC-18, US6 сценарий 2: сохраняется без изменений.
export const KEPT_TITLE = `Мама${ZWNJ}папа${SHY} ${FAMILY_EMOJI}`;

// FR-045: значение из одних символов FR-043 (и пробелов) пусто после удаления и обрезки.
export const ONLY_INVISIBLE: readonly (readonly [string, string])[] = [
  ['U+200B U+202E (пример контракта W-2)', `${ZWSP}${RLO}`],
  ['U+FEFF и пробел (пример контракта E-3)', `${BOM} `],
  ['все символы FR-043', ALL_INVISIBLE],
  ['U+E0001 U+E007F и пробелы', ` ${ch(0xe0001)} ${ch(0xe007f)} `],
];

// ✅ Q-63, US6 сценарий 6: описание правило не меняет. Символы — внутри строки: обрезка края не
// задевает их.
export const DESCRIPTION_WITH_INVISIBLE = `Опи${RLO}са${BOM}ние${ZWSP}.`;
