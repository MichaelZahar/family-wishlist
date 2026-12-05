// Stop и SubagentStop: pnpm lint и pnpm typecheck перед завершением, если в worktree
// есть незакоммиченные изменения кода. pnpm test остаётся правилом C1: полный прогон
// на каждой остановке занимает минуты и делит тестовую БД между агентами.
import { execFileSync } from 'node:child_process';
import { git, readInput, repoRoot } from './lib.mjs';

const CODE = /\.(ts|tsx|js|mjs|cjs|json)$/;

const input = await readInput();
if (input.stop_hook_active) process.exit(0);

const root = repoRoot(input.cwd ?? process.cwd());
if (!root) process.exit(0);

let changed = [];
try {
  changed = git(root, ['status', '--porcelain', '--untracked-files=all'])
    .split('\n')
    .map((line) => line.slice(3).split(' -> ').pop())
    .filter((path) => path && CODE.test(path));
} catch {
  process.exit(0);
}
if (changed.length === 0) process.exit(0);

const failures = [];
for (const script of ['lint', 'typecheck']) {
  try {
    execFileSync('pnpm', [script], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 240_000,
    });
  } catch (error) {
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`
      .trim()
      .split('\n')
      .slice(-40)
      .join('\n');
    failures.push(`pnpm ${script} — код ${error.status ?? 'нет'}:\n${output}`);
  }
}
if (failures.length === 0) process.exit(0);

process.stdout.write(
  JSON.stringify({
    decision: 'block',
    reason:
      `Hook проекта: перед завершением ${root} не проходит проверка (C1).\n\n${failures.join('\n\n')}\n\n` +
      'Исправь ошибки в своих файлах. Ошибки в файлах параллельного агента не трогай — назови их в отчёте.',
  }),
);
process.exit(0);
