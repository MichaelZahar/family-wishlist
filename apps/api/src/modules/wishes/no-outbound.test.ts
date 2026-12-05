import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// F2 T016. Источник: specs/002-wish-pool/tasks.md T016, «Правила выполнения»; spec.md FR-003,
// SC-004; research.md R-8: в модуле желаний нет HTTP-клиента — система не обращается по `url`
// желания. Статическая проверка исходников `apps/api/src/modules/wishes/*.ts`, кроме тестов.

const MODULE_DIR = fileURLToPath(new URL('.', import.meta.url));

// R-8: модули сетевого доступа. Подпути (`undici/…`) — тоже запрещены.
const FORBIDDEN_MODULES = [
  'node:http',
  'node:https',
  'node:net',
  'node:tls',
  'http',
  'https',
  'undici',
];

// Файлы модуля, без которых проверка пуста: репозиторий (T022) и роуты (T023).
const REQUIRED_FILES = ['repository.ts', 'routes.ts'];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

// Спецификаторы статических и динамических импортов, `export … from` и `require`.
function moduleSpecifiers(source: string): string[] {
  const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;

  return [...stripComments(source).matchAll(pattern)].map((match) => match[1] ?? '');
}

function isForbiddenModule(specifier: string): boolean {
  return FORBIDDEN_MODULES.some((name) => specifier === name || specifier.startsWith(`${name}/`));
}

function usesFetch(source: string): boolean {
  return /\bfetch\b/.test(stripComments(source));
}

function moduleSources(): { file: string; source: string }[] {
  return readdirSync(MODULE_DIR)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .sort()
    .map((file) => ({ file, source: readFileSync(join(MODULE_DIR, file), 'utf8') }));
}

describe('F2 T016 FR-003, SC-004, R-8: модуль желаний без исходящих запросов', () => {
  it('F2 T016 FR-003, R-8: исходники apps/api/src/modules/wishes без node:http, node:https, node:net, node:tls, http, https, undici и fetch', () => {
    // Детектор находит запрещённое: иначе проверка ниже прошла бы впустую.
    expect(moduleSpecifiers(`import http from 'node:http';`).some(isForbiddenModule)).toBe(true);
    expect(moduleSpecifiers(`import { request } from "https";`).some(isForbiddenModule)).toBe(true);
    expect(moduleSpecifiers(`const m = await import('undici');`).some(isForbiddenModule)).toBe(
      true,
    );
    expect(moduleSpecifiers(`export { Agent } from 'undici/agent';`).some(isForbiddenModule)).toBe(
      true,
    );
    expect(moduleSpecifiers(`import 'node:net';`).some(isForbiddenModule)).toBe(true);
    expect(moduleSpecifiers(`import { connect } from 'node:tls';`).some(isForbiddenModule)).toBe(
      true,
    );
    expect(moduleSpecifiers(`import { z } from 'zod';`).some(isForbiddenModule)).toBe(false);
    expect(usesFetch('await fetch(wish.url);')).toBe(true);
    expect(usesFetch('await globalThis.fetch(url);')).toBe(true);
    expect(usesFetch('// fetch не вызывается\nconst x = 1;')).toBe(false);

    const sources = moduleSources();

    // Проверка не пуста: в модуле есть репозиторий и роуты.
    expect(sources.map(({ file }) => file)).toEqual(expect.arrayContaining(REQUIRED_FILES));

    const violations = sources.flatMap(({ file, source }) => [
      ...moduleSpecifiers(source)
        .filter(isForbiddenModule)
        .map((specifier) => `${file}: импорт ${specifier}`),
      ...(usesFetch(source) ? [`${file}: fetch`] : []),
    ]);

    expect(violations).toEqual([]);
  });
});
