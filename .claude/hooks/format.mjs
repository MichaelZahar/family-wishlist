// PostToolUse (Edit, Write, MultiEdit): Prettier по изменённому файлу.
// .prettierignore соблюдается; ошибки Prettier не блокируют агента: их поймают pre-commit и format:check.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readInput, repoRootOfFile } from './lib.mjs';

const input = await readInput();
const filePath = input.tool_input?.file_path;
if (!filePath || !existsSync(filePath)) process.exit(0);

const root = repoRootOfFile(filePath);
const prettier = root && join(root, 'node_modules', '.bin', 'prettier');
if (!prettier || !existsSync(prettier)) process.exit(0);

try {
  execFileSync(prettier, ['--write', '--ignore-unknown', '--log-level', 'warn', filePath], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 30_000,
  });
} catch {
  // Синтаксическая ошибка в файле и т. п. — сообщит lint или typecheck.
}
process.exit(0);
