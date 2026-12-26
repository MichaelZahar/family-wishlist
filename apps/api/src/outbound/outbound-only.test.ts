import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// F3 T022: статический тест — исходящий доступ к сети только в `apps/api/src/outbound/`
// (конституция V; specs/004-link-parsing/research.md, R-23; находка L-1). Дублирующий рубеж —
// правила ESLint `no-restricted-imports` и `no-restricted-globals` (T026).
//
// Проверяются исходники `apps/api/src/**/*.ts`, кроме `*.test.ts` и `src/test/**`:
// - модули `http`, `https`, `http2`, `net`, `tls`, `dns`, `dgram`, `child_process` (с префиксом
//   `node:` и без, с подпутями) и `undici` — только в `outbound/`; из `node:net` вне `outbound/` —
//   только `isIP`, `isIPv4`, `isIPv6`, `BlockList`;
// - глобальные `fetch`, `WebSocket`, `EventSource` — только в `outbound/`;
// - загрузка модуля по строке в обход `import`: `process.getBuiltinModule` и `createRequire`
//   (`node:module`) — только в `outbound/` (T028 L-5);
// - рабочий код не импортирует `src/test/**`.
// `apps/api/src/modules/wishes/no-outbound.test.ts` F2 не меняется (I-7).

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));
const OUTBOUND_DIR = join(SRC_DIR, 'outbound');
const TEST_DIR = join(SRC_DIR, 'test');

const NETWORK_MODULES = ['http', 'https', 'http2', 'net', 'tls', 'dns', 'dgram', 'child_process'];
const NET_ALLOWED_NAMES = new Set(['isIP', 'isIPv4', 'isIPv6', 'BlockList']);
const NETWORK_GLOBALS = ['fetch', 'WebSocket', 'EventSource'];
// Обращение к глобалу через глобальный объект: `globalThis.fetch(…)`.
const GLOBAL_OBJECTS = ['globalThis', 'global', 'window', 'self'];

type Source = { file: string; source: string };

// Исходник без комментариев; `blankStrings` — ещё и без содержимого строк и шаблонов.
function stripSource(source: string, blankStrings: boolean): string {
  let out = '';
  let index = 0;
  // Глубина `${…}` внутри шаблонных строк.
  const templateDepth: number[] = [];
  let braces = 0;

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      index = end === -1 ? source.length : end + 2;
      out += ' ';
      continue;
    }
    if (char === "'" || char === '"') {
      let end = index + 1;
      while (end < source.length && source[end] !== char && source[end] !== '\n') {
        end += source[end] === '\\' ? 2 : 1;
      }
      const body = source.slice(index + 1, end);
      out += char + (blankStrings ? ' '.repeat(body.length) : body) + char;
      index = end + 1;
      continue;
    }
    if (char === '`' || (char === '}' && templateDepth.at(-1) === braces)) {
      if (char === '}') templateDepth.pop();
      let end = index + 1;
      while (
        end < source.length &&
        source[end] !== '`' &&
        !(source[end] === '$' && source[end + 1] === '{')
      ) {
        end += source[end] === '\\' ? 2 : 1;
      }
      const body = source.slice(index + 1, end);
      out += char + (blankStrings ? ' '.repeat(body.length) : body);
      if (source[end] === '$') {
        out += '${';
        templateDepth.push(braces);
        index = end + 2;
      } else {
        out += '`';
        index = end + 1;
      }
      continue;
    }
    if (char === '{') braces += 1;
    if (char === '}') braces -= 1;
    out += char;
    index += 1;
  }
  return out;
}

type ImportRecord = { specifier: string; names: string[] | 'all'; typeOnly: boolean };

