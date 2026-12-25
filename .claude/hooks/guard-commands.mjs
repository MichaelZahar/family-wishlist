// PreToolUse (Bash): защита node_modules worktree (P-37, P-45).
// pnpm, запущенный через симлинк на node_modules, переписывает ссылки в исходном worktree.
// Проверка — по тексту команды: симлинк из скрипта ловит вторая проверка, когда там запускают pnpm.
import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { deny, readInput } from './lib.mjs';

const ADVICE =
  'Копия репозитория для проверок — cp -Rc <worktree> <каталог> вместе с node_modules.';

/** Ближайший вверх node_modules — симлинк? */
function linkedModules(start) {
  for (let dir = start; ; dir = dirname(dir)) {
    const path = join(dir, 'node_modules');
    try {
      return lstatSync(path).isSymbolicLink() ? path : null;
    } catch {
      if (dirname(dir) === dir) return null;
    }
  }
}

const unquote = (word) => word.replace(/^(['"])(.*)\1$/, '$2');

const input = await readInput();
const command = input.tool_input?.command;
if (typeof command !== 'string') process.exit(0);

let cwd = input.cwd ?? process.cwd();
for (const part of command.split(/&&|\|\||[;\n|()]/)) {
  const words = (part.trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(unquote);
  while (/^[A-Za-z_]\w*=/.test(words[0] ?? '')) words.shift();
  const [name, ...args] = words;

  if (name === 'cd' && args[0]) {
    cwd = resolve(cwd, args[0].replace(/^~(?=\/|$)/, homedir()));
  }

  if (
    name === 'ln' &&
    args.some((arg) => /^-\w*s/.test(arg) || arg === '--symbolic') &&
    args.some((arg) => /(^|\/)node_modules(\/|$)/.test(arg))
  ) {
    deny(`Симлинк на node_modules запрещён hook проекта (P-37, P-45). ${ADVICE}`);
  }

  if (name === 'pnpm' || name === 'npx') {
    const flag = args.findIndex((arg) => arg === '-C' || arg === '--dir');
    const dir = flag >= 0 && args[flag + 1] ? resolve(cwd, args[flag + 1]) : cwd;
    const linked = linkedModules(dir);
    if (linked) {
      deny(
        `${name} запрещён hook проекта: ${linked} — симлинк, pnpm испортит исходный node_modules (P-37, P-45). ${ADVICE}`,
      );
    }
  }
}

process.exit(0);
