import {
  assertLocalDatabase,
  assertManagedDbName,
  databaseNameOf,
  parseDatabaseUrl,
  withDatabase,
  WorktreeError,
} from '../worktree/worktree.js';

// Чистая логика `pnpm test:api:sharded` (P-39): число частей, имена и URL их БД.

export const MIN_SHARDS = 2;
export const MAX_SHARDS = 12;

// Аргумент команды; без него — по числу ядер, два ядра остаются системе.
export function shardCount(argument: string | undefined, cpus: number): number {
  if (argument === undefined) {
    return Math.min(MAX_SHARDS, Math.max(MIN_SHARDS, cpus - 2));
  }

  const count = /^[0-9]+$/.test(argument) ? Number(argument) : NaN;

  if (!(count >= MIN_SHARDS && count <= MAX_SHARDS)) {
    throw new WorktreeError(`число частей — целое от ${MIN_SHARDS} до ${MAX_SHARDS}`);
  }

  return count;
}

export type Shard = { index: number; database: string; url: string };

// БД части — `<тестовая БД>_s<n>`: сама тестовая БД и БД других worktree не затрагиваются (C4).
export function shardsOf(testUrl: string | undefined, count: number): Shard[] {
  if (testUrl === undefined || testUrl === '') {
    throw new WorktreeError('не задан DATABASE_URL_TEST в .env или .env.local');
  }

  assertLocalDatabase(parseDatabaseUrl(testUrl));

  const base = assertManagedDbName(databaseNameOf(testUrl) ?? '');

  if (!base.endsWith('_test')) {
    throw new WorktreeError('имя БД в DATABASE_URL_TEST должно оканчиваться на _test');
  }

  return Array.from({ length: count }, (_, offset) => {
    const index = offset + 1;
    const database = assertManagedDbName(`${base}_s${index}`);

    return { index, database, url: withDatabase(testUrl, database) };
  });
}
