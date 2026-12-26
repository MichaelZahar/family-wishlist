import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  AgeWishlistError,
  assertAllowedEnvironment,
  parseArguments,
  shiftDate,
  shiftTimestamp,
} from './age-wishlist.js';

// F9 T033 (specs/011-gift-history/research.md, R-15, S-9): скрипт сдвигает данные вишлиста в прошлое
// и раскрывает брони раньше срока, поэтому работает только с локальной БД.

const PASSWORD = 'not-a-real-password';
const LOCAL_URL = `postgres://wishlist:${PASSWORD}@127.0.0.1:5432/wishlist`;
const WISHLIST_ID = '0b9f2c1e-6f0a-4a53-9d51-3f1f0c2d7a11';

function errorOf(action: () => unknown): Error {
  try {
    action();
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('ожидался отказ');
}

describe('F9 T033 R-15 S-9: окружение', () => {
  it.each([
    LOCAL_URL,
    'postgres://u:p@localhost:5432/wishlist_e2e',
    'postgresql://u:p@localhost/wishlist_011_history',
  ])('локальная БД принимается: %s', (url) => {
    expect(assertAllowedEnvironment({ DATABASE_URL: url })).toBe(url);
    expect(assertAllowedEnvironment({ DATABASE_URL: url, NODE_ENV: 'development' })).toBe(url);
  });

  it.each([
    ['удалённый хост', `postgres://u:${PASSWORD}@db.example.test:5432/wishlist`],
    ['localhost — только начало имени', `postgres://u:${PASSWORD}@localhost.example.test/wishlist`],
    ['127.0.0.1 — только начало имени', `postgres://u:${PASSWORD}@127.0.0.1.example.test/wishlist`],
    ['частная сеть', `postgres://u:${PASSWORD}@10.0.0.5:5432/wishlist`],
    // `pg` берёт хост из параметра `host`, а не из адреса.
    ['хост в параметре', `postgres://u:${PASSWORD}@localhost/wishlist?host=db.example.test`],
    ['не URL', `u:${PASSWORD} db.example.test`],
    ['пустая строка', ''],
    ['не задан', undefined],
  ])('чужой DATABASE_URL — отказ без пароля в сообщении: %s', (_name, url) => {
    const error = errorOf(() => assertAllowedEnvironment({ DATABASE_URL: url }));

    expect(error).toBeInstanceOf(AgeWishlistError);
    expect(error.message).toContain('DATABASE_URL');
    expect(error.message).not.toContain(PASSWORD);
  });

  it.each([
    ['NODE_ENV', 'production'],
    ['RAILWAY_ENVIRONMENT_ID', 'environment-id'],
  ])('%s=%s — отказ и при локальной БД', (name, value) => {
    const error = errorOf(() =>
      assertAllowedEnvironment({ DATABASE_URL: LOCAL_URL, [name]: value }),
    );

    expect(error).toBeInstanceOf(AgeWishlistError);
    expect(error.message).toContain(name);
  });

  // T038-6 (ревью волны 9): на `127.0.0.1` может слушать и туннель к чужой БД. БД проекта — `wishlist`,
  // у worktree — `wishlist_<ветка>` (ADR-006).
  it.each(['db', 'wishlists', 'wishlist-prod', 'postgres', 'my_wishlist', 'Wishlist', ''])(
    'имя локальной БД «%s» — не wishlist и не wishlist_*: отказ без пароля в сообщении',
    (name) => {
      const error = errorOf(() =>
        assertAllowedEnvironment({
          DATABASE_URL: `postgres://wishlist:${PASSWORD}@127.0.0.1:5432/${name}`,
        }),
      );

      expect(error).toBeInstanceOf(AgeWishlistError);
      expect(error.message).toContain('DATABASE_URL');
      expect(error.message).not.toContain(PASSWORD);
    },
  );
});

describe('F9 T033 R-15: аргументы', () => {
  it.each([
    ['1', 1],
    ['37', 37],
  ])('<wishlistId> %s — принимается', (days, expected) => {
    expect(parseArguments([WISHLIST_ID, days])).toEqual({
      wishlistId: WISHLIST_ID,
      days: expected,
    });
  });

  it.each(['1.5', '1,5', 'abc', '7d', '', ' ', 'NaN', 'Infinity', '1e1', '0x10', '0', '-1'])(
    'число дней «%s» — отказ',
    (days) => {
      expect(() => parseArguments([WISHLIST_ID, days])).toThrow(AgeWishlistError);
    },
  );

  it.each([
    ['нет аргументов', []],
    ['нет числа дней', [WISHLIST_ID]],
    ['лишний аргумент', [WISHLIST_ID, '1', '2']],
    ['wishlistId — не UUID', ['wishlist', '1']],
  ])('%s — отказ', (_name, args) => {
    expect(() => parseArguments(args)).toThrow(AgeWishlistError);
  });
});

describe('F9 T033 R-15: сдвиг на N дней назад', () => {
  it.each([
    ['внутри месяца', '2027-06-20', 1, '2027-06-19'],
    ['через начало месяца', '2027-05-01', 1, '2027-04-30'],
    ['через начало года', '2027-01-24', 37, '2026-12-18'],
    ['через 29 февраля', '2028-03-01', 1, '2028-02-29'],
    ['через февраль невисокосного года', '2027-03-01', 1, '2027-02-28'],
    // Переход на летнее время в Европе — 2027-03-28.
    ['через перевод часов', '2027-03-29', 2, '2027-03-27'],
  ])('дата %s: %s − %i = %s', (_name, date, days, expected) => {
    expect(shiftDate(date, days)).toBe(expected);
  });

  it.each([
    ['2027-06-20T10:11:12.345Z', 1, '2027-06-19T10:11:12.345Z'],
    ['2027-01-24T00:00:00.000Z', 37, '2026-12-18T00:00:00.000Z'],
    ['2027-03-29T11:59:59.999Z', 2, '2027-03-27T11:59:59.999Z'],
  ])('время %s − %i = %s: ровно по 24 часа, миллисекунды прежние', (value, days, expected) => {
    const source = new Date(value);

    expect(shiftTimestamp(source, days).toISOString()).toBe(expected);
    expect(source.toISOString()).toBe(value);
  });
});

type RunResult = { code: number | string | null; output: string };

// Запуск — как у `scripts/db-seed.ts`, без файлов `.env`: окружение задаёт только тест.
function run(args: string[], env: Record<string, string>): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [
        '--import',
        'tsx',
        '--conditions=@family-wishlist/source',
        fileURLToPath(new URL('./age-wishlist.ts', import.meta.url)),
        ...args,
      ],
      { env: { PATH: process.env.PATH, ...env }, timeout: 20_000 },
      (error, stdout, stderr) => {
        resolve({ code: error ? (error.code ?? null) : 0, output: `${stdout}${stderr}` });
      },
    );
  });
}

