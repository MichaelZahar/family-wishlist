import { constants, copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

import {
  assertPostgresRunning,
  capture,
  createDatabase,
  envFiles,
  fail,
  isListening,
  listWorktrees,
  run,
} from './io.js';
import {
  assertBranchName,
  assertLocalDatabase,
  BASE_API_PORT,
  BASE_WEB_PORT,
  databaseNames,
  databaseNamesFromEnv,
  databaseUser,
  parseDatabaseUrl,
  pickSlot,
  portsFromEnv,
  renderEnvLocal,
  singleArgument,
  withDatabase,
  worktreeDirName,
  WorktreeError,
} from './worktree.js';

// `pnpm wt:new <branch>` (ADR-006): worktree от origin/main рядом с основным, свои БД и порты.

async function newWorktree(args: string[]): Promise<void> {
  const branch = assertBranchName(singleArgument(args));
  const names = databaseNames(branch);

  const worktrees = listWorktrees();
  const main = worktrees[0]!;
  const target = resolve(dirname(main.path), worktreeDirName(branch));

  // .env основного worktree: содержимое не выводится (C14).
  const mainEnvPath = join(main.path, '.env');
  const mainEnv = envFiles(main.path).env;

  if (mainEnv === undefined) {
    throw new WorktreeError(`нет ${mainEnvPath}: выполните cp .env.example .env`);
  }

  const baseUrlValue = parseEnv(mainEnv).DATABASE_URL;

  if (baseUrlValue === undefined || baseUrlValue === '') {
    throw new WorktreeError(`в ${mainEnvPath} не задан DATABASE_URL`);
  }

  const baseUrl = parseDatabaseUrl(baseUrlValue);
  assertLocalDatabase(baseUrl);
  const user = databaseUser(baseUrl);

  // Ветка или каталог уже есть — ничего не трогаем.
  if (existsSync(target)) {
    throw new WorktreeError(`каталог ${target} уже существует`);
  }

  if (capture('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0) {
    throw new WorktreeError(`ветка ${branch} уже существует`);
  }

  // Порты и БД других worktree. Основной — слот 0 всегда.
  const reservedPorts = new Set([BASE_API_PORT, BASE_WEB_PORT]);
  const usedDatabases = new Set<string>();

  for (const worktree of worktrees) {
    const files = envFiles(worktree.path);

    for (const text of [files.env, files.envLocal]) {
      if (text !== undefined) {
        portsFromEnv(text).forEach((port) => reservedPorts.add(port));
        databaseNamesFromEnv(text).forEach((name) => usedDatabases.add(name));
      }
    }
  }

  // Пример: БД `wishlist_001_x_test` — тестовая у 001-x и основная у 001-x-test.
  for (const name of [names.dev, names.test]) {
    if (usedDatabases.has(name)) {
      throw new WorktreeError(`БД ${name} уже используется другим worktree: выберите другое имя`);
    }
  }

  assertPostgresRunning(main.path);
  const ports = await pickSlot(reservedPorts, isListening);

  console.log(`wt:new — git fetch origin main`);
  run('git', ['fetch', 'origin', 'main']);
  run('git', ['worktree', 'add', '-b', branch, target, 'origin/main']);

  try {
    copyFileSync(mainEnvPath, join(target, '.env'), constants.COPYFILE_EXCL);
    writeFileSync(
      join(target, '.env.local'),
      renderEnvLocal({
        branch,
        databaseUrl: withDatabase(baseUrlValue, names.dev),
        databaseUrlTest: withDatabase(baseUrlValue, names.test),
        ports,
      }),
      { flag: 'wx', mode: 0o600 },
    );

    for (const name of [names.dev, names.test]) {
      const created = createDatabase(main.path, user, name);
      console.log(`wt:new — БД ${name}: ${created ? 'создана' : 'уже существует'}`);
    }

    run('pnpm', ['install', '--frozen-lockfile'], { cwd: target });
    run('pnpm', ['db:migrate'], { cwd: target });
  } catch (error) {
    console.error(`wt:new — worktree создан не полностью; удалить: pnpm wt:rm ${branch}`);
    throw error;
  }

  console.log('');
  console.log('wt:new — готово');
  console.log(`  путь:     ${target}`);
  console.log(`  ветка:    ${branch}`);
  console.log(`  API:      http://localhost:${ports.apiPort} (слот ${ports.slot})`);
  console.log(`  web:      http://localhost:${ports.webPort}`);
  console.log(`  БД:       ${names.dev}`);
  console.log(`  тест-БД:  ${names.test} (миграции — при pnpm test)`);
}

try {
  await newWorktree(process.argv.slice(2));
} catch (error) {
  fail('wt:new', error);
}
