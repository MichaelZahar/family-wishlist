import { describe, expect, it } from 'vitest';

import i18n, { detectLanguage, resources } from './index';

function keysOf(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, nested]) =>
    keysOf(nested, prefix ? `${prefix}.${key}` : key),
  );
}

// Все листья локали: путь ключа и значение как есть.
function leavesOf(value: unknown, prefix = ''): [string, unknown][] {
  if (typeof value !== 'object' || value === null) return [[prefix, value]];
  return Object.entries(value).flatMap(([key, nested]) =>
    leavesOf(nested, prefix ? `${prefix}.${key}` : key),
  );
}

const LANGUAGES = ['ru', 'en'] as const;
const CYRILLIC = /[\u0400-\u04FF]/;
// Самоназвания языков: намеренно одинаковы в обеих локалях.
const LANGUAGE_NAME_KEYS = ['settings.languages.en', 'settings.languages.ru'];

// Исходник без комментариев `//`, `/* */` и `{/* */}`; длина строк и номера сохраняются.
// Строки и шаблоны пропускаются целиком: `//` внутри них комментарий не начинает.
function stripComments(source: string): string {
  let out = '';
  let index = 0;

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(index, stop).replace(/[^\n]/g, ' ');
      index = stop;
    } else if (char === "'" || char === '"' || char === '`') {
      let stop = index + 1;
      while (stop < source.length && source[stop] !== char) {
        if (char !== '`' && source[stop] === '\n') break;
        stop += source[stop] === '\\' ? 2 : 1;
      }
      // Кавычка без пары до конца строки — апостроф в тексте JSX, не начало строки.
      const closed = source[stop] === char;
      out += closed ? source.slice(index, stop + 1) : char;
      index = closed ? stop + 1 : index + 1;
    } else {
      out += char;
      index += 1;
    }
  }

  return out;
}

// Строки исходника с кириллицей вне комментариев: строковые литералы, шаблоны и текст JSX.
function cyrillicLines(source: string): string[] {
  return stripComments(source)
    .split('\n')
    .flatMap((line, index) => (CYRILLIC.test(line) ? [`${index + 1}: ${line.trim()}`] : []));
}

function violations(sources: Record<string, string>): string[] {
  return Object.entries(sources).flatMap(([path, source]) =>
    cyrillicLines(source).map((line) => `${path}:${line}`),
  );
}

// Исходники без тестов. Пути — относительно этого файла.
const pageSources = import.meta.glob<string>(['../pages/**/*.{ts,tsx}', '!**/*.test.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
});
const componentSources = import.meta.glob<string>(
  ['../components/**/*.{ts,tsx}', '../auth/**/*.{ts,tsx}', '../App.tsx', '!**/*.test.{ts,tsx}'],
  { query: '?raw', import: 'default', eager: true },
);

describe('i18n', () => {
  it('локали ru и en содержат одинаковые ключи', () => {
    expect(keysOf(resources.ru.translation).sort()).toEqual(
      keysOf(resources.en.translation).sort(),
    );
  });

  it('выбирает первый поддерживаемый язык браузера', () => {
    expect(detectLanguage(['ru-RU', 'en-US'])).toBe('ru');
    expect(detectLanguage(['de-DE', 'en-GB'])).toBe('en');
  });

  it('использует en, если язык браузера не поддерживается', () => {
    expect(detectLanguage(['de', 'fr'])).toBe('en');
    expect(detectLanguage([])).toBe('en');
  });

  it('обновляет lang документа при смене языка', async () => {
    await i18n.changeLanguage('ru');
    expect(document.documentElement.lang).toBe('ru');
    await i18n.changeLanguage('en');
    expect(document.documentElement.lang).toBe('en');
  });

  describe('T075 N-UX-04, FR-034: локали и строки UI', () => {
    it.each(LANGUAGES)('T075 N-UX-04: в %s.json каждое значение — непустая строка', (language) => {
      const bad = leavesOf(resources[language].translation)
        .filter(([, value]) => typeof value !== 'string' || value.trim() === '')
        .map(([key]) => key);

      expect(bad).toEqual([]);
    });

    it('T075 N-UX-04: в en.json нет кириллицы, кроме самоназвания языка settings.languages.ru', () => {
      const bad = leavesOf(resources.en.translation)
        .filter(([, value]) => typeof value === 'string' && CYRILLIC.test(value))
        .map(([key]) => key);

      expect(bad).toEqual(['settings.languages.ru']);
    });

    it('T075 N-UX-04: значения ru.json и en.json различаются; одинаковы только самоназвания языков', () => {
      const en = new Map(leavesOf(resources.en.translation));
      const same = leavesOf(resources.ru.translation)
        .filter(([key, value]) => en.get(key) === value)
        .map(([key]) => key);

      expect(same.sort()).toEqual(LANGUAGE_NAME_KEYS);
    });

    it('T075 N-UX-04: поиск кириллицы видит строки, шаблоны и текст JSX и не видит комментарии', () => {
      const sample = [
        '// комментарий',
        "const a = 'Строка'; // хвост",
        'const b = `Шаблон ${a}`;',
        '/* блок',
        '   комментария */',
        'const c = <p>{/* пояснение */}Текст</p>;',
        "const d = 'http://example.test/путь';",
        "const e = <p>Don't</p>; // апостроф",
        "const f = t('settings.save');",
      ].join('\n');

      expect(cyrillicLines(sample).map((line) => line.split(':')[0])).toEqual(['2', '3', '6', '7']);
      expect(cyrillicLines(sample)[0]).toBe("2: const a = 'Строка';");
      // Комментарий внутри JSX вырезан, текст рядом с ним остался.
      expect(cyrillicLines(sample)[2]).toMatch(/^6: .*Текст/);
      expect(cyrillicLines(sample)[2]).not.toContain('пояснение');
    });

    it('T075 N-UX-04, FR-034: в apps/web/src/pages нет строк с кириллицей вне тестов и комментариев', () => {
      // Проверка не пустая: страницы найдены.
      expect(Object.keys(pageSources).length).toBeGreaterThanOrEqual(8);
      expect(Object.keys(pageSources).filter((path) => path.includes('.test.'))).toEqual([]);

      expect(violations(pageSources)).toEqual([]);
    });

    it('T075 N-UX-04: в компонентах, auth и App.tsx нет строк с кириллицей вне тестов и комментариев', () => {
      expect(Object.keys(componentSources).length).toBeGreaterThanOrEqual(8);
      expect(Object.keys(componentSources).filter((path) => path.includes('.test.'))).toEqual([]);

      expect(violations(componentSources)).toEqual([]);
    });
  });
});
