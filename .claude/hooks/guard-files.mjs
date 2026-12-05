// PreToolUse (Edit, Write, MultiEdit, NotebookEdit): запрет правки .env* (C6, C14)
// и миграций Drizzle, которые уже в git (их применяют прод и CI; ADR-002, ADR-006).
import { basename, relative, sep } from 'node:path';
import { deny, git, readInput, repoRootOfFile } from './lib.mjs';

function isTracked(root, rel) {
  try {
    git(root, ['ls-files', '--error-unmatch', '--', rel]);
    return true;
  } catch {
    return false;
  }
}

const input = await readInput();
const filePath = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
if (!filePath) process.exit(0);

const name = basename(filePath);
if (/^\.env(\..+)?$/.test(name) && name !== '.env.example') {
  deny(
    `Правка ${name} запрещена hook проекта: секреты и локальные переопределения меняет только пользователь (C6, C14). ` +
      'Шаблон переменных — .env.example; .env.local для worktree создаёт pnpm wt:new.',
  );
}

const root = repoRootOfFile(filePath);
if (root) {
  const rel = relative(root, filePath).split(sep).join('/');
  if (rel.startsWith('apps/api/drizzle/')) {
    if (isTracked(root, rel)) {
      deny(
        `Правка ${rel} запрещена hook проекта: миграция уже в git и может быть применена в проде. ` +
          'Изменение схемы — новая миграция: правка apps/api/src/db/schema и pnpm db:generate.',
      );
    }
  }
}

process.exit(0);
