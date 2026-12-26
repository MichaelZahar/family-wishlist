import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { ParseStatus, WishField } from '@family-wishlist/shared';
import { eq, sql } from 'drizzle-orm';

import { type Auth, createAuth, type PasswordHasher } from '../auth/auth.js';
import { runWithProfileInput } from '../auth/profile-context.js';
import { type Config, loadConfig } from '../config.js';
import type { Db } from '../db/client.js';
import {
  event,
  familyInvitation,
  feedEntry,
  feedMark,
  hiddenReminder,
  member,
  profile,
  reservation,
  shareLink,
  wish,
  wishlist,
  wishlistItem,
  wishlistShare,
} from '../db/schema/index.js';
import { archiveDay } from '../modules/archive/day.js';
import { todayUtcMinus12 } from '../modules/events/dates.js';
import { addDays } from '../modules/events/occurrence.js';
import { generateToken, hashToken } from '../modules/invitations/token.js';
import { wishFingerprint } from '../modules/reservations/fingerprint.js';
import { createTestDb } from './db.js';
import { fastPasswordHasher } from './fast-password-hash.js';

// Тестовые фабрики (T013). Данные создаются через auth.api.* экземпляра из createAuth(),
// без buildApp и без прямых вставок. Файлы тестов API делят одну БД и идут последовательно
// (fileParallelism: false в vitest.config.ts).

export type TestContext = {
  auth: Auth;
  db: Db;
  config: Config;
  // Хешер пароля `auth`; `undefined` — scrypt Better Auth. Свой экземпляр `createAuth` поверх
  // пользователей фабрики ДОЛЖЕН получить тот же хешер, иначе пароль фабрики не подойдёт.
  passwordHasher: PasswordHasher | undefined;
  close(): Promise<void>;
};

export type TestUser = {
  userId: string;
  profileId: string;
  email: string;
  password: string;
  displayName: string;
  language: 'ru' | 'en';
  role: 'admin' | 'member';
};

export type TestFamily = { id: string; name: string };

type UserOptions = Partial<Pick<TestUser, 'email' | 'password' | 'displayName' | 'language'>>;

// Фиктивный пароль только для тестов (C14), не короче minPasswordLength.
const DEFAULT_PASSWORD = 'test-password-0001';
const MIGRATIONS_TABLE = '__drizzle_migrations';

let sequence = 0;

export type TestContextOptions = {
  // `true` — scrypt Better Auth, как в рабочем коде. По умолчанию — быстрый хеш
  // `fast-password-hash.ts`: scrypt на каждый `signUpEmail` замедляет тесты в разы.
  realPasswordHash?: boolean;
  // Вход через Google (F13): Better Auth получает его при создании, поэтому не в `overrides.config`.
  google?: Config['google'];
};

export function createTestContext({
  realPasswordHash = false,
  google,
}: TestContextOptions = {}): TestContext {
  const { db, pool } = createTestDb();
  // Тесты идут только против тестовой БД (ADR-006, C4).
  const config: Config = {
    ...loadConfig({ ...process.env, DATABASE_URL: process.env.DATABASE_URL_TEST }),
    google,
  };
  const passwordHasher = realPasswordHash ? undefined : fastPasswordHasher;
  const auth = createAuth({ db, config, ...(passwordHasher ? { passwordHasher } : {}) });

  return {
    auth,
    db,
    config,
    passwordHasher,
    close: async () => {
      await pool.end();
    },
  };
}

