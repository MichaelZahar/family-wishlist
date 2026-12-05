import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { parseEnv } from 'node:util';

import {
  assertPostgresRunning,
  capture,
  dropDatabase,
  envFiles,
  fail,
  listWorktrees,
  run,
} from './io.js';
import {
  assertBranchName,
  assertManagedDbName,
  databaseNameOf,
  databaseNames,
  databaseNamesFromEnv,
  databaseUser,
  parseDatabaseUrl,
  singleArgument,
  WorktreeError,
} from './worktree.js';

// `pnpm wt:rm <branch>` (ADR-006): удаляет БД worktree и сам worktree; ветка остаётся.

function removeWorktree(args: string[]): void {
  const branch = assertBranchName(singleArgument(args));
  const worktrees = listWorktrees();
  const main = worktrees[0]!;
  const index = worktrees.findIndex((worktree) => worktree.branch === branch);

  if (index === -1) {
    throw new WorktreeError(`нет worktree с веткой ${branch}`);
  }

  if (index === 0) {
    throw new WorktreeError('основной worktree не удаляется');
  }

  const target = worktrees[index]!;

  const cwd = realpathSync(process.cwd());
  const targetPath = realpathSync(target.path);

  if (cwd === targetPath || cwd.startsWith(`${targetPath}${sep}`)) {
    throw new WorktreeError('команда запущена внутри удаляемого worktree: запустите из основного');
  }

  const status = capture('git', ['-C', target.path, 'status', '--porcelain']);

  if (status.status !== 0) {
    throw new WorktreeError(`git status в ${target.path} завершился с ошибкой`);
  }

  if (status.stdout.trim() !== '') {
    throw new WorktreeError(
      `в ${target.path} есть незакоммиченные изменения: закоммитьте или удалите их`,
    );
  }

  // Пользователь БД — из .env основного worktree; содержимое не выводится (C14).
  const mainFiles = envFiles(main.path);
  const baseUrlValue =
    mainFiles.env === undefined ? undefined : parseEnv(mainFiles.env).DATABASE_URL;

  if (baseUrlValue === undefined || baseUrlValue === '') {
    throw new WorktreeError(`в ${main.path}/.env не задан DATABASE_URL`);
  }

  const user = databaseUser(parseDatabaseUrl(baseUrlValue));

  // Имена БД — из .env.local worktree; файла нет — вычисляются по ветке, как в wt:new.
  const envLocal = envFiles(target.path).envLocal;
  const computed = databaseNames(branch);
  const names =
    envLocal === undefined ? [computed.dev, computed.test] : databaseNamesFromEnv(envLocal);

  // БД основного worktree не удаляются ни при каких значениях .env.local.
  const protectedNames = new Set(
    [mainFiles.env, mainFiles.envLocal]
      .filter((text): text is string => text !== undefined)
      .flatMap((text) => {
        const env = parseEnv(text);

        return [databaseNameOf(env.DATABASE_URL), databaseNameOf(env.DATABASE_URL_TEST)];
      })
      .filter((name): name is string => name !== undefined),
  );

  for (const name of names) {
    assertManagedDbName(name);

    if (protectedNames.has(name)) {
      throw new WorktreeError(`БД ${name} принадлежит основному worktree: удаление отменено`);
    }
  }

  assertPostgresRunning(main.path);

  for (const name of names) {
    dropDatabase(main.path, user, name);
    console.log(`wt:rm — БД ${name} удалена`);
  }

  run('git', ['worktree', 'remove', target.path]);

  console.log('');
  console.log(`wt:rm — worktree ${target.path} удалён`);
  console.log(`  ветка ${branch} сохранена; удалить: git branch -d ${branch}`);
}

try {
  removeWorktree(process.argv.slice(2));
} catch (error) {
  fail('wt:rm', error);
}
