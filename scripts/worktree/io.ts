import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';

import {
  assertManagedDbName,
  parseWorktreeList,
  type WorktreeEntry,
  WorktreeError,
} from './worktree.js';

// Побочные эффекты `wt:new` и `wt:rm`: процессы, файлы, сеть.

// Переменные, которые дочерний процесс берёт из `.env` и `.env.local` своего worktree.
// Значения из окружения вызывающего имеют приоритет над `--env-file`, поэтому их убираем:
// иначе миграции нового worktree уйдут в чужую БД (C4).
const WORKTREE_ENV_KEYS = [
  'DATABASE_URL',
  'DATABASE_URL_TEST',
  'API_PORT',
  'WEB_PORT',
  'PORT',
  'APP_URL',
];

export function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };

  for (const key of WORKTREE_ENV_KEYS) {
    delete env[key];
  }

  return env;
}

type RunOptions = { cwd?: string; quiet?: boolean };

// Запуск с выводом в терминал; ненулевой код — ошибка.
export function run(command: string, args: string[], options: RunOptions = {}): void {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: childEnv(),
    stdio: options.quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit',
  });

  if (result.error) {
    throw new WorktreeError(`не удалось запустить ${command}: ${result.error.message}`);
  }

  if (result.status !== 0) {
    throw new WorktreeError(`${command} ${args[0] ?? ''} завершился с кодом ${result.status}`);
  }
}

// Запуск с захватом stdout.
export function capture(
  command: string,
  args: string[],
  options: RunOptions = {},
): { status: number | null; stdout: string } {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: childEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (result.error) {
    throw new WorktreeError(`не удалось запустить ${command}: ${result.error.message}`);
  }

  return { status: result.status, stdout: result.stdout };
}

export function listWorktrees(): WorktreeEntry[] {
  const { status, stdout } = capture('git', ['worktree', 'list', '--porcelain']);

  if (status !== 0) {
    throw new WorktreeError(
      'git worktree list завершился с ошибкой: запустите команду в репозитории',
    );
  }

  const entries = parseWorktreeList(stdout);

  if (entries.length === 0) {
    throw new WorktreeError('git worktree list не вернул ни одного worktree');
  }

  return entries;
}

export function readFileIfExists(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

// Слушается ли порт: успешное подключение к 127.0.0.1 или ::1.
export async function isListening(port: number): Promise<boolean> {
  const results = await Promise.all(['127.0.0.1', '::1'].map((host) => canConnect(host, port)));

  return results.some(Boolean);
}

function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (value: boolean) => {
      socket.destroy();
      resolve(value);
    };

    socket.setTimeout(500, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

// --- Postgres в общем контейнере Docker Compose ---
// Compose-проект задан полем `name` в docker-compose.yml, поэтому команды из любого worktree
// попадают в один контейнер. Внутри контейнера psql подключается через сокет без пароля.

export function assertPostgresRunning(cwd: string): void {
  const { status, stdout } = capture(
    'docker',
    ['compose', 'ps', '--status', 'running', '--services'],
    { cwd },
  );

  if (status !== 0 || !stdout.split(/\r?\n/).includes('postgres')) {
    throw new WorktreeError('контейнер Postgres не запущен: выполните pnpm db:up');
  }
}

function psql(cwd: string, user: string, sql: string): string {
  const { status, stdout } = capture(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      user,
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-tAc',
      sql,
    ],
    { cwd },
  );

  if (status !== 0) {
    throw new WorktreeError(`psql завершился с кодом ${status}`);
  }

  return stdout.trim();
}

export function databaseExists(cwd: string, user: string, name: string): boolean {
  const db = assertManagedDbName(name);

  return psql(cwd, user, `SELECT 1 FROM pg_database WHERE datname = '${db}'`) === '1';
}

// БД уже есть — не ошибка. Возвращает `true`, если БД создана.
export function createDatabase(cwd: string, user: string, name: string): boolean {
  const db = assertManagedDbName(name);

  if (databaseExists(cwd, user, db)) {
    return false;
  }

  run('docker', ['compose', 'exec', '-T', 'postgres', 'createdb', '-U', user, db], {
    cwd,
  });

  return true;
}

export function dropDatabase(cwd: string, user: string, name: string): void {
  const db = assertManagedDbName(name);

  psql(cwd, user, `DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
}

export function envFiles(worktreePath: string): { env?: string; envLocal?: string } {
  return {
    env: readFileIfExists(join(worktreePath, '.env')),
    envLocal: readFileIfExists(join(worktreePath, '.env.local')),
  };
}

// Сообщение об ошибке без stack и без значений окружения (C14).
export function fail(command: string, error: unknown): void {
  // Сообщения WorktreeError и системных ошибок (fs, spawn) не содержат значений из .env.
  const reason =
    error instanceof WorktreeError
      ? error.message
      : error instanceof Error
        ? `${error.constructor.name}: ${error.message}`
        : 'непредвиденная ошибка';

  console.error(`${command} — ошибка: ${reason}`);
  process.exitCode = 1;
}
