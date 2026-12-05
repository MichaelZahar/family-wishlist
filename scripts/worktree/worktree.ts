import { parseEnv } from 'node:util';

// Чистая логика `pnpm wt:new` и `pnpm wt:rm` (ADR-006): имена, БД, порты, `.env.local`.
// Побочные эффекты (git, docker, файлы, сеть) — в `wt-new.ts` и `wt-rm.ts`.

export class WorktreeError extends Error {}

// Единственный аргумент команды; `--` от pnpm пропускается.
export function singleArgument(args: readonly string[]): string | undefined {
  const values = args.filter((arg) => arg !== '--');

  if (values.length > 1) {
    throw new WorktreeError('ожидается один аргумент — имя ветки');
  }

  return values[0];
}

// Имя ветки: как у фич (`002-wish-pool`) либо `chore/<имя>`, `fix/<имя>`.
const FEATURE_BRANCH = /^[0-9]{3}-[a-z0-9-]+$/;
const PREFIXED_BRANCH = /^(chore|fix)\/[a-z0-9][a-z0-9-]*$/;

export function assertBranchName(branch: string | undefined): string {
  if (branch === undefined || branch === '') {
    throw new WorktreeError('не задано имя ветки');
  }

  if (!FEATURE_BRANCH.test(branch) && !PREFIXED_BRANCH.test(branch)) {
    throw new WorktreeError(
      `недопустимое имя ветки «${branch}»: ожидается NNN-<имя>, chore/<имя> или fix/<имя> ([a-z0-9-])`,
    );
  }

  return branch;
}

// Каталог worktree рядом с основным: `family-wishlist-<ветка, где / заменён на ->`.
export function worktreeDirName(branch: string): string {
  return `family-wishlist-${branch.replaceAll('/', '-')}`;
}

// Slug для имени БД: только `[a-z0-9_]`.
export function branchSlug(branch: string): string {
  const slug = branch.replaceAll(/[-/]/g, '_');

  if (!/^[a-z0-9_]+$/.test(slug)) {
    throw new WorktreeError(`недопустимые символы в имени ветки «${branch}»`);
  }

  return slug;
}

// Предел длины идентификатора Postgres: NAMEDATALEN − 1 = 63 байта. Длиннее — Postgres молча
// обрезает имя, и две ветки могут попасть в одну БД.
export const MAX_DB_NAME_BYTES = 63;

export type DatabaseNames = { dev: string; test: string };

export function databaseNames(branch: string): DatabaseNames {
  const slug = branchSlug(branch);
  const names = { dev: `wishlist_${slug}`, test: `wishlist_${slug}_test` };

  for (const name of [names.dev, names.test]) {
    const bytes = Buffer.byteLength(name, 'utf8');

    if (bytes > MAX_DB_NAME_BYTES) {
      throw new WorktreeError(
        `имя БД «${name}» — ${bytes} байт, предел Postgres — ${MAX_DB_NAME_BYTES}: сократите имя ветки`,
      );
    }
  }

  return names;
}

// Имя БД, которое команды готовы создать или удалить. Защита от подстановки в SQL и shell.
const MANAGED_DB_NAME = /^wishlist_[a-z0-9_]+$/;

export function assertManagedDbName(name: string): string {
  if (!MANAGED_DB_NAME.test(name) || Buffer.byteLength(name, 'utf8') > MAX_DB_NAME_BYTES) {
    throw new WorktreeError(`недопустимое имя БД «${name}»`);
  }

  return name;
}

// URL подключения: хост, пользователь, пароль и параметры — из базового, меняется только имя БД.
export function withDatabase(baseUrl: string, dbName: string): string {
  const url = parseDatabaseUrl(baseUrl);
  url.pathname = `/${assertManagedDbName(dbName)}`;

  return url.toString();
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// В сообщениях об ошибке — без значения URL: в нём пароль (C14).
export function parseDatabaseUrl(value: string): URL {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new WorktreeError('DATABASE_URL в .env — не URL');
  }

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new WorktreeError('DATABASE_URL в .env: ожидается схема postgres:');
  }

  if (url.username === '') {
    throw new WorktreeError('DATABASE_URL в .env: не задан пользователь');
  }

  return url;
}

// Worktree создаются только против локального контейнера Postgres из Docker Compose.
export function assertLocalDatabase(url: URL): void {
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new WorktreeError(
      'DATABASE_URL в .env указывает не на локальный Postgres: ожидается localhost или 127.0.0.1',
    );
  }
}

