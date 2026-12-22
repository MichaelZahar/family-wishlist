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

// Сессия участника общей семьи с пустым пулом желаний (F2, T053): пустое состояние `/wishes`
// в `a11y.spec.ts` и `mobile.spec.ts`. Сценарии НЕ ДОЛЖНЫ создавать желания под этой сессией,
// выходить из неё, менять её язык и имя. По email этого участника входит только `login.spec.ts`
// AC-6 — в новом контексте, своей сессией: 3 входа за прогон (лимит B-1 — 5 в минуту).
export const SHARED_EMPTY_POOL_STATE = `${DIRECTORY}empty-pool.json`;

// F3, T050: сессии участников общей семьи для сценариев разбора ссылок (`link-parsing.spec.ts`).
// Лимит W-6 — 30 / мин на пользователя: участник 1 — US1, US3, US4, участник 2 — US2; каждый
// делает ≤ 15 запросов разбора за прогон, с повтором в CI — ≤ 30 (quickstart.md F3, «Правила
// e2e F3»). Сценарии НЕ ДОЛЖНЫ выходить из этих сессий, менять их язык и имя.
export const SHARED_PARSE_MEMBER_1_STATE = `${DIRECTORY}parse-member-1.json`;
export const SHARED_PARSE_MEMBER_2_STATE = `${DIRECTORY}parse-member-2.json`;

// F5, T029: сессия владельца вишлистов сценариев доступа (`access.spec.ts`; specs/006-wishlist-access/
// research.md, R-20). Пул и вишлисты admin и `member` проверяют `first()` сценарии F2 и F4 —
// владелец F5 отдельный. Сценарии НЕ ДОЛЖНЫ выходить из этой сессии, менять её язык и имя;
// каждый сценарий удаляет свои вишлисты (L-5). Исключение — `access.spec.ts` US6 (T063): имя
// меняется и восстанавливается в `finally`; остальные сценарии имя владельца F5 не проверяют.
export const SHARED_ACCESS_OWNER_STATE = `${DIRECTORY}access-owner.json`;

// F8, T028: постоянный детский профиль общей семьи (specs/007-child-profiles/research.md, R-14).
// Создаёт admin в `setup` через CH-2; управляющие — `accessOwner` и `parseMember2`: переключатель
// профиля у них есть весь прогон, независимо от порядка воркеров. Сценарии НЕ ДОЛЖНЫ
// переименовывать, удалять постоянные детские профили и менять их управляющего.
export interface SharedChild {
  id: string;
  displayName: string;
}

export interface SharedFamily {
  admin: Account & { familyName: string };
  // Участник, вступивший по приглашению. Его сессия не сохраняется.
  member: Account;
  // Участник с пустым пулом; сессия — `SHARED_EMPTY_POOL_STATE`.
  emptyPoolMember: Account;
  // Участники для разбора ссылок; сессии — `SHARED_PARSE_MEMBER_1_STATE`, `…_2_STATE`.
  parseMember1: Account;
  parseMember2: Account;
  // Владелец вишлистов F5; сессия — `SHARED_ACCESS_OWNER_STATE`.
  accessOwner: Account;
  // F8, T028: постоянные детские профили; управляющий — `accessOwner` и `parseMember2`.
  accessOwnerChild: SharedChild;
  parseMember2Child: SharedChild;
}

export function writeSharedFamily(family: SharedFamily): void {
  mkdirSync(DIRECTORY, { recursive: true });
  // Данные вымышленные: домен `.test` (RFC 2606), случайный пароль на запуск (C14).
  writeFileSync(ACCOUNTS_FILE, JSON.stringify(family));
}

export function readSharedFamily(): SharedFamily {
  return JSON.parse(readFileSync(ACCOUNTS_FILE, 'utf8')) as SharedFamily;
}