export async function resetDb(db: Db): Promise<void> {
  const { rows } = await db.execute<{ tablename: string }>(
    sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> ${MIGRATIONS_TABLE}`,
  );

  if (rows.length === 0) {
    return;
  }

  const tables = sql.join(
    rows.map((row) => sql.identifier(row.tablename)),
    sql`, `,
  );

  await db.execute(sql`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
}

function userDefaults(opts: UserOptions | undefined, fallbackName: string) {
  sequence += 1;

  return {
    email: opts?.email ?? `user-${sequence}@example.test`,
    password: opts?.password ?? DEFAULT_PASSWORD,
    displayName: opts?.displayName ?? `${fallbackName} ${sequence}`,
    language: opts?.language ?? ('ru' as const),
  };
}

async function findProfileId(ctx: TestContext, userId: string): Promise<string> {
  const [row] = await ctx.db
    .select({ id: profile.id })
    .from(profile)
    .where(eq(profile.userId, userId));

  if (!row) {
    throw new Error('Фабрика: хук afterAddMember не создал профиль');
  }

  return row.id;
}

// Значение заголовка Cookie из заголовков ответа Better Auth.
export function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

// signUpEmail создаёт сессию (autoSignIn). Фабрика её завершает: у созданного пользователя
// сессий нет, пока тест не вызовет sessionCookie().
async function signUp(
  ctx: TestContext,
  input: { email: string; password: string; displayName: string },
): Promise<{ id: string }> {
  const { headers, response } = await ctx.auth.api.signUpEmail({
    body: { email: input.email, password: input.password, name: input.displayName },
    returnHeaders: true,
  });

  await ctx.auth.api.signOut({ headers: new Headers({ cookie: cookieHeader(headers) }) });

  return { id: response.user.id };
}

export async function createFamily(
  ctx: TestContext,
  opts?: { familyName?: string; admin?: UserOptions },
): Promise<{ family: TestFamily; admin: TestUser }> {
  const input = userDefaults(opts?.admin, 'Admin');
  const familyName = opts?.familyName ?? `Family ${sequence}`;

  const user = await signUp(ctx, input);

  // Без заголовков: системный вызов, работает при allowUserToCreateOrganization: false (R-4).
  const created = await runWithProfileInput(
    { displayName: input.displayName, language: input.language },
    () =>
      ctx.auth.api.createOrganization({
        body: { userId: user.id, name: familyName, slug: randomUUID() },
      }),
  );

  return {
    family: { id: created.id, name: created.name },
    admin: {
      ...input,
      userId: user.id,
      profileId: await findProfileId(ctx, user.id),
      role: 'admin',
    },
  };
}

// F7 T008: `role: 'admin'` — второй admin семьи; по умолчанию — member.
export async function addMember(
  ctx: TestContext,
  family: TestFamily,
  opts?: UserOptions & { role?: TestUser['role'] },
): Promise<TestUser> {
  const input = userDefaults(opts, 'Member');
  const role = opts?.role ?? 'member';

  const user = await signUp(ctx, input);

  await runWithProfileInput({ displayName: input.displayName, language: input.language }, () =>
    ctx.auth.api.addMember({
      body: { userId: user.id, organizationId: family.id, role },
    }),
  );

  return {
    ...input,
    userId: user.id,
    profileId: await findProfileId(ctx, user.id),
    role,
  };
}

// F12: участие существующего аккаунта в ещё одной семье — тот же аккаунт, другой профиль.
export async function addMembership(
  ctx: TestContext,
  family: TestFamily,
  user: TestUser,
  opts: { role?: TestUser['role']; displayName?: string } = {},
): Promise<TestUser> {
  const role = opts.role ?? 'member';
  const displayName = opts.displayName ?? user.displayName;
  await ctx.db
    .insert(member)
    .values({ organizationId: family.id, userId: user.userId, role, createdAt: new Date() });
  const [row] = await ctx.db
    .insert(profile)
    .values({ familyId: family.id, userId: user.userId, displayName, language: user.language })
    .returning({ id: profile.id });

  return { ...user, profileId: row!.id, role, displayName };
}

export type TestChildProfile = { profileId: string; displayName: string };

// F7 T008: детский профиль — без аккаунта и участия, с управляющим профилем (D-06, FR-033).
// Прямая вставка: детских профилей через API нет до F8.
export async function createChildProfile(
  ctx: TestContext,
  family: TestFamily,
  managedBy: TestUser,
  displayName?: string,
): Promise<TestChildProfile> {
  sequence += 1;
  const name = displayName ?? `Child ${sequence}`;

  const [row] = await ctx.db
    .insert(profile)
    .values({ familyId: family.id, managedByProfileId: managedBy.profileId, displayName: name })
    .returning({ id: profile.id });

  if (!row) {
    throw new Error('Фабрика: детский профиль не создан');
  }

  return { profileId: row.id, displayName: name };
}

// Новая сессия пользователя. Активную семью выставляет хук `databaseHooks.session.create.before`
// в createAuth (R-18): фабрика её вручную не задаёт, как и настоящий вход.
export async function sessionCookie(ctx: TestContext, user: TestUser): Promise<string> {
  const signIn = await ctx.auth.api.signInEmail({
    body: { email: user.email, password: user.password },
    returnHeaders: true,
  });

  return cookieHeader(signIn.headers);
}

export async function createTwoFamilies(ctx: TestContext): Promise<{
  a: { family: TestFamily; admin: TestUser; member: TestUser };
  b: { family: TestFamily; admin: TestUser; member: TestUser };
}> {
  const a = await createFamily(ctx, { familyName: 'Family A' });
  const memberA = await addMember(ctx, a.family);
  const b = await createFamily(ctx, { familyName: 'Family B' });
  const memberB = await addMember(ctx, b.family);

  return { a: { ...a, member: memberA }, b: { ...b, member: memberB } };
}

// --- Приглашения (US3) ---

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
export const INVITATION_TTL_MS = 7 * DAY_MS;

// Состояния из data-model.md, «family_invitation».
export type InvitationState = 'active' | 'expired' | 'used' | 'revoked';

export type TestInvitation = {
  id: string;
  // Открытый токен: в БД его нет, только `tokenHash` (D-08, I-4).
  token: string;
  tokenHash: string;
  familyId: string;
  createdAt: Date;
  expiresAt: Date;
};

type InvitationOptions = {
  state?: InvitationState;
  // По умолчанию — сейчас; для состояния `expired` — 7 дней и 1 минута назад.
  createdAt?: Date;
  // По умолчанию — `createdAt` + 7 дней (R-AUTH-02).
  expiresAt?: Date;
  // Для состояния `used`: кто вступил. Без него `used_by_profile_id` остаётся NULL.
  usedBy?: TestUser;
  // F7 T008: даты поверх дат состояния; по умолчанию `used` и `revoked` — сейчас, прочие — NULL.
  usedAt?: Date;
  revokedAt?: Date;
};

// Формат токена и хеша — research.md R-2: 32 случайных байта в base64url, в БД — SHA-256 в hex.
// Считается здесь заново, без модуля `modules/invitations/token.ts`: фабрика не зависит от кода,
// который проверяют тесты.
export function invitationTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// Приглашение в заданном состоянии. Прямая вставка: таблица своя, сервиса `auth.api.*` для неё
// нет, а состояния «истекло» и «использовано без участника» через API не получить.
// F7 T008: `createdBy = null` — автор удалён, `created_by_profile_id = NULL` (FR-015).
export async function createInvitation(
  ctx: TestContext,
  family: TestFamily,
  createdBy: TestUser | null,
  opts: InvitationOptions = {},
): Promise<TestInvitation> {
  const state = opts.state ?? 'active';
  const now = Date.now();
  const createdAt =
    opts.createdAt ?? new Date(state === 'expired' ? now - INVITATION_TTL_MS - MINUTE_MS : now);
  const expiresAt = opts.expiresAt ?? new Date(createdAt.getTime() + INVITATION_TTL_MS);
  const token = randomBytes(32).toString('base64url');
  const tokenHash = invitationTokenHash(token);

  const [row] = await ctx.db
    .insert(familyInvitation)
    .values({
      familyId: family.id,
      tokenHash,
      createdByProfileId: createdBy?.profileId ?? null,
      createdAt,
      expiresAt,
      usedAt: opts.usedAt ?? (state === 'used' ? new Date(now) : null),
      usedByProfileId: state === 'used' ? (opts.usedBy?.profileId ?? null) : null,
      revokedAt: opts.revokedAt ?? (state === 'revoked' ? new Date(now) : null),
    })
    .returning({ id: familyInvitation.id });

  if (!row) {
    throw new Error('Фабрика: приглашение не создано');
  }

  return { id: row.id, token, tokenHash, familyId: family.id, createdAt, expiresAt };
}

// --- Желания (F2, T011) ---

export type TestWish = typeof wish.$inferSelect;

type WishFields = Partial<
  Pick<
    typeof wish.$inferInsert,
    | 'title'
    | 'description'
    | 'url'
    | 'price'
    | 'currency'
    | 'imageUrl'
    | 'store'
    | 'createdAt'
    | 'deletedAt'
  > & { parseStatus: ParseStatus }
>;

// Желание в пуле профиля. Прямая вставка: состояния «удалено» и заданное `createdAt` через API
// не получить. Без переопределений — валидное абстрактное желание без необязательных полей;
// поля F3 (T011): `imageUrl`, `store` — NULL, `parseStatus` — значение по умолчанию столбца.
export async function createWish(
  ctx: TestContext,
  opts: { family: TestFamily; profileId: string } & WishFields,
): Promise<TestWish> {
  const { family, profileId, ...fields } = opts;
  sequence += 1;

  const [row] = await ctx.db
    .insert(wish)
    .values({
      familyId: family.id,
      ownerProfileId: profileId,
      title: `Wish ${sequence}`,
      ...fields,
    })
    .returning();

  if (!row) {
    throw new Error('Фабрика: желание не создано');
  }

  return row;
}

// --- События и вишлисты (F4, T016) ---

export type TestEvent = typeof event.$inferSelect;
export type TestWishlist = typeof wishlist.$inferSelect;
export type TestWishlistItem = typeof wishlistItem.$inferSelect;

type EventFields = Partial<
  Pick<typeof event.$inferInsert, 'type' | 'title' | 'date' | 'yearly' | 'createdAt'>
>;

// Событие профиля. Прямая вставка: прошедшая дата и заданное `createdAt` через API не получить.
// Без переопределений — ежегодный день рождения: валиден при любой текущей дате (D-16).
export async function createEvent(
  ctx: TestContext,
  opts: { family: TestFamily; profileId: string } & EventFields,
): Promise<TestEvent> {
  const { family, profileId, ...fields } = opts;
  sequence += 1;

  const [row] = await ctx.db
    .insert(event)
    .values({
      familyId: family.id,
      profileId,
      type: 'birthday',
      title: `Event ${sequence}`,
      date: '1990-06-15',
      yearly: true,
      ...fields,
    })
    .returning();

  if (!row) {
    throw new Error('Фабрика: событие не создано');
  }

  return row;
}

// F9 (T006, R-15): «сегодня» в UTC−12 по часам процесса, а не БД. Значение по умолчанию столбцов
// `count_from` и `added_on` берёт часы Postgres: тест со сдвигом `Date` получил бы лишний архив.
function today(): string {
  return todayUtcMinus12(new Date());
}

// Снимок события архивного вишлиста (D-44): название и дата наступления.
export type TestArchive = { eventTitle: string; eventDate: string };

// Дни до архива после наступления (R-HIS-01).
const ARCHIVE_DAYS = 7;

// День архива события от начала отсчёта (F9 R-1); без события — пусто.
async function calculatedArchiveDay(
  ctx: TestContext,
  eventId: string | null | undefined,
  countFrom: string,
): Promise<string | null> {
  if (!eventId) return null;
  const [bound] = await ctx.db
    .select({ date: event.date, yearly: event.yearly })
    .from(event)
    .where(eq(event.id, eventId));

  return bound ? archiveDay(bound, countFrom) : null;
}

// Вишлист профиля. Без переопределений — активный, без события; `count_from` — «сегодня».
// `archive_on` не задан — как после L-2: день архива события от `count_from`. Пустой (`null`) — не
// рассчитан: первый запрос семьи рассчитает его и изменит строку (F9 R-2).
// `archived` — вишлист в архиве: день архива — наступление + 7 дней, отсчёт — от наступления,
// события нет. Прямая вставка: дни в прошлом через API не получить.
export async function createWishlist(
  ctx: TestContext,
  opts: {
    family: TestFamily;
    profileId: string;
    eventId?: string | null;
    title?: string;
    createdAt?: Date;
    countFrom?: string;
    archiveOn?: string | null;
    archived?: TestArchive;
  },
): Promise<TestWishlist> {
  const { family, profileId, archived, ...rest } = opts;
  const fields = {
    countFrom: archived?.eventDate ?? today(),
    ...(archived
      ? {
          status: 'archived' as const,
          archiveOn: addDays(archived.eventDate, ARCHIVE_DAYS),
          archivedEventTitle: archived.eventTitle,
          archivedEventDate: archived.eventDate,
        }
      : {}),
    ...rest,
  };
  const archiveOn =
    fields.archiveOn === undefined
      ? await calculatedArchiveDay(ctx, fields.eventId, fields.countFrom)
      : fields.archiveOn;
  sequence += 1;

  const [row] = await ctx.db
    .insert(wishlist)
    .values({
      familyId: family.id,
      ownerProfileId: profileId,
      title: `Wishlist ${sequence}`,
      ...fields,
      archiveOn,
    })
    .returning();

  if (!row) {
    throw new Error('Фабрика: вишлист не создан');
  }

  return row;
}

// Желание в вишлисте. Без `position` — следующий номер после максимума вишлиста (R-6).
// Без `addedOn` день добавления — «сегодня» по часам процесса (F9 R-15).
// Согласованность семьи и владельца не проверяется: тесты изоляции создают и нарушения.
export async function addToWishlist(
  ctx: TestContext,
  opts: {
    wishlistId: string;
    wishId: string;
    familyId: string;
    position?: number;
    addedOn?: string;
  },
): Promise<TestWishlistItem> {
  const { wishlistId, wishId, familyId, addedOn = today() } = opts;
  const position =
    opts.position ??
    sql<number>`(SELECT COALESCE(MAX(${wishlistItem.position}), 0) + 1 FROM ${wishlistItem}
      WHERE ${wishlistItem.wishlistId} = ${wishlistId})`;

  const [row] = await ctx.db
    .insert(wishlistItem)
    .values({ wishlistId, wishId, familyId, position, addedOn })
    .returning();

  if (!row) {
    throw new Error('Фабрика: желание не добавлено в вишлист');
  }

  return row;
}

// --- Доступ к вишлисту (F5, T014) ---

export type TestWishlistShare = typeof wishlistShare.$inferSelect;

// Открытый токен: в БД его нет, только `hashToken(token)` (D-08, I-4). Тест передаёт токен только
// в заголовке `Authorization` G-1 и не пишет его в снимки (C14).
export type TestShareLink = { id: string; token: string };

// Доступ профиля к вишлисту. Прямая вставка: заданное `createdAt` (порядок SH-1) через L-12 не
// получить. Согласованность семьи, владельца и получателя не проверяется: тесты изоляции и ограничений
// создают и нарушения; второй рубеж — составные FK таблицы (data-model.md, «Ограничения»).
export async function shareWishlist(
  ctx: TestContext,
  opts: { family: TestFamily; wishlistId: string; profileId: string; createdAt?: Date },
): Promise<TestWishlistShare> {
  const { family, wishlistId, profileId, createdAt } = opts;

  const [row] = await ctx.db
    .insert(wishlistShare)
    .values({
      wishlistId,
      recipientProfileId: profileId,
      familyId: family.id,
      ...(createdAt ? { createdAt } : {}),
    })
    .returning();

  if (!row) {
    throw new Error('Фабрика: доступ к вишлисту не создан');
  }

  return row;
}

// Ссылка вишлиста. Без `revokedAt` — активная; при активной ссылке того же вишлиста вставка
// нарушает `share_link_active_uidx` (D-21): тест сначала отзывает прежнюю. Прямая вставка:
// отозванную ссылку и заданное `createdAt` через L-14 не получить. Токен — формат R-4.
// `revokedAt` без `createdAt` — `createdAt = revokedAt`: `DEFAULT now()` берёт часы Postgres, они
// могут опережать часы процесса тестов, и `share_link_revoked_check` (revoked_at >= created_at, R-9)
// отклонил бы строку.
export async function createShareLink(
  ctx: TestContext,
  opts: { family: TestFamily; wishlistId: string; createdAt?: Date; revokedAt?: Date | null },
): Promise<TestShareLink> {
  const { family, wishlistId, createdAt, revokedAt } = opts;
  const token = generateToken();

  const [row] = await ctx.db
    .insert(shareLink)
    .values({
      wishlistId,
      familyId: family.id,
      tokenHash: hashToken(token),
      revokedAt: revokedAt ?? null,
      ...(createdAt ? { createdAt } : revokedAt ? { createdAt: revokedAt } : {}),
    })
    .returning({ id: shareLink.id });

  if (!row) {
    throw new Error('Фабрика: ссылка вишлиста не создана');
  }

  return { id: row.id, token };
}

// --- Напоминания (F15, T012) ---

export type TestHiddenReminder = typeof hiddenReminder.$inferSelect;

// Скрытое напоминание (D-26). Прямая вставка: скрытие прошедшего наступления и другого срока через
// RM-2 не получить. Семья — из события; получатель другой семьи отклоняется составным FK (I-1).
export async function hideReminder(
  ctx: TestContext,
  opts: {
    event: Pick<TestEvent, 'id' | 'familyId'>;
    recipient: Pick<TestUser, 'profileId'>;
    occurrenceDate: string;
    offsetDays: 14 | 3;
  },
): Promise<TestHiddenReminder> {
  const { event: hidden, recipient, occurrenceDate, offsetDays } = opts;

  const [row] = await ctx.db
    .insert(hiddenReminder)
    .values({
      eventId: hidden.id,
      familyId: hidden.familyId,
      recipientProfileId: recipient.profileId,
      occurrenceDate,
      offsetDays,
    })
    .returning();

  if (!row) {
    throw new Error('Фабрика: скрытие напоминания не создано');
  }

  return row;
}

// --- Лента обновлений (F14, T015) ---

export type TestFeedEntry = typeof feedEntry.$inferSelect;
export type TestFeedMark = typeof feedMark.$inferSelect;

type FeedEntryOptions = {
  family: TestFamily;
  wishlistId: string;
  wishId: string;
  // Получатель: доступ к вишлисту создаёт `shareWishlist`.
  profileId: string;
  type?: TestFeedEntry['type'];
  // Общий `entryId` — одна запись о нескольких желаниях или вишлистах.
  entryId?: string;
  createdAt?: Date;
  occurredAt?: Date;
  changedFields?: WishField[];
  position?: number;
  // Задано — желание исчезло, название зафиксировано (R-7).
  wishTitle?: string;
  titleFrozenAt?: Date;
};

// Строка ленты. Прямая вставка: заданное время и состояние через роуты не получить. Без
// переопределений — «изменена цена» сейчас, желание в вишлисте. У `wish_removed` название
// зафиксировано всегда. Доступ и строку состава держат FK таблицы (data-model.md, «Ограничения»).
export async function createFeedEntry(
  ctx: TestContext,
  opts: FeedEntryOptions,
): Promise<TestFeedEntry> {
  const { family, wishlistId, wishId, profileId, type = 'wish_updated' } = opts;
  sequence += 1;

  const createdAt = opts.createdAt ?? opts.occurredAt ?? new Date();
  const occurredAt = opts.occurredAt ?? createdAt;
  const wishTitle = opts.wishTitle ?? (type === 'wish_removed' ? `Wish ${sequence}` : null);

  const [row] = await ctx.db
    .insert(feedEntry)
    .values({
      entryId: opts.entryId ?? randomUUID(),
      wishlistId,
      wishId,
      recipientProfileId: profileId,
      familyId: family.id,
      type,
      createdAt,
      occurredAt,
      changedFields: opts.changedFields ?? (type === 'wish_updated' ? ['price'] : null),
      position: opts.position ?? (type === 'wish_added' ? 1 : null),
      liveWishId: wishTitle === null ? wishId : null,
      wishTitle,
      titleFrozenAt: opts.titleFrozenAt ?? (wishTitle === null ? null : occurredAt),
    })
    .returning();

  if (!row) {
    throw new Error('Фабрика: строка ленты не создана');
  }

  return row;
}

// Отметка просмотра (FR-026): создаёт или заменяет, в том числе на более раннюю — FD-3 так не может.
export async function setFeedMark(
  ctx: TestContext,
  opts: { family: TestFamily; profileId: string; viewedAt?: Date },
): Promise<TestFeedMark> {
  const viewedAt = opts.viewedAt ?? new Date();

  const [row] = await ctx.db
    .insert(feedMark)
    .values({ recipientProfileId: opts.profileId, familyId: opts.family.id, viewedAt })
    .onConflictDoUpdate({ target: feedMark.recipientProfileId, set: { viewedAt } })
    .returning();

  if (!row) {
    throw new Error('Фабрика: отметка просмотра не создана');
  }

  return row;
}

// «Прошло `ms` миллисекунд» (R-16): время всех строк ленты и доступов тестовой БД сдвигается в
// прошлое, часы БД не меняются. Отметки просмотра по умолчанию остаются на месте: непросмотренная
// запись после сдвига может оказаться раньше отметки. Тест, где это важно, передаёт `marks: true`.
export async function ageFeed(
  ctx: TestContext,
  ms: number,
  { marks = false }: { marks?: boolean } = {},
): Promise<void> {
  const age = sql`make_interval(secs => ${ms / 1000}::float8)`;

  await ctx.db.transaction(async (tx) => {
    await tx.update(feedEntry).set({
      createdAt: sql`${feedEntry.createdAt} - ${age}`,
      occurredAt: sql`${feedEntry.occurredAt} - ${age}`,
      titleFrozenAt: sql`${feedEntry.titleFrozenAt} - ${age}`,
    });
    await tx.update(wishlistShare).set({ createdAt: sql`${wishlistShare.createdAt} - ${age}` });
    if (marks) await tx.update(feedMark).set({ viewedAt: sql`${feedMark.viewedAt} - ${age}` });
  });
}

// --- Брони (F6, T011) ---

export type TestReservation = typeof reservation.$inferSelect;

// Состояние брони (F9): «подарено» ставит только переход в архив, поэтому фабрика вставляет строку.
type ReservationStatus = 'active' | 'gifted';

// Бронь участника. Прямая вставка: заданное `createdAt` (порядок RS-2) и бронь без доступа к желанию
// через RS-1 не получить. Семья, название и отпечаток — из строки желания (R-2, FR-043); дарящий
// другой семьи отклоняется составным FK (I-1). `reserver: null` — обезличенная бронь удалённого
// дарящего (F9 R-9): допустима только со `status: 'gifted'`, иначе её отклоняет CHECK (I-7).
export async function createReservation(
  ctx: TestContext,
  opts: {
    wish: TestWish;
    reserver: Pick<TestUser, 'profileId'> | null;
    createdAt?: Date;
    status?: ReservationStatus;
  },
): Promise<TestReservation> {
  const { wish: reserved, reserver, createdAt, status = 'active' } = opts;

  const [row] = await ctx.db
    .insert(reservation)
    .values({
      familyId: reserved.familyId,
      wishId: reserved.id,
      reserverProfileId: reserver?.profileId ?? null,
      wishTitle: reserved.title,
      wishFingerprint: wishFingerprint(reserved),
      status,
      ...(createdAt ? { createdAt } : {}),
    })
    .returning();

  if (!row) {
    throw new Error('Фабрика: бронь участника не создана');
  }

  return row;
}

// Бронь гостя (D-04). `token` — открытый токен брони: в БД только `hashToken(token)` (D-08), в снимки
// тестов он не пишется (C14).
export async function createGuestReservation(
  ctx: TestContext,
  opts: {
    wish: TestWish;
    link: Pick<TestShareLink, 'id'>;
    guestName: string;
    createdAt?: Date;
    status?: ReservationStatus;
  },
): Promise<{ reservation: TestReservation; token: string }> {
  const { wish: reserved, link, guestName, createdAt, status = 'active' } = opts;
  const token = generateToken();

  const [row] = await ctx.db
    .insert(reservation)
    .values({
      familyId: reserved.familyId,
      wishId: reserved.id,
      guestName,
      guestTokenHash: hashToken(token),
      shareLinkId: link.id,
      wishTitle: reserved.title,
      wishFingerprint: wishFingerprint(reserved),
      status,
      ...(createdAt ? { createdAt } : {}),
    })
    .returning();

  if (!row) {
    throw new Error('Фабрика: бронь гостя не создана');
  }

  return { reservation: row, token };
}