export function databaseUser(url: URL): string {
  return decodeURIComponent(url.username);
}

// Имя БД из URL подключения; `undefined`, если URL не разобран.
export function databaseNameOf(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  try {
    const name = decodeURIComponent(new URL(value).pathname.replace(/^\//, ''));

    return name === '' ? undefined : name;
  } catch {
    return undefined;
  }
}

// --- git worktree list --porcelain ---

export type WorktreeEntry = {
  path: string;
  head?: string;
  // Имя ветки без `refs/heads/`; `undefined` — detached HEAD или bare.
  branch?: string;
  bare: boolean;
  detached: boolean;
};

// Первая запись — основной worktree.
export function parseWorktreeList(porcelain: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | undefined;

  for (const line of porcelain.split(/\r?\n/)) {
    if (line === '') {
      current = undefined;
      continue;
    }

    const space = line.indexOf(' ');
    const key = space === -1 ? line : line.slice(0, space);
    const value = space === -1 ? '' : line.slice(space + 1);

    if (key === 'worktree') {
      current = { path: value, bare: false, detached: false };
      entries.push(current);
      continue;
    }

    if (current === undefined) {
      continue;
    }

    switch (key) {
      case 'HEAD':
        current.head = value;
        break;
      case 'branch':
        current.branch = value.replace(/^refs\/heads\//, '');
        break;
      case 'bare':
        current.bare = true;
        break;
      case 'detached':
        current.detached = true;
        break;
      default:
        // locked, prunable и прочие атрибуты не нужны.
        break;
    }
  }

  return entries;
}

// --- Порты ---

// Слот 0 — основной worktree (`.env.example`); слот n ≥ 1 — API 3000+10n, web 5173+10n.
export const BASE_API_PORT = 3000;
export const BASE_WEB_PORT = 5173;
export const SLOT_STEP = 10;
export const MAX_SLOT = 99;

export type SlotPorts = { slot: number; apiPort: number; webPort: number };

export function slotPorts(slot: number): SlotPorts {
  return {
    slot,
    apiPort: BASE_API_PORT + SLOT_STEP * slot,
    webPort: BASE_WEB_PORT + SLOT_STEP * slot,
  };
}

// Порты из env-файлов worktree (`.env`, `.env.local`): API_PORT, PORT, WEB_PORT.
export function portsFromEnv(text: string): number[] {
  const env = parseEnv(text);
  const ports: number[] = [];

  for (const key of ['API_PORT', 'PORT', 'WEB_PORT']) {
    const port = Number(env[key]);

    if (Number.isInteger(port) && port > 0) {
      ports.push(port);
    }
  }

  return ports;
}

// Первый слот n ≥ 1, порты которого не заняты другими worktree и не слушаются.
export async function pickSlot(
  reservedPorts: ReadonlySet<number>,
  isListening: (port: number) => Promise<boolean>,
): Promise<SlotPorts> {
  for (let slot = 1; slot <= MAX_SLOT; slot += 1) {
    const ports = slotPorts(slot);

    if (reservedPorts.has(ports.apiPort) || reservedPorts.has(ports.webPort)) {
      continue;
    }

    if ((await isListening(ports.apiPort)) || (await isListening(ports.webPort))) {
      continue;
    }

    return ports;
  }

  throw new WorktreeError(`нет свободного слота портов (1…${MAX_SLOT})`);
}

// --- .env.local ---

export type EnvLocalInput = {
  branch: string;
  databaseUrl: string;
  databaseUrlTest: string;
  ports: SlotPorts;
};

export function renderEnvLocal(input: EnvLocalInput): string {
  const { branch, databaseUrl, databaseUrlTest, ports } = input;

  return [
    `# Создан \`pnpm wt:new ${branch}\` (ADR-006). Переопределяет .env для этого worktree.`,
    `# Удаление worktree и его БД — \`pnpm wt:rm ${branch}\`.`,
    `DATABASE_URL=${databaseUrl}`,
    `DATABASE_URL_TEST=${databaseUrlTest}`,
    `API_PORT=${ports.apiPort}`,
    `WEB_PORT=${ports.webPort}`,
    `APP_URL=http://localhost:${ports.webPort}`,
    '',
  ].join('\n');
}

// Имена БД worktree из его `.env.local`.
export function databaseNamesFromEnv(text: string): string[] {
  const env = parseEnv(text);

  return [databaseNameOf(env.DATABASE_URL), databaseNameOf(env.DATABASE_URL_TEST)].filter(
    (name): name is string => name !== undefined,
  );
}
