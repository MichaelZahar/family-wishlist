import { parseEnv } from 'node:util';

import { describe, expect, it, vi } from 'vitest';

import {
  assertBranchName,
  assertLocalDatabase,
  assertManagedDbName,
  branchSlug,
  databaseNameOf,
  databaseNames,
  databaseNamesFromEnv,
  MAX_DB_NAME_BYTES,
  parseDatabaseUrl,
  parseWorktreeList,
  pickSlot,
  portsFromEnv,
  renderEnvLocal,
  singleArgument,
  slotPorts,
  withDatabase,
  worktreeDirName,
  WorktreeError,
} from './worktree.js';

const BASE_URL = 'postgres://wishlist:s3cr%40t@127.0.0.1:5432/wishlist?sslmode=disable';

describe('assertBranchName', () => {
  it.each(['002-wish-pool', '999-wt-smoke', 'chore/wave-0', 'fix/login', 'fix/a1-b2'])(
    'принимает %s',
    (branch) => {
      expect(assertBranchName(branch)).toBe(branch);
    },
  );

  it.each([
    undefined,
    '',
    'main',
    '02-short',
    '002_wish',
    '002-Wish',
    'feature/x',
    'chore/',
    'chore/-x',
    'chore/a/b',
    'fix/A',
    '002-wish pool',
    '002-wish;rm',
  ])('отклоняет %s', (branch) => {
    expect(() => assertBranchName(branch)).toThrow(WorktreeError);
  });
});

describe('singleArgument', () => {
  it('пропускает -- от pnpm', () => {
    expect(singleArgument(['--', '001-x'])).toBe('001-x');
    expect(singleArgument([])).toBeUndefined();
  });

  it('отклоняет несколько аргументов', () => {
    expect(() => singleArgument(['001-x', '002-y'])).toThrow(WorktreeError);
  });
});

describe('worktreeDirName', () => {
  it('заменяет / на -', () => {
    expect(worktreeDirName('002-wish-pool')).toBe('family-wishlist-002-wish-pool');
    expect(worktreeDirName('chore/wave-0')).toBe('family-wishlist-chore-wave-0');
  });
});

describe('branchSlug и databaseNames', () => {
  it('заменяет - и / на _', () => {
    expect(branchSlug('002-wish-pool')).toBe('002_wish_pool');
    expect(branchSlug('chore/wave-0')).toBe('chore_wave_0');
    expect(databaseNames('fix/login')).toEqual({
      dev: 'wishlist_fix_login',
      test: 'wishlist_fix_login_test',
    });
  });

  it('принимает имя тестовой БД ровно в 63 байта', () => {
    // wishlist_ (9) + slug + _test (5) = 63 → slug 49 символов.
    const branch = `001-${'a'.repeat(45)}`;
    const names = databaseNames(branch);

    expect(Buffer.byteLength(names.test)).toBe(MAX_DB_NAME_BYTES);
  });

  it('отклоняет имя БД длиннее 63 байт', () => {
    const branch = `001-${'a'.repeat(46)}`;

    expect(() => databaseNames(branch)).toThrow(/63/);
  });
});

describe('assertManagedDbName', () => {
  it.each(['wishlist_001_x', 'wishlist_001_x_test'])('принимает %s', (name) => {
    expect(assertManagedDbName(name)).toBe(name);
  });

  it.each([
    'wishlist',
    'postgres',
    'wishlist_X',
    'wishlist_a"; DROP',
    `wishlist_${'a'.repeat(60)}`,
  ])('отклоняет %s', (name) => {
    expect(() => assertManagedDbName(name)).toThrow(WorktreeError);
  });
});

describe('withDatabase', () => {
  it('меняет только имя БД', () => {
    const url = new URL(withDatabase(BASE_URL, 'wishlist_001_x'));

    expect(url.pathname).toBe('/wishlist_001_x');
    expect(url.username).toBe('wishlist');
    expect(url.password).toBe('s3cr%40t');
    expect(url.host).toBe('127.0.0.1:5432');
    expect(url.search).toBe('?sslmode=disable');
  });

  it('не принимает произвольное имя БД', () => {
    expect(() => withDatabase(BASE_URL, 'other')).toThrow(WorktreeError);
  });
});

describe('parseDatabaseUrl', () => {
  it('не выводит значение URL в ошибке', () => {
    const secret = 'not a url with password hunter2';

    expect(() => parseDatabaseUrl(secret)).toThrow(WorktreeError);

    try {
      parseDatabaseUrl(secret);
    } catch (error) {
      expect((error as Error).message).not.toContain('hunter2');
    }
  });

  it('требует схему postgres: и пользователя', () => {
    expect(() => parseDatabaseUrl('mysql://u:p@localhost/db')).toThrow(WorktreeError);
    expect(() => parseDatabaseUrl('postgres://localhost/db')).toThrow(WorktreeError);
  });

  it('assertLocalDatabase отклоняет удалённый хост', () => {
    expect(() => assertLocalDatabase(parseDatabaseUrl(BASE_URL))).not.toThrow();
    expect(() =>
      assertLocalDatabase(parseDatabaseUrl('postgres://u:p@localhost:5432/db')),
    ).not.toThrow();
    expect(() =>
      assertLocalDatabase(parseDatabaseUrl('postgres://u:p@db.example.test:5432/db')),
    ).toThrow(WorktreeError);
  });
});