describe('F9 T033 R-15 S-9: запуск скрипта', () => {
  // Порт 1 закрыт: если проверка пропущена, скрипт до данных не дойдёт, а в выводе не будет причины.
  const closedUrl = `postgres://u:${PASSWORD}@127.0.0.1:1/wishlist`;

  it.each([
    [
      'чужой хост',
      { DATABASE_URL: `postgres://u:${PASSWORD}@db.example.test/wishlist` },
      '1',
      'DATABASE_URL',
    ],
    ['production', { DATABASE_URL: closedUrl, NODE_ENV: 'production' }, '1', 'NODE_ENV'],
    [
      'Railway',
      { DATABASE_URL: closedUrl, RAILWAY_ENVIRONMENT_ID: 'environment-id' },
      '1',
      'RAILWAY_ENVIRONMENT_ID',
    ],
    ['нецелое число дней', { DATABASE_URL: closedUrl }, '1.5', 'дней'],
    [
      'чужое имя БД',
      { DATABASE_URL: `postgres://u:${PASSWORD}@127.0.0.1:1/postgres` },
      '1',
      'DATABASE_URL',
    ],
  ])(
    '%s — код 1 и причина в выводе, без пароля',
    async (_name, env, days, reason) => {
      const { code, output } = await run([WISHLIST_ID, days], env);

      expect(code).toBe(1);
      expect(output).toContain('age-wishlist — ошибка: ');
      expect(output).toContain(reason);
      expect(output).not.toContain(PASSWORD);
    },
    30_000,
  );
});
