import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Account } from './app.ts';

// Общая семья прогона. Лимит регистраций E-1 — 10 в час на адрес (FR-020), счётчик живёт
// в памяти dev-сервера. Семью один раз создаёт проект `setup` (`e2e/shared-family.setup.ts`);
// сценарии, которым чистая семья не нужна, входят её администратором через `storageState`
// и новых регистраций не тратят.
//
// Каталог `test-results/` Playwright очищает до старта проектов и не коммитится (`.gitignore`).

const DIRECTORY = fileURLToPath(new URL('../../test-results/.shared-family/', import.meta.url));
const ACCOUNTS_FILE = `${DIRECTORY}accounts.json`;

// Сессия администратора общей семьи. Сценарии НЕ ДОЛЖНЫ выходить из этой сессии, менять её
// язык и имя: файл делят все воркеры.
export const SHARED_ADMIN_STATE = `${DIRECTORY}admin.json`;

export interface SharedFamily {
  admin: Account & { familyName: string };
  // Участник, вступивший по приглашению. Его сессия не сохраняется.
  member: Account;
}

export function writeSharedFamily(family: SharedFamily): void {
  mkdirSync(DIRECTORY, { recursive: true });
  // Данные вымышленные: домен `.test` (RFC 2606), случайный пароль на запуск (C14).
  writeFileSync(ACCOUNTS_FILE, JSON.stringify(family));
}

export function readSharedFamily(): SharedFamily {
  return JSON.parse(readFileSync(ACCOUNTS_FILE, 'utf8')) as SharedFamily;
}