// Импорты, `export … from`, `import()` и `require()`. `names` — именованные привязки значений;
// `'all'` — модуль целиком (по умолчанию, пространство имён, побочный эффект, динамический).
// `typeOnly` — только типы (`import type`, `{ type X }`): кода в сборке нет, сети нет.
function imports(source: string): ImportRecord[] {
  const code = stripSource(source, false);
  const records: ImportRecord[] = [];

  const staticPattern =
    /\b(?:import|export)\s+(type\s+)?([\w*${}\s,]*?)\s*\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g;
  for (const match of code.matchAll(staticPattern)) {
    const sideEffect = match[4];
    if (sideEffect !== undefined) {
      records.push({ specifier: sideEffect, names: 'all', typeOnly: false });
      continue;
    }
    const clause = (match[2] ?? '').trim();
    const specifier = match[3] ?? '';
    if (match[1] !== undefined) {
      records.push({ specifier, names: [], typeOnly: true });
      continue;
    }
    const named = /^\{([^}]*)\}$/.exec(clause);
    if (named) {
      const parts = (named[1] ?? '')
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '');
      const names = parts
        .filter((part) => !/^type\s/.test(part))
        .map((part) => part.split(/\s+as\s+/)[0]?.trim() ?? '');
      records.push({ specifier, names, typeOnly: parts.length > 0 && names.length === 0 });
    } else {
      records.push({ specifier, names: 'all', typeOnly: false });
    }
  }

  const dynamicPattern = /\b(?:import|require)\s*\(\s*['"`]([^'"`]+)['"`]/g;
  for (const match of code.matchAll(dynamicPattern)) {
    records.push({ specifier: match[1] ?? '', names: 'all', typeOnly: false });
  }

  return records;
}

function networkModule(specifier: string): string | undefined {
  const bare = specifier.startsWith('node:') ? specifier.slice('node:'.length) : specifier;
  const root = bare.split('/')[0] ?? '';
  if (bare === 'undici' || bare.startsWith('undici/')) return 'undici';
  if (bare === '@anthropic-ai/sdk' || bare.startsWith('@anthropic-ai/sdk/')) {
    return '@anthropic-ai/sdk';
  }
  return NETWORK_MODULES.includes(root) ? root : undefined;
}

function globalUses(source: string): string[] {
  const code = stripSource(source, true);
  const found = new Set<string>();

  for (const name of NETWORK_GLOBALS) {
    // Идентификатор не после точки (`auth.fetch` — свойство) и не ключ объекта (`{ fetch: … }`).
    const bare = new RegExp(`(?<![\\w$.])${name}\\b(?!\\s*:(?!:))`, 'g');
    const viaGlobal = new RegExp(
      `\\b(?:${GLOBAL_OBJECTS.join('|')})\\s*(?:\\?\\.|\\.)\\s*${name}\\b`,
      'g',
    );
    const viaIndex = new RegExp(`\\b(?:${GLOBAL_OBJECTS.join('|')})\\s*\\[`, 'g');
    if (bare.test(code) || viaGlobal.test(code)) found.add(name);
    // `globalThis['fetch']` — строка стёрта; доступ по индексу к глобальному объекту запрещён целиком.
    if (viaIndex.test(code)) found.add(`${GLOBAL_OBJECTS.join('|')}[…]`);
  }
  return [...found];
}

// Загрузчики модуля по строке (T028 L-5): имя модуля — значение, которое разбор импортов не видит.
// Обращение к идентификатору целиком, а не только вызов: `const load = process.getBuiltinModule`.
const MODULE_LOADERS: [string, RegExp][] = [
  ['process.getBuiltinModule', /(?<![\w$])getBuiltinModule\b/],
  ['createRequire', /(?<![\w$])createRequire\b/],
];

function loaderUses(source: string): string[] {
  const code = stripSource(source, true);
  return MODULE_LOADERS.filter(([, pattern]) => pattern.test(code)).map(([name]) => name);
}

// Нарушения одного файла `file` (путь относительно `apps/api/src`).
function violations(file: string, source: string): string[] {
  const absolute = join(SRC_DIR, file);
  const inOutbound = absolute.startsWith(OUTBOUND_DIR + sep);
  const result: string[] = [];

  for (const { specifier, names, typeOnly } of imports(source)) {
    if (specifier.startsWith('.')) {
      const target = resolve(dirname(absolute), specifier);
      if (target === TEST_DIR || target.startsWith(TEST_DIR + sep)) {
        result.push(`${file}: импорт src/test (${specifier})`);
      }
      continue;
    }
    if (inOutbound || typeOnly) continue;

    const network = networkModule(specifier);
    if (network === undefined) continue;
    if (network === 'net' && specifier.split('/').length === 1 && names !== 'all') {
      const extra = names.filter((name) => !NET_ALLOWED_NAMES.has(name));
      if (extra.length === 0) continue;
      result.push(`${file}: ${specifier} { ${extra.join(', ')} }`);
      continue;
    }
    result.push(`${file}: импорт ${specifier}`);
  }

  if (!inOutbound) {
    for (const name of globalUses(source)) result.push(`${file}: глобальный ${name}`);
    for (const name of loaderUses(source)) result.push(`${file}: загрузчик ${name}`);
  }
  return result;
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === TEST_DIR ? [] : walk(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

function productionSources(): Source[] {
  return walk(SRC_DIR)
    .sort()
    .map((path) => ({ file: relative(SRC_DIR, path), source: readFileSync(path, 'utf8') }));
}

describe('F3 T022 L-1, R-23: сетевой доступ только в apps/api/src/outbound', () => {
  describe('проверка находит нарушения на образцах (положительные проверки)', () => {
    it.each([
      [`import 'node:http';`, 'импорт node:http'],
      [`import http from 'http';`, 'импорт http'],
      [`import * as https from 'node:https';`, 'импорт node:https'],
      [`import { connect } from 'node:http2';`, 'импорт node:http2'],
      [`import { Resolver } from 'node:dns/promises';`, 'импорт node:dns/promises'],
      [`import dns from 'dns';`, 'импорт dns'],
      [`import { connect } from 'tls';`, 'импорт tls'],
      [`import dgram from 'node:dgram';`, 'импорт node:dgram'],
      [`import { execFile } from 'node:child_process';`, 'импорт node:child_process'],
      [`export { request } from 'undici';`, 'импорт undici'],
      [`const { Agent } = await import('undici/agent');`, 'импорт undici/agent'],
      [`import Anthropic from '@anthropic-ai/sdk';`, 'импорт @anthropic-ai/sdk'],
      [`const net = require('net');`, 'импорт net'],
      [`import net from 'node:net';`, 'импорт node:net'],
      [`import * as net from 'node:net';`, 'импорт node:net'],
      [`import { connect, isIP } from 'node:net';`, 'node:net { connect }'],
      [`import { Socket as S } from 'net';`, 'net { Socket }'],
      [`import { type AddressInfo, connect } from 'node:net';`, 'node:net { connect }'],
      [`const response = await fetch(url);`, 'глобальный fetch'],
      [`await globalThis.fetch(url);`, 'глобальный fetch'],
      [`const socket = new WebSocket(url);`, 'глобальный WebSocket'],
      [`const events = new EventSource(url);`, 'глобальный EventSource'],
      [`const f = fetch;\nawait f(url);`, 'глобальный fetch'],
      [`await globalThis['fet' + 'ch'](url);`, '[…]'],
      // T028 L-5: загрузка встроенного модуля в обход `import` — по строке, которую разбор
      // импортов не видит.
      [`const http = process.getBuiltinModule('node:http');`, 'process.getBuiltinModule'],
      [`const m = process.getBuiltinModule(name);`, 'process.getBuiltinModule'],
      [`const load = process.getBuiltinModule;\nload('http');`, 'process.getBuiltinModule'],
      [`process?.getBuiltinModule('dns');`, 'process.getBuiltinModule'],
      [
        `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);`,
        'createRequire',
      ],
      [`const req = module.createRequire(import.meta.url);`, 'createRequire'],
    ])('T022: %s вне outbound/ → нарушение', (sample, expected) => {
      const found = violations(join('modules', 'sample', 'routes.ts'), sample);

      expect(found.join('\n')).toContain(expected);
    });

    it('T022: рабочий код импортирует src/test → нарушение', () => {
      expect(
        violations(
          join('modules', 'x', 'routes.ts'),
          `import { createWish } from '../../test/factories.js';`,
        ),
      ).toEqual([
        `${join('modules', 'x', 'routes.ts')}: импорт src/test (../../test/factories.js)`,
      ]);
      expect(
        violations('app.ts', `import { startLinkPages } from './test/link-pages.js';`),
      ).toHaveLength(1);
    });

    it.each([
      `import { isIP } from 'node:net';`,
      `import { isIP, isIPv4, isIPv6, BlockList } from 'net';`,
      `import { isIP as isAddress } from 'node:net';`,
      `import type { Socket } from 'node:net';`,
      `import { type IncomingMessage } from 'node:http';`,
      `import { z } from 'zod';`,
      `import { buildApp } from './app.js';`,
      `auth.fetch = handler;`,
      `const options = { fetch: handler };`,
      `const message = 'fetch(url) запрещён';`,
      '// fetch(url) — в комментарии\nconst x = 1;',
      '/* import http from "node:http"; */ const y = 2;',
      'const text = `ссылка: ${url} fetch(url)`;',
      `import { prefetchQuery } from './query.js'; prefetchQuery();`,
      `import { safeFetch } from '../outbound/safe-fetch.js'; await safeFetch(url, options);`,
      `const text = 'process.getBuiltinModule(name) и createRequire(url) — в строке';`,
      "// process.getBuiltinModule('http') — в комментарии\nconst z = 3;",
    ])('T022: %s → нарушений нет', (sample) => {
      expect(violations(join('modules', 'sample', 'routes.ts'), sample)).toEqual([]);
    });

    it('T022: внутри outbound/ сетевые модули и fetch разрешены', () => {
      const sample = `import http from 'node:http';\nimport https from 'node:https';\nimport dns from 'node:dns';\nawait fetch(url);\nprocess.getBuiltinModule('node:tls');`;

      expect(violations(join('outbound', 'safe-fetch.ts'), sample)).toEqual([]);
    });

    it('T022: outbound/ тоже не импортирует src/test', () => {
      expect(
        violations(
          join('outbound', 'safe-fetch.ts'),
          `import { startLinkPages } from '../test/link-pages.js';`,
        ),
      ).toHaveLength(1);
    });
  });

  it('T022 R-8: apps/api/src/outbound/safe-fetch.ts существует и импортирует node:http и node:https', () => {
    const path = join(OUTBOUND_DIR, 'safe-fetch.ts');

    expect(existsSync(path), 'apps/api/src/outbound/safe-fetch.ts').toBe(true);
    const specifiers = imports(readFileSync(path, 'utf8')).map((record) => record.specifier);
    expect(specifiers).toEqual(expect.arrayContaining(['node:http', 'node:https']));
  });

  it('T022 L-1, конституция V: исходники apps/api/src вне outbound/ без сетевых модулей и глобалов; рабочий код не импортирует src/test', () => {
    const sources = productionSources();

    // Проверка не пуста: обход видит рабочий код и сам модуль outbound.
    expect(sources.map(({ file }) => file)).toEqual(
      expect.arrayContaining(['app.ts', 'config.ts', join('outbound', 'safe-fetch.ts')]),
    );
    expect(
      sources.some(({ file }) => file.endsWith('.test.ts') || file.startsWith(`test${sep}`)),
    ).toBe(false);

    expect(sources.flatMap(({ file, source }) => violations(file, source))).toEqual([]);
  });
});