describe('databaseNameOf', () => {
  it('возвращает имя БД из URL', () => {
    expect(databaseNameOf(BASE_URL)).toBe('wishlist');
    expect(databaseNameOf('postgres://u@localhost')).toBeUndefined();
    expect(databaseNameOf('garbage')).toBeUndefined();
    expect(databaseNameOf(undefined)).toBeUndefined();
  });
});

describe('parseWorktreeList', () => {
  it('разбирает основной, связанный и detached worktree', () => {
    const porcelain = [
      'worktree /repo/family-wishlist',
      'HEAD ec483dc9c57010034078f5b22b22ef9a08e93762',
      'branch refs/heads/main',
      '',
      'worktree /repo/family-wishlist-chore-wave-0',
      'HEAD 1111111111111111111111111111111111111111',
      'branch refs/heads/chore/wave-0',
      'locked',
      '',
      'worktree /repo/family-wishlist-detached',
      'HEAD 2222222222222222222222222222222222222222',
      'detached',
      'prunable gitdir file points to non-existent location',
      '',
    ].join('\n');

    expect(parseWorktreeList(porcelain)).toEqual([
      {
        path: '/repo/family-wishlist',
        head: 'ec483dc9c57010034078f5b22b22ef9a08e93762',
        branch: 'main',
        bare: false,
        detached: false,
      },
      {
        path: '/repo/family-wishlist-chore-wave-0',
        head: '1111111111111111111111111111111111111111',
        branch: 'chore/wave-0',
        bare: false,
        detached: false,
      },
      {
        path: '/repo/family-wishlist-detached',
        head: '2222222222222222222222222222222222222222',
        bare: false,
        detached: true,
      },
    ]);
  });

  it('путь с пробелом и bare-репозиторий', () => {
    const porcelain = 'worktree /repo/my repo\nbare\n';

    expect(parseWorktreeList(porcelain)).toEqual([
      { path: '/repo/my repo', bare: true, detached: false },
    ]);
  });

  it('пустой вывод — пустой список', () => {
    expect(parseWorktreeList('')).toEqual([]);
  });
});

describe('порты', () => {
  it('slotPorts: шаг 10 от 3000 и 5173', () => {
    expect(slotPorts(0)).toEqual({ slot: 0, apiPort: 3000, webPort: 5173 });
    expect(slotPorts(1)).toEqual({ slot: 1, apiPort: 3010, webPort: 5183 });
    expect(slotPorts(3)).toEqual({ slot: 3, apiPort: 3030, webPort: 5203 });
  });

  it('portsFromEnv читает API_PORT, PORT и WEB_PORT', () => {
    expect(portsFromEnv('API_PORT=3010\nWEB_PORT=5183\n# PORT=1\nOTHER=2\n')).toEqual([3010, 5183]);
    expect(portsFromEnv('PORT=8080\nWEB_PORT=abc\n')).toEqual([8080]);
  });

  it('pickSlot: первый слот, не занятый в .env.local и не слушающийся', async () => {
    const listening = new Set([5193]);
    const isListening = vi.fn((port: number) => Promise.resolve(listening.has(port)));

    // Слот 1 занят другим worktree, слот 2 — слушается web-порт, свободен слот 3.
    const slot = await pickSlot(new Set([3000, 5173, 3010, 5183]), isListening);

    expect(slot).toEqual(slotPorts(3));
    expect(isListening).not.toHaveBeenCalledWith(3010);
  });

  it('pickSlot: слот 0 не выдаётся', async () => {
    const slot = await pickSlot(new Set(), () => Promise.resolve(false));

    expect(slot.slot).toBe(1);
  });

  it('pickSlot: занят один порт слота — слот пропускается', async () => {
    const slot = await pickSlot(new Set([5183]), () => Promise.resolve(false));

    expect(slot.slot).toBe(2);
  });

  it('pickSlot: свободных слотов нет — ошибка', async () => {
    await expect(pickSlot(new Set(), () => Promise.resolve(true))).rejects.toThrow(WorktreeError);
  });
});

describe('renderEnvLocal', () => {
  it('содержит БД, порты и APP_URL worktree', () => {
    const text = renderEnvLocal({
      branch: '001-x',
      databaseUrl: withDatabase(BASE_URL, 'wishlist_001_x'),
      databaseUrlTest: withDatabase(BASE_URL, 'wishlist_001_x_test'),
      ports: slotPorts(2),
    });
    const env = parseEnv(text);

    expect(env).toEqual({
      DATABASE_URL: 'postgres://wishlist:s3cr%40t@127.0.0.1:5432/wishlist_001_x?sslmode=disable',
      DATABASE_URL_TEST:
        'postgres://wishlist:s3cr%40t@127.0.0.1:5432/wishlist_001_x_test?sslmode=disable',
      API_PORT: '3020',
      WEB_PORT: '5193',
      APP_URL: 'http://localhost:5193',
    });
    expect(databaseNamesFromEnv(text)).toEqual(['wishlist_001_x', 'wishlist_001_x_test']);
    expect(portsFromEnv(text)).toEqual([3020, 5193]);
  });
});
