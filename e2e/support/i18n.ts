import { readFileSync } from 'node:fs';

// Тексты интерфейса берутся из локалей web, а не литералами: тест проверяет
// поведение, а не формулировку (C15).
export type Language = 'ru' | 'en';

const cache = new Map<Language, unknown>();

function loadLocale(language: Language): unknown {
  let locale = cache.get(language);
  if (locale === undefined) {
    const url = new URL(`../../apps/web/src/i18n/locales/${language}.json`, import.meta.url);
    locale = JSON.parse(readFileSync(url, 'utf8')) as unknown;
    cache.set(language, locale);
  }
  return locale;
}

// Строка локали по ключу вида `register.title`. Отсутствующий ключ — ошибка теста.
export function translate(language: Language, key: string): string {
  let node = loadLocale(language);
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null || !(part in node)) {
      throw new Error(`В локали ${language} нет ключа ${key}`);
    }
    node = (node as Record<string, unknown>)[part];
  }
  if (typeof node !== 'string') {
    throw new Error(`Ключ ${key} локали ${language} — не строка`);
  }
  return node;
}
