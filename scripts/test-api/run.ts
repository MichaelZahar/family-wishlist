import { type ChildProcess, spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { parseEnv } from 'node:util';

import {
  assertPostgresRunning,
  childEnv,
  createDatabase,
  dropDatabase,
  envFiles,
  fail,
} from '../worktree/io.js';
import { databaseUser, parseDatabaseUrl, WorktreeError } from '../worktree/worktree.js';
import { type Shard, shardCount, shardsOf } from './shards.js';

// `pnpm test:api:sharded [число]` (P-39): проект `api` частями, у каждой своя БД.
// Миграции к БД части применяет `apps/api/src/test/global-setup.ts`.

const running = new Set<ChildProcess>();
let interrupted = false;

// Прерывание останавливает части; БД удаляет `finally`.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    interrupted = true;
    running.forEach((child) => child.kill('SIGTERM'));
  });
}

function runShard(shard: Shard, count: number): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      'pnpm',
      ['exec', 'vitest', 'run', '--project', 'api', `--shard=${shard.index}/${count}`],
      {
        env: { ...childEnv(), DATABASE_URL_TEST: shard.url },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';

    running.add(child);
    child.stdout.on('data', (chunk) => (output += String(chunk)));
    child.stderr.on('data', (chunk) => (output += String(chunk)));
    child.once('error', (error) => {
      running.delete(child);
      resolve({ ok: false, output: `${output}\n${error.message}` });
    });
    child.once('close', (code) => {
      running.delete(child);
      resolve({ ok: code === 0, output });
    });
  });
}

async function main(args: string[]): Promise<void> {
  const cwd = process.cwd();
  const values = args.filter((arg) => arg !== '--');

  if (values.length > 1) {
    throw new WorktreeError('ожидается один аргумент — число частей');
  }

  const count = shardCount(values[0], availableParallelism());
  const { env = '', envLocal = '' } = envFiles(cwd);
  const testUrl = { ...parseEnv(env), ...parseEnv(envLocal) }.DATABASE_URL_TEST;
  const shards = shardsOf(testUrl, count);
  const user = databaseUser(parseDatabaseUrl(shards[0]!.url));

  assertPostgresRunning(cwd);

  try {
    for (const { database } of shards) {
      // БД могла остаться от прогона, убитого без завершения.
      dropDatabase(cwd, user, database);
      createDatabase(cwd, user, database);
    }

    const results = await Promise.all(
      shards.map(async (shard) => {
        const { ok, output } = interrupted
          ? { ok: false, output: '' }
          : await runShard(shard, count);
        const summary = output.split('\n').filter((line) => /^\s+(Test Files|Tests)\s/.test(line));

        console.log(`${ok ? 'ok  ' : 'FAIL'} часть ${shard.index}/${count}`);
        console.log(ok ? summary.join('\n') : output);

        return ok;
      }),
    );

    if (interrupted) {
      throw new WorktreeError('прогон прерван');
    }

    if (results.includes(false)) {
      throw new WorktreeError('есть упавшие части, вывод — выше');
    }
  } finally {
    for (const { database } of shards) {
      dropDatabase(cwd, user, database);
    }
  }
}

main(process.argv.slice(2)).catch((error: unknown) => fail('test:api:sharded', error));
