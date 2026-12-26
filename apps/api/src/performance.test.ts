import { randomUUID } from 'node:crypto';
import { loadavg } from 'node:os';
import { performance } from 'node:perf_hooks';

import {
  CHILD_PROFILES_MAX,
  EVENT_LIMIT,
  SELECTED_PROFILE_HEADER,
  type ChildProfile,
  type ChildProfilesResponse,
  INVITATION_HISTORY_PAGE_SIZE,
  SHARED_WISHLISTS_PAGE_SIZE,
  WISH_POOL_PAGE_SIZE,
  WISHLIST_LIMIT,
  WISHLIST_WISHES_PAGE_SIZE,
  type EventsResponse,
  type InvitationHistoryResponse,
  type MembersResponse,
  MY_RESERVATIONS_PAGE_SIZE,
  type MyReservationsResponse,
  type RemindersResponse,
  type ReservedWishesResponse,
  type ShareLinkCreated,
  type SharedReservationsResponse,
  type SharedWishlistPage,
  type SharedWishlistsResponse,
  type Wish,
  type Wishlist,
  type WishlistAccess,
  type WishlistPoolResponse,
  type WishlistReservationsResponse,
  type WishlistsResponse,
  type WishlistWishesResponse,
  type WishPoolResponse,
  type WishWishlistsResponse,
} from '@family-wishlist/shared';
import { and, count, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  event,
  feedEntry,
  hiddenReminder,
  profile,
  reservation,
  shareLink,
  wish,
  wishlist,
  wishlistItem,
  wishlistShare,
} from './db/schema/index.js';
import { createFeedMaintenance, type FeedMaintenance } from './modules/feed/maintenance.js';
import { generateToken, hashToken } from './modules/invitations/token.js';
import { wishFingerprint } from './modules/reservations/fingerprint.js';
import { createTestApp, type TestApp } from './test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createInvitation,
  INVITATION_TTL_MS,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
  type TestWish,
} from './test/factories.js';
import { send } from './test/family-requests.js';
import { countRows, fillFeed } from './test/feed-cleanup.js';
import {
  addWishes,
  closeTo,
  DAY_MS,
  deleteWish,
  deleteWishlist,
  excludeWish,
  HOUR_MS,
  longAgo,
  markViewed,
  openTo,
  requestCount,
  requestFeed,
  updateWish,
} from './test/feed-requests.js';
import type { TestResponse } from './test/http.js';
import { withQueries } from './test/owner-privacy.js';

// T074. Источник: specs/001-auth-family/tasks.md T074; spec.md SC-010 — вход, регистрация
// и принятие приглашения отвечают за ≤ 1 с для 95% попыток при 50 одновременных пользователях;
// docs/nfr.md N-PERF-01, исключение для операций с хешированием пароля: p95 ≤ 1 с.
// В `pnpm test` файл не входит: `vitest.config.ts` включает его только при `RUN_PERF=1`. Запуск:
// `RUN_PERF=1 pnpm vitest run --project api performance`.
// Методика: запросы пачки уходят одновременно через `app.inject`; время запроса — от отправки
// до ответа, ожидание в очереди процесса входит. p95 — метод ближайшего ранга. Перед замером —
// один прогревающий запрос E-1: первое обращение создаёт контекст Better Auth и соединения пула.
// Хеш пароля — scrypt Better Auth, как в рабочем коде (`realPasswordHash: true`): замер включает
// хеширование, быстрый тестовый хеш занизил бы время.

const P95_LIMIT_MS = 1000;
const SIGN_IN_USERS = 50;
const WRITE_REQUESTS = 20;
const FAMILIES = 5;
const TEST_TIMEOUT_MS = 120_000;
// Фиктивный пароль только для тестов (C14).
const PASSWORD = 'perf-password-0001';

let ipSequence = 0;

// Лимиты: B-1 — 5 / мин на IP + email, E-1 и E-10 — на IP (R-7). Каждый запрос — со своего
// адреса: пачка проверяет время ответа, не лимиты.
function nextIp(): string {
  ipSequence += 1;

  return `198.18.${Math.floor(ipSequence / 250)}.${(ipSequence % 250) + 1}`;
}

type Sample = { status: number; ms: number };

function percentile(values: number[], share: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.max(1, Math.ceil(share * sorted.length));

  return sorted[rank - 1] ?? Number.NaN;
}

function summary(samples: Sample[]) {
  const times = samples.map((sample) => sample.ms);
  const round = (value: number) => Math.round(value);

  return {
    count: samples.length,
    min: round(Math.min(...times)),
    p50: round(percentile(times, 0.5)),
    p95: round(percentile(times, 0.95)),
    max: round(Math.max(...times)),
  };
}

describe('T074 время ответа входа, регистрации и принятия приглашения (SC-010; N-PERF-01, исключение для операций с хешированием пароля: p95 ≤ 1 с)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp({}, { realPasswordHash: true });
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    // Прогрев вне замера.
    const warmUp = await post('/api/register', {
      email: 'perf-warm-up@example.test',
      password: PASSWORD,
      displayName: 'Warm up',
      familyName: 'Warm up',
      language: 'ru',
    });

    expect(warmUp.statusCode).toBe(201);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function post(url: string, payload: object): Promise<TestResponse> {
    return ctx.app.inject({
      method: 'POST',
      url,
      headers: { origin: ctx.config.appUrl },
      remoteAddress: nextIp(),
      payload,
    });
  }

  // Все запросы отправляются в одном тике; время каждого считается отдельно.
  async function burst(requests: (() => Promise<TestResponse>)[]): Promise<Sample[]> {
    return Promise.all(
      requests.map(async (request) => {
        const startedAt = performance.now();
        const response = await request();

        return { status: response.statusCode, ms: performance.now() - startedAt };
      }),
    );
  }

  function report(title: string, samples: Sample[]) {
    const result = summary(samples);

    // Числа замера — в вывод прогона: их переносят в `docs/process-log.md`. Данных запросов нет.
    console.info(`T074 ${title}: ${JSON.stringify(result)} мс`);

    return result;
  }

  it(
    'T074 SC-010: 50 одновременных POST /api/auth/sign-in/email для 50 разных аккаунтов — все 200, p95 ≤ 1 с',
    async () => {
      const users: TestUser[] = [];

      for (let index = 0; index < FAMILIES; index += 1) {
        const { family, admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

        users.push(admin);
        for (let seat = 1; seat < SIGN_IN_USERS / FAMILIES; seat += 1) {
          users.push(await addMember(ctx, family, { password: PASSWORD }));
        }
      }
      expect(users).toHaveLength(SIGN_IN_USERS);

      const samples = await burst(
        users.map(
          (user) => () =>
            post('/api/auth/sign-in/email', { email: user.email, password: user.password }),
        ),
      );
      const result = report('B-1 вход, 50 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(SIGN_IN_USERS).fill(200));
      expect(result.p95).toBeLessThanOrEqual(P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T074 SC-010: 20 одновременных POST /api/register (E-1) — все 201, p95 ≤ 1 с',
    async () => {
      const samples = await burst(
        Array.from(
          { length: WRITE_REQUESTS },
          (_, index) => () =>
            post('/api/register', {
              email: `perf-register-${index}@example.test`,
              password: PASSWORD,
              displayName: `Perf ${index}`,
              familyName: `Perf family ${index}`,
              language: 'ru',
            }),
        ),
      );
      const result = report('E-1 регистрация, 20 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(WRITE_REQUESTS).fill(201));
      expect(result.p95).toBeLessThanOrEqual(P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T074 SC-010: 20 одновременных POST /api/invitations/accept (E-10) по 20 приглашениям — все 201, p95 ≤ 1 с',
    async () => {
      const { family, admin } = await createFamily(ctx, { admin: { password: PASSWORD } });
      const invitations = [];

      for (let index = 0; index < WRITE_REQUESTS; index += 1) {
        invitations.push(await createInvitation(ctx, family, admin));
      }

      const samples = await burst(
        invitations.map(
          (invitation, index) => () =>
            post('/api/invitations/accept', {
              token: invitation.token,
              email: `perf-accept-${index}@example.test`,
              password: PASSWORD,
              displayName: `Perf ${index}`,
              language: 'en',
            }),
        ),
      );
      const result = report('E-10 принятие приглашения, 20 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(WRITE_REQUESTS).fill(201));
      expect(result.p95).toBeLessThanOrEqual(P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );
});

// F2 T052. Источник: specs/002-wish-pool/tasks.md T052; research.md R-17; spec.md SC-009;
// docs/nfr.md раздел 1, N-PERF-01 (чтение p95 ≤ 300 мс, запись ≤ 500 мс), N-PERF-04.
// Масштаб раздела 1: 10 семей × 30 профилей × 500 желаний — 150 000 строк `wish`. Профили —
// фабриками; желания — пачками многострочных INSERT, не через W-2: заполнение вне замера (R-17).
// После заполнения — `ANALYZE wish`: в работающей БД статистику собирает autovacuum, а вставка
// 150 000 строк одним махом её не успевает обновить. Методика — как у T074: 50 одновременных
// запросов через `app.inject`, по одному на профиль, каждый в своём пуле; p95 — метод
// ближайшего ранга. Перед замером — по одному прогревающему запросу W-1…W-5.
//
// F3 T073. Источник: specs/004-link-parsing/tasks.md T073; research.md R-24; spec.md SC-010;
// docs/nfr.md N-PERF-01. То же заполнение, у половины желаний (нечётный номер) — ссылка,
// `image_url` 300 символов, `store` и `parse_status`. W-2 и W-4 шлют `imageUrl` 300 символов,
// `store` и `parseStatus`. Пороги F2 R-17 без изменений: чтение p95 ≤ 300 мс, запись ≤ 500 мс.

const WISH_FAMILIES = 10;
const PROFILES_PER_FAMILY = 30;
const WISHES_PER_PROFILE = 500;
const WISH_ROWS = WISH_FAMILIES * PROFILES_PER_FAMILY * WISHES_PER_PROFILE;
const INSERT_BATCH = 2000;
const CONCURRENT = 50;
const READ_P95_LIMIT_MS = 300;
const WRITE_P95_LIMIT_MS = 500;
const PAGE_SIZE = WISH_POOL_PAGE_SIZE;
// Десятая страница: девять страниц перед ней.
const PAGES_BEFORE_TENTH = 9;
const SEED_TIMEOUT_MS = 600_000;
const WISH_BASE_MS = Date.parse('2026-01-01T00:00:00.000Z');
// Фиктивный пароль только для тестов (C14).
const WISH_PASSWORD = 'perf-wish-password-0001';
// F3 R-24: длина адреса картинки в заполнении и в телах W-2, W-4.
const IMAGE_URL_LENGTH = 300;
const IMAGE_URL_PREFIX = 'https://images.example.test/perf/';

// Адрес картинки ровно 300 символов; номер в конце — адреса различаются.
function imageUrlOf(key: string): string {
  const tail = `-${key}.jpg`;

  return `${IMAGE_URL_PREFIX}${'a'.repeat(IMAGE_URL_LENGTH - IMAGE_URL_PREFIX.length - tail.length)}${tail}`;
}

type PoolOwner = { family: TestFamily; user: TestUser; cookie: string };

// Поля желания по номеру: абстрактные и со ссылкой, ценой, описанием вперемешку.
function wishRow(family: TestFamily, profileId: string, index: number) {
  const withPrice = index % 2 === 0;
  // F3 T073: у половины желаний — картинка 300 символов, магазин и состояние разбора.
  const withImage = index % 2 === 1;

  return {
    familyId: family.id,
    ownerProfileId: profileId,
    title: `Perf wish ${index}`,
    description: index % 3 === 0 ? `Perf description ${index} `.repeat(10).trim() : null,
    url: index % 4 === 0 || withImage ? `https://example.test/perf/item/${index}?ref=perf` : null,
    price: withPrice ? `${(index % 1000) * 10}.50` : null,
    currency: withPrice ? 'RUB' : null,
    imageUrl: withImage ? imageUrlOf(String(index)) : null,
    store: withImage ? `Perf store ${index % 50}` : null,
    parseStatus: withImage ? ('success' as const) : ('not_parsed' as const),
    // Разное время: порядок пула детерминирован, страницы не пересекаются.
    createdAt: new Date(WISH_BASE_MS + index * 60_000),
  };
}

describe('F2 T052, F3 T073 время ответа пула желаний W-1…W-5 на 150 000 желаний, у половины imageUrl 300 символов и store (F2 R-17, SC-009; F3 R-24, SC-010; N-PERF-01, N-PERF-04)', () => {
  let ctx: TestApp;
  const owners: PoolOwner[] = [];
  let warmUpOwner: PoolOwner;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);

    const startedAt = performance.now();
    const families: { family: TestFamily; users: TestUser[] }[] = [];

    for (let index = 0; index < WISH_FAMILIES; index += 1) {
      const { family, admin } = await createFamily(ctx, { admin: { password: WISH_PASSWORD } });
      const users = [admin];

      for (let seat = 1; seat < PROFILES_PER_FAMILY; seat += 1) {
        users.push(await addMember(ctx, family, { password: WISH_PASSWORD }));
      }
      families.push({ family, users });
    }
    const profilesMs = performance.now() - startedAt;

    const rows = families.flatMap(({ family, users }) =>
      users.flatMap((user) =>
        Array.from({ length: WISHES_PER_PROFILE }, (_, index) =>
          wishRow(family, user.profileId, index),
        ),
      ),
    );
    const insertStartedAt = performance.now();

    for (let offset = 0; offset < rows.length; offset += INSERT_BATCH) {
      await ctx.db.insert(wish).values(rows.slice(offset, offset + INSERT_BATCH));
    }
    await ctx.db.execute(sql`ANALYZE wish`);
    const insertMs = performance.now() - insertStartedAt;

    const [stored] = await ctx.db.select({ value: count() }).from(wish);

    expect(stored?.value).toBe(WISH_ROWS);

    const [withImage] = await ctx.db
      .select({ value: count() })
      .from(wish)
      .where(
        sql`char_length(${wish.imageUrl}) = ${IMAGE_URL_LENGTH} AND ${wish.store} IS NOT NULL`,
      );

    expect(withImage?.value).toBe(WISH_ROWS / 2);

    // По CONCURRENT / WISH_FAMILIES профилей из каждой семьи; прогрев — отдельным профилем.
    const perFamily = CONCURRENT / WISH_FAMILIES;

    for (const { family, users } of families) {
      for (const user of users.slice(0, perFamily)) {
        owners.push({ family, user, cookie: await sessionCookie(ctx, user) });
      }
    }
    const spare = families[0];
    const spareUser = spare?.users[perFamily];

    if (!spare || !spareUser) throw new Error('T052: нет профиля для прогрева');
    warmUpOwner = {
      family: spare.family,
      user: spareUser,
      cookie: await sessionCookie(ctx, spareUser),
    };

    // Числа заполнения — в вывод прогона для `docs/process-log.md`. Данных пользователей нет.
    console.info(
      `T052 заполнение: ${WISH_FAMILIES * PROFILES_PER_FAMILY} профилей за ${Math.round(profilesMs)} мс, ` +
        `${WISH_ROWS} желаний (${WISH_ROWS / 2} с imageUrl ${IMAGE_URL_LENGTH} символов и store) ` +
        `пачками по ${INSERT_BATCH} и ANALYZE за ${Math.round(insertMs)} мс`,
    );

    // Прогрев вне замера: соединения пула, кэш сессий и планы запросов.
    const created = await request(warmUpOwner, 'POST', '/api/wishes', input('warm-up'));
    expect(created.statusCode).toBe(201);
    const warmId = created.json<Wish>().id;
    expect((await request(warmUpOwner, 'GET', '/api/wishes')).statusCode).toBe(200);
    expect((await request(warmUpOwner, 'GET', `/api/wishes/${warmId}`)).statusCode).toBe(200);
    expect(
      (await request(warmUpOwner, 'PUT', `/api/wishes/${warmId}`, input('warm-up 2'))).statusCode,
    ).toBe(200);
    expect((await request(warmUpOwner, 'DELETE', `/api/wishes/${warmId}`)).statusCode).toBe(204);
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // F3 T073: тело W-2 и W-4 с картинкой 300 символов, магазином и состоянием разбора.
  function input(title: string) {
    return {
      title,
      description: 'Perf description',
      url: 'https://example.test/perf/new?ref=perf',
      price: '1500.50',
      currency: 'EUR',
      imageUrl: imageUrlOf(title.replaceAll(' ', '-')),
      store: 'Perf store',
      parseStatus: 'partial',
    };
  }

  // F3 T073: страница пула отдаёт картинки 300 символов и магазин.
  function expectImages(wishes: Wish[]) {
    const withImage = wishes.filter((item) => item.imageUrl !== null);

    expect(withImage).toHaveLength(wishes.length / 2);
    for (const item of withImage) {
      expect(item.imageUrl).toHaveLength(IMAGE_URL_LENGTH);
      expect(item.store).not.toBeNull();
      expect(item.parseStatus).toBe('success');
    }
  }

  function request(
    owner: PoolOwner,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
  ): Promise<TestResponse> {
    return ctx.app.inject({
      method,
      url,
      headers: {
        cookie: owner.cookie,
        ...(method === 'GET' ? {} : { origin: ctx.config.appUrl }),
      },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  // Все запросы отправляются в одном тике; время каждого считается отдельно.
  async function burst(
    requests: (() => Promise<TestResponse>)[],
  ): Promise<{ samples: Sample[]; responses: TestResponse[] }> {
    const results = await Promise.all(
      requests.map(async (send) => {
        const startedAt = performance.now();
        const response = await send();

        return {
          response,
          sample: { status: response.statusCode, ms: performance.now() - startedAt },
        };
      }),
    );

    return {
      samples: results.map((result) => result.sample),
      responses: results.map((result) => result.response),
    };
  }

  function report(title: string, samples: Sample[]) {
    const result = summary(samples);

    console.info(`T052 ${title}: ${JSON.stringify(result)} мс`);

    return result;
  }

  // Желания пула в порядке W-1, без удалённых: для выбора цели запроса вне замера.
  async function poolIds(owner: PoolOwner): Promise<string[]> {
    const rows = await ctx.db
      .select({ id: wish.id })
      .from(wish)
      .where(
        and(
          eq(wish.familyId, owner.family.id),
          eq(wish.ownerProfileId, owner.user.profileId),
          isNull(wish.deletedAt),
        ),
      )
      .orderBy(desc(wish.createdAt), desc(wish.id));

    return rows.map((row) => row.id);
  }

  it(
    'T052 SC-009, T073 SC-010, N-PERF-01: 50 одновременных W-1 GET /api/wishes, первая страница — все 200 по 50 желаний, половина с imageUrl 300 символов, p95 ≤ 300 мс',
    async () => {
      const { samples, responses } = await burst(
        owners.map((owner) => () => request(owner, 'GET', '/api/wishes')),
      );
      const result = report('W-1 первая страница, 50 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(200));
      for (const response of responses) {
        const page = response.json<WishPoolResponse>();

        expect(page.wishes).toHaveLength(PAGE_SIZE);
        expect(page.nextCursor).not.toBeNull();
        expectImages(page.wishes);
      }
      expect(result.p95).toBeLessThanOrEqual(READ_P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T052 SC-009, T073 SC-010, N-PERF-01, N-PERF-04: 50 одновременных W-1 GET /api/wishes?cursor=, десятая страница — все 200, желания 451…500 пула, половина с imageUrl, p95 ≤ 300 мс',
    async () => {
      // Курсор десятой страницы — обходом девяти страниц через W-1, вне замера.
      const cursors = await Promise.all(
        owners.map(async (owner) => {
          let cursor: string | null = null;

          for (let page = 0; page < PAGES_BEFORE_TENTH; page += 1) {
            const url: string =
              cursor === null ? '/api/wishes' : `/api/wishes?cursor=${encodeURIComponent(cursor)}`;
            const response = await request(owner, 'GET', url);

            expect(response.statusCode).toBe(200);
            cursor = response.json<WishPoolResponse>().nextCursor;
            expect(cursor).not.toBeNull();
          }

          return cursor ?? '';
        }),
      );
      const expected = await Promise.all(
        owners.map(async (owner) =>
          (await poolIds(owner)).slice(
            PAGES_BEFORE_TENTH * PAGE_SIZE,
            (PAGES_BEFORE_TENTH + 1) * PAGE_SIZE,
          ),
        ),
      );

      const { samples, responses } = await burst(
        owners.map(
          (owner, index) => () =>
            request(owner, 'GET', `/api/wishes?cursor=${encodeURIComponent(cursors[index] ?? '')}`),
        ),
      );
      const result = report('W-1 десятая страница, 50 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(200));
      responses.forEach((response, index) => {
        const page = response.json<WishPoolResponse>();

        expect(page.wishes.map((item) => item.id)).toEqual(expected[index]);
        expectImages(page.wishes);
      });
      expect(result.p95).toBeLessThanOrEqual(READ_P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T052 SC-009, T073 SC-010, N-PERF-01: 50 одновременных W-3 GET /api/wishes/:wishId с imageUrl 300 символов — все 200, p95 ≤ 300 мс',
    async () => {
      // Желание из середины пула: не из первой страницы, прогретой W-1; F3 — номер 249, с картинкой.
      const targets = await Promise.all(
        owners.map(async (owner) => (await poolIds(owner))[WISHES_PER_PROFILE / 2] ?? ''),
      );

      const { samples, responses } = await burst(
        owners.map((owner, index) => () => request(owner, 'GET', `/api/wishes/${targets[index]}`)),
      );
      const result = report('W-3 желание, 50 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(200));
      responses.forEach((response, index) => {
        const item = response.json<Wish>();

        expect(item.id).toBe(targets[index]);
        expect(item.imageUrl).toHaveLength(IMAGE_URL_LENGTH);
        expect(item.store).not.toBeNull();
      });
      expect(result.p95).toBeLessThanOrEqual(READ_P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T052 SC-009, T073 SC-010, N-PERF-01: 50 одновременных W-2 POST /api/wishes с imageUrl 300 символов, store и parseStatus — все 201, p95 ≤ 500 мс',
    async () => {
      const { samples, responses } = await burst(
        owners.map(
          (owner, index) => () => request(owner, 'POST', '/api/wishes', input(`Perf new ${index}`)),
        ),
      );
      const result = report('W-2 создание, 50 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(201));
      for (const response of responses) {
        const item = response.json<Wish>();

        expect(item.imageUrl).toHaveLength(IMAGE_URL_LENGTH);
        expect(item.store).toBe('Perf store');
        expect(item.parseStatus).toBe('partial');
      }
      expect(result.p95).toBeLessThanOrEqual(WRITE_P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T052 SC-009, T073 SC-010, N-PERF-01: 50 одновременных W-4 PUT /api/wishes/:wishId с imageUrl 300 символов, store и parseStatus — все 200, p95 ≤ 500 мс',
    async () => {
      const targets = await Promise.all(
        owners.map(async (owner) => (await poolIds(owner))[WISHES_PER_PROFILE / 4] ?? ''),
      );

      const { samples, responses } = await burst(
        owners.map(
          (owner, index) => () =>
            request(owner, 'PUT', `/api/wishes/${targets[index]}`, input(`Perf edit ${index}`)),
        ),
      );
      const result = report('W-4 изменение, 50 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(200));
      for (const response of responses) {
        const item = response.json<Wish>();

        expect(item.imageUrl).toHaveLength(IMAGE_URL_LENGTH);
        expect(item.store).toBe('Perf store');
        expect(item.parseStatus).toBe('partial');
      }
      expect(result.p95).toBeLessThanOrEqual(WRITE_P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T052 SC-009, N-PERF-01: 50 одновременных W-5 DELETE /api/wishes/:wishId — все 204, p95 ≤ 500 мс',
    async () => {
      const targets = await Promise.all(
        owners.map(async (owner) => (await poolIds(owner))[(WISHES_PER_PROFILE * 3) / 4] ?? ''),
      );

      const { samples } = await burst(
        owners.map(
          (owner, index) => () => request(owner, 'DELETE', `/api/wishes/${targets[index]}`),
        ),
      );
      const result = report('W-5 удаление, 50 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(204));
      expect(result.p95).toBeLessThanOrEqual(WRITE_P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );
});

// F4 T077. Источник: specs/003-wishlists/tasks.md T077; research.md R-21; spec.md SC-009;
// docs/nfr.md раздел 1, N-PERF-01 (чтение p95 ≤ 300 мс, запись ≤ 500 мс), N-PERF-04. Масштаб,
// утверждённый человеком 2026-12-06: 300 профилей × (500 желаний, 10 вишлистов по 50 желаний,
// 10 событий); у одного профиля 50 вишлистов и вишлист из 500 желаний. Итого 150 000 строк `wish`,
// 3 040 вишлистов, 150 000 строк `wishlist_item`, 3 000 событий. Профили — фабриками; прочее —
// пачками многострочных INSERT вне замера, затем `ANALYZE`. Методика — как у T052: 50 одновременных
// запросов через `app.inject`, по одному на профиль; p95 — метод ближайшего ранга. Цели каждого
// замера выбираются вне замера и не пересекаются с целями других замеров: порядок тестов не важен.

const LIST_FAMILIES = 10;
const LIST_PROFILES_PER_FAMILY = 30;
const LIST_WISHES_PER_PROFILE = 500;
const WISHLISTS_PER_PROFILE = 10;
const ITEMS_PER_WISHLIST = 50;
const EVENTS_PER_PROFILE = 10;
const LIST_INSERT_BATCH = 2000;
// Десятая страница: девять страниц перед ней.
const LIST_PAGES_BEFORE_TENTH = 9;
const LIST_BASE_MS = Date.parse('2026-02-01T00:00:00.000Z');
// Фиктивный пароль только для тестов (C14).
const LIST_PASSWORD = 'perf-list-password-0001';
// Индексы вишлистов и событий профиля: у каждого замера свои цели.
const READ_LIST = 0;
const UPDATE_LIST = 1;
const REMOVE_ITEM_LIST = 2;
const DELETE_LIST = 3;
const ADD_TARGET_LIST = 4;
const ADD_SOURCE_LIST = 5;
const READ_EVENT = 0;
const UPDATE_EVENT = 1;
const DELETE_EVENT = 2;

type ListOwner = {
  family: TestFamily;
  user: TestUser;
  cookie: string;
  // Вишлисты по индексу; желания вишлиста по порядку добавления; события по индексу.
  wishlists: string[];
  items: string[][];
  events: string[];
};

type ListLayout = Omit<ListOwner, 'cookie' | 'user' | 'family'>;

type ListScale = {
  families: { family: TestFamily; users: TestUser[] }[];
  // Профиль с 50 вишлистами; его первый вишлист — 500 желаний.
  heavyUser: TestUser;
  layout: Map<string, ListLayout>;
};

// Заполнение замера F4 R-21 (масштаб — комментарий T077 выше): профили — фабриками, прочее —
// пачками многострочных INSERT, затем `ANALYZE`. Общее для T077 и F5 T069.
async function seedListScale(ctx: TestApp, tag: string): Promise<ListScale> {
  const startedAt = performance.now();
  const families: { family: TestFamily; users: TestUser[] }[] = [];

  for (let index = 0; index < LIST_FAMILIES; index += 1) {
    const { family, admin } = await createFamily(ctx, { admin: { password: LIST_PASSWORD } });
    const users = [admin];

    for (let seat = 1; seat < LIST_PROFILES_PER_FAMILY; seat += 1) {
      users.push(await addMember(ctx, family, { password: LIST_PASSWORD }));
    }
    families.push({ family, users });
  }
  const profilesMs = performance.now() - startedAt;

  const heavyUser = families[0]?.users[LIST_PROFILES_PER_FAMILY - 1];
  if (!heavyUser) throw new Error(`${tag}: нет профиля с 50 вишлистами`);

  const wishRows: (typeof wish.$inferInsert)[] = [];
  const wishlistRows: (typeof wishlist.$inferInsert)[] = [];
  const itemRows: (typeof wishlistItem.$inferInsert)[] = [];
  const eventRows: (typeof event.$inferInsert)[] = [];
  const layout = new Map<string, ListLayout>();

  for (const { family, users } of families) {
    for (const user of users) {
      const isHeavy = user === heavyUser;
      const wishIds = Array.from({ length: LIST_WISHES_PER_PROFILE }, () => randomUUID());
      const events = Array.from({ length: EVENTS_PER_PROFILE }, () => randomUUID());
      const wishlistCount = isHeavy ? WISHLIST_LIMIT : WISHLISTS_PER_PROFILE;
      const wishlists = Array.from({ length: wishlistCount }, () => randomUUID());
      // Обычный профиль: вишлист i — желания 50·i…50·i+49. Профиль с 50 вишлистами: все 500
      // желаний в первом вишлисте, остальные пусты.
      const items = wishlists.map((_, index) =>
        isHeavy
          ? index === 0
            ? wishIds
            : []
          : wishIds.slice(index * ITEMS_PER_WISHLIST, (index + 1) * ITEMS_PER_WISHLIST),
      );

      wishIds.forEach((id, index) => {
        wishRows.push({ id, ...wishRow(family, user.profileId, index) });
      });
      events.forEach((id, index) => {
        eventRows.push({
          id,
          familyId: family.id,
          profileId: user.profileId,
          type: index % 3 === 0 ? 'birthday' : index % 3 === 1 ? 'anniversary' : 'custom',
          title: `Perf event ${index}`,
          date: `2099-${String((index % 12) + 1).padStart(2, '0')}-15`,
          yearly: index % 3 !== 2,
          createdAt: new Date(LIST_BASE_MS + index * 60_000),
        });
      });
      wishlists.forEach((id, index) => {
        wishlistRows.push({
          id,
          familyId: family.id,
          ownerProfileId: user.profileId,
          title: `Perf wishlist ${index}`,
          // Вишлист i привязан к событию i: L-1 и L-3 читают событие.
          eventId: events[index % EVENTS_PER_PROFILE] ?? null,
          createdAt: new Date(LIST_BASE_MS + index * 60_000),
        });
        (items[index] ?? []).forEach((wishId, position) => {
          itemRows.push({ wishlistId: id, wishId, familyId: family.id, position: position + 1 });
        });
      });
      layout.set(user.profileId, { wishlists, items, events });
    }
  }

  const insertStartedAt = performance.now();
  await insertInBatches(wishRows, (batch) => ctx.db.insert(wish).values(batch));
  await insertInBatches(eventRows, (batch) => ctx.db.insert(event).values(batch));
  await insertInBatches(wishlistRows, (batch) => ctx.db.insert(wishlist).values(batch));
  await insertInBatches(itemRows, (batch) => ctx.db.insert(wishlistItem).values(batch));
  await ctx.db.execute(sql`ANALYZE wish`);
  await ctx.db.execute(sql`ANALYZE event`);
  await ctx.db.execute(sql`ANALYZE wishlist`);
  await ctx.db.execute(sql`ANALYZE wishlist_item`);
  const insertMs = performance.now() - insertStartedAt;

  const [items] = await ctx.db.select({ value: count() }).from(wishlistItem);
  const [lists] = await ctx.db.select({ value: count() }).from(wishlist);
  const [events] = await ctx.db.select({ value: count() }).from(event);

  expect(items?.value).toBe(LIST_FAMILIES * LIST_PROFILES_PER_FAMILY * LIST_WISHES_PER_PROFILE);
  expect(lists?.value).toBe(
    (LIST_FAMILIES * LIST_PROFILES_PER_FAMILY - 1) * WISHLISTS_PER_PROFILE + WISHLIST_LIMIT,
  );
  expect(events?.value).toBe(LIST_FAMILIES * LIST_PROFILES_PER_FAMILY * EVENTS_PER_PROFILE);

  console.info(
    `${tag} заполнение: ${LIST_FAMILIES * LIST_PROFILES_PER_FAMILY} профилей за ${Math.round(profilesMs)} мс; ` +
      `${wishRows.length} желаний, ${wishlistRows.length} вишлистов, ${itemRows.length} строк состава, ` +
      `${eventRows.length} событий пачками по ${LIST_INSERT_BATCH} и ANALYZE за ${Math.round(insertMs)} мс`,
  );

  return { families, heavyUser, layout };
}

async function insertInBatches<T>(
  rows: T[],
  insert: (batch: T[]) => Promise<unknown>,
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += LIST_INSERT_BATCH) {
    await insert(rows.slice(offset, offset + LIST_INSERT_BATCH));
  }
}

async function listOwnerOf(
  ctx: TestApp,
  scale: ListScale,
  family: TestFamily,
  user: TestUser,
): Promise<ListOwner> {
  const data = scale.layout.get(user.profileId);
  if (!data) throw new Error('нет данных профиля');

  return { family, user, cookie: await sessionCookie(ctx, user), ...data };
}

describe('F4 T077 время ответа вишлистов L-1…L-10 и событий EV-1…EV-5 (R-21, SC-009; N-PERF-01, N-PERF-04)', () => {
  let ctx: TestApp;
  const owners: ListOwner[] = [];
  let heavy: ListOwner;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);

    const scale = await seedListScale(ctx, 'T077');
    const { families, heavyUser } = scale;
    const owner = (family: TestFamily, user: TestUser) => listOwnerOf(ctx, scale, family, user);
    // По CONCURRENT / LIST_FAMILIES профилей из каждой семьи; профиль с 50 вишлистами — отдельно.
    const perFamily = CONCURRENT / LIST_FAMILIES;

    for (const { family, users } of families) {
      for (const user of users.slice(0, perFamily)) owners.push(await owner(family, user));
    }
    const firstFamily = families[0];
    if (!firstFamily) throw new Error('T077: нет семьи');
    heavy = await owner(firstFamily.family, heavyUser);

    // Прогрев вне замера: соединения пула, кэш сессий и планы запросов — профилем вне замеров.
    const spareUser = firstFamily.users[perFamily];
    if (!spareUser) throw new Error('T077: нет профиля для прогрева');
    const spare = await owner(firstFamily.family, spareUser);
    const warm = async (
      method: 'GET' | 'POST' | 'PUT' | 'DELETE',
      url: string,
      status: number,
      payload?: object,
    ) => {
      expect((await request(spare, method, url, payload)).statusCode).toBe(status);
    };
    const spareList = spare.wishlists[WISHLISTS_PER_PROFILE - 1] ?? '';
    const spareItem = spare.items[WISHLISTS_PER_PROFILE - 1]?.[0] ?? '';
    const spareEvent = spare.events[EVENTS_PER_PROFILE - 1] ?? '';
    await warm('GET', '/api/wishlists', 200);
    await warm('GET', `/api/wishlists/${spareList}`, 200);
    await warm('GET', `/api/wishlists/${spareList}/wishes`, 200);
    await warm('GET', `/api/wishlists/${spareList}/pool`, 200);
    await warm('GET', `/api/wishes/${spareItem}/wishlists`, 200);
    await warm('GET', '/api/events', 200);
    await warm('GET', `/api/events/${spareEvent}`, 200);
    await warm('PUT', `/api/events/${spareEvent}`, 200, eventInput('warm-up'));
    await warm('PUT', `/api/wishlists/${spareList}`, 200, {
      title: 'warm-up',
      eventId: spareEvent,
    });
    await warm('DELETE', `/api/wishlists/${spareList}/wishes/${spareItem}`, 204);
    await warm('POST', `/api/wishlists/${spareList}/wishes`, 204, { wishIds: [spareItem] });
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function eventInput(title: string) {
    return { type: 'custom', title, date: '2099-12-31', yearly: false };
  }

  function request(
    owner: ListOwner,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
  ): Promise<TestResponse> {
    return ctx.app.inject({
      method,
      url,
      headers: {
        cookie: owner.cookie,
        ...(method === 'GET' ? {} : { origin: ctx.config.appUrl }),
      },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  async function burst(
    requests: (() => Promise<TestResponse>)[],
  ): Promise<{ samples: Sample[]; responses: TestResponse[] }> {
    const results = await Promise.all(
      requests.map(async (send) => {
        const startedAt = performance.now();
        const response = await send();

        return {
          response,
          sample: { status: response.statusCode, ms: performance.now() - startedAt },
        };
      }),
    );

    return {
      samples: results.map((result) => result.sample),
      responses: results.map((result) => result.response),
    };
  }

  // Замер: 50 одновременных запросов, все со статусом `status`, p95 ≤ `limit`.
  async function measure(
    title: string,
    requests: (() => Promise<TestResponse>)[],
    status: number,
    limit: number,
  ): Promise<TestResponse[]> {
    expect(requests).toHaveLength(CONCURRENT);
    const { samples, responses } = await burst(requests);
    const result = summary(samples);

    // Числа замера — в вывод прогона для `docs/process-log.md`. Данных пользователей нет.
    console.info(`T077 ${title}: ${JSON.stringify(result)} мс (порог p95 ${limit})`);
    expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(status));
    expect(result.p95).toBeLessThanOrEqual(limit);

    return responses;
  }

  // Курсор десятой страницы — обходом девяти страниц, вне замера.
  async function tenthCursor(owner: ListOwner, path: string): Promise<string> {
    let cursor: string | null = null;

    for (let page = 0; page < LIST_PAGES_BEFORE_TENTH; page += 1) {
      const url: string = cursor === null ? path : `${path}?cursor=${encodeURIComponent(cursor)}`;
      const response = await request(owner, 'GET', url);

      expect(response.statusCode).toBe(200);
      cursor = response.json<{ nextCursor: string | null }>().nextCursor;
      expect(cursor).not.toBeNull();
    }

    return cursor ?? '';
  }

  const list = (owner: ListOwner, index: number) => owner.wishlists[index] ?? '';
  const eventOf = (owner: ListOwner, index: number) => owner.events[index] ?? '';

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных L-1 GET /api/wishlists (49 профилей по 10 вишлистов и профиль с 50) — все 200, p95 ≤ 300 мс',
    async () => {
      const readers = [heavy, ...owners.slice(1)];
      const responses = await measure(
        'L-1 список вишлистов',
        readers.map((owner) => () => request(owner, 'GET', '/api/wishlists')),
        200,
        READ_P95_LIMIT_MS,
      );

      responses.forEach((response, index) => {
        expect(response.json<WishlistsResponse>().wishlists).toHaveLength(
          readers[index] === heavy ? WISHLIST_LIMIT : WISHLISTS_PER_PROFILE,
        );
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных L-3 GET /api/wishlists/:wishlistId — все 200 с событием, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'L-3 вишлист',
        owners.map(
          (owner) => () => request(owner, 'GET', `/api/wishlists/${list(owner, READ_LIST)}`),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) expect(response.json<Wishlist>().event).not.toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных L-6 GET /api/wishlists/:wishlistId/wishes, первая страница — все 200 по 50 желаний, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'L-6 первая страница',
        owners.map(
          (owner) => () => request(owner, 'GET', `/api/wishlists/${list(owner, READ_LIST)}/wishes`),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<WishlistWishesResponse>().wishes).toHaveLength(ITEMS_PER_WISHLIST);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-04: 50 одновременных L-6 ?cursor=, десятая страница вишлиста из 500 желаний — все 200, желания 451…500, p95 ≤ 300 мс',
    async () => {
      const path = `/api/wishlists/${list(heavy, 0)}/wishes`;
      const cursor = await tenthCursor(heavy, path);
      const expected = (heavy.items[0] ?? []).slice(
        LIST_PAGES_BEFORE_TENTH * WISHLIST_WISHES_PAGE_SIZE,
      );

      const responses = await measure(
        'L-6 десятая страница',
        Array.from(
          { length: CONCURRENT },
          () => () => request(heavy, 'GET', `${path}?cursor=${encodeURIComponent(cursor)}`),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        const page = response.json<WishlistWishesResponse>();

        expect(page.wishes.map((item) => item.id)).toEqual(expected);
        expect(page.nextCursor).toBeNull();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных L-9 GET /api/wishlists/:wishlistId/pool, первая страница пула из 500 — все 200, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'L-9 первая страница',
        owners.map(
          (owner) => () => request(owner, 'GET', `/api/wishlists/${list(owner, READ_LIST)}/pool`),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        const page = response.json<WishlistPoolResponse>();

        expect(page.wishes).toHaveLength(PAGE_SIZE);
        expect(page.nextCursor).not.toBeNull();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-04: 50 одновременных L-9 ?cursor=, десятая страница пула — все 200, p95 ≤ 300 мс',
    async () => {
      const cursors = await Promise.all(
        owners.map((owner) => tenthCursor(owner, `/api/wishlists/${list(owner, READ_LIST)}/pool`)),
      );

      const responses = await measure(
        'L-9 десятая страница',
        owners.map(
          (owner, index) => () =>
            request(
              owner,
              'GET',
              `/api/wishlists/${list(owner, READ_LIST)}/pool?cursor=${encodeURIComponent(cursors[index] ?? '')}`,
            ),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<WishlistPoolResponse>().wishes).toHaveLength(PAGE_SIZE);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных L-10 GET /api/wishes/:wishId/wishlists — все 200, p95 ≤ 300 мс',
    async () => {
      const targets = owners.map((owner) => owner.items[READ_LIST]?.[0] ?? '');
      const responses = await measure(
        'L-10 вишлисты желания',
        owners.map(
          (owner, index) => () => request(owner, 'GET', `/api/wishes/${targets[index]}/wishlists`),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      responses.forEach((response, index) => {
        expect(response.json<WishWishlistsResponse>().wishlistIds).toEqual([
          list(owners[index] as ListOwner, READ_LIST),
        ]);
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных EV-1 GET /api/events — все 200 по 10 событий, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'EV-1 список событий',
        owners.map((owner) => () => request(owner, 'GET', '/api/events')),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<EventsResponse>().events.length).toBeGreaterThanOrEqual(
          EVENTS_PER_PROFILE - 1,
        );
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных EV-3 GET /api/events/:eventId — все 200, p95 ≤ 300 мс',
    async () => {
      await measure(
        'EV-3 событие',
        owners.map(
          (owner) => () => request(owner, 'GET', `/api/events/${eventOf(owner, READ_EVENT)}`),
        ),
        200,
        READ_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных L-2 POST /api/wishlists с eventId — все 201, p95 ≤ 500 мс',
    async () => {
      await measure(
        'L-2 создание вишлиста',
        owners.map(
          (owner, index) => () =>
            request(owner, 'POST', '/api/wishlists', {
              title: `Perf new ${index}`,
              eventId: eventOf(owner, READ_EVENT),
            }),
        ),
        201,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных L-4 PUT /api/wishlists/:wishlistId — все 200, p95 ≤ 500 мс',
    async () => {
      await measure(
        'L-4 изменение вишлиста',
        owners.map(
          (owner, index) => () =>
            request(owner, 'PUT', `/api/wishlists/${list(owner, UPDATE_LIST)}`, {
              title: `Perf edit ${index}`,
              eventId: eventOf(owner, READ_EVENT),
            }),
        ),
        200,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных L-5 DELETE /api/wishlists/:wishlistId (50 желаний в составе) — все 204, p95 ≤ 500 мс',
    async () => {
      await measure(
        'L-5 удаление вишлиста',
        owners.map(
          (owner) => () => request(owner, 'DELETE', `/api/wishlists/${list(owner, DELETE_LIST)}`),
        ),
        204,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных L-7 POST /api/wishlists/:wishlistId/wishes по 50 желаний — все 204, p95 ≤ 500 мс',
    async () => {
      await measure(
        'L-7 добавление 50 желаний',
        owners.map(
          (owner) => () =>
            request(owner, 'POST', `/api/wishlists/${list(owner, ADD_TARGET_LIST)}/wishes`, {
              wishIds: owner.items[ADD_SOURCE_LIST] ?? [],
            }),
        ),
        204,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных L-8 DELETE /api/wishlists/:wishlistId/wishes/:wishId — все 204, p95 ≤ 500 мс',
    async () => {
      await measure(
        'L-8 исключение желания',
        owners.map(
          (owner) => () =>
            request(
              owner,
              'DELETE',
              `/api/wishlists/${list(owner, REMOVE_ITEM_LIST)}/wishes/${owner.items[REMOVE_ITEM_LIST]?.[25] ?? ''}`,
            ),
        ),
        204,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных EV-2 POST /api/events — все 201, p95 ≤ 500 мс',
    async () => {
      await measure(
        'EV-2 создание события',
        owners.map(
          (owner, index) => () =>
            request(owner, 'POST', '/api/events', eventInput(`Perf new ${index}`)),
        ),
        201,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных EV-4 PUT /api/events/:eventId — все 200, p95 ≤ 500 мс',
    async () => {
      await measure(
        'EV-4 изменение события',
        owners.map(
          (owner, index) => () =>
            request(
              owner,
              'PUT',
              `/api/events/${eventOf(owner, UPDATE_EVENT)}`,
              eventInput(`Perf edit ${index}`),
            ),
        ),
        200,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T077 SC-009, N-PERF-01: 50 одновременных EV-5 DELETE /api/events/:eventId (событие привязано к вишлисту) — все 204, p95 ≤ 500 мс',
    async () => {
      await measure(
        'EV-5 удаление события',
        owners.map(
          (owner) => () => request(owner, 'DELETE', `/api/events/${eventOf(owner, DELETE_EVENT)}`),
        ),
        204,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );
});

// F5 T069. Источник: specs/006-wishlist-access/tasks.md T069; research.md R-23; spec.md SC-012;
// docs/nfr.md N-PERF-01 (чтение p95 ≤ 300 мс, запись ≤ 500 мс), N-PERF-04. Данные — заполнение
// T077 (F4 R-21) плюс:
// - каждый вишлист открыт 5 участникам своей семьи: 3 040 × 5 = 15 200 строк `wishlist_share`
//   (R-23 — 15 000 по 3 000 вишлистам; 40 вишлистов профиля с 50 вишлистами сверх);
// - у каждого вишлиста 1 активная и 2 отозванные ссылки: 9 120 строк `share_link`;
// - профилю-получателю открыто 120 вишлистов его семьи, среди них вишлист из 500 желаний; у этого
//   вишлиста активная ссылка с известным тестом токеном (G-1).
// Заполнение — пачками INSERT вне замера, затем `ANALYZE`. Методика — T077: 50 одновременных
// запросов через `app.inject`; p95 — метод ближайшего ранга. G-1 — каждый запрос со своего
// адреса клиента: лимит 60 / мин на адрес (R-13). L-14 — 50 разных владельцев по одному запросу:
// лимит 30 / час на пользователя. Цели замеров не пересекаются: порядок тестов не важен.

const SHARES_PER_WISHLIST = 5;
const REVOKED_LINKS_PER_WISHLIST = 2;
const READER_SHARED = 120;
const SHARE_BASE_MS = Date.parse('2026-03-01T00:00:00.000Z');
// Индексы вишлистов профиля: у каждого замера F5 свои цели; 0 — чтение, как T077.
const SHARE_LIST = 6;
const UNSHARE_LIST = 7;
const LINK_ISSUE_LIST = 8;
const LINK_REVOKE_LIST = 9;
// Третья страница SH-1: две страницы перед ней.
const SHARED_PAGES_BEFORE_THIRD = 2;

type ShareOwner = ListOwner & {
  // Получатели вишлиста по индексу вишлиста.
  recipients: string[][];
};

describe('F5 T069 время ответа доступа L-11…L-15, «Открытые мне» SH-1, SH-2, гостевого просмотра G-1 и L-1 с isOpen (R-23, SC-012; N-PERF-01, N-PERF-04)', () => {
  let ctx: TestApp;
  const owners: ShareOwner[] = [];
  let reader: ListOwner;
  let heavyList: string;
  let heavyItems: string[];
  let guestToken: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);

    const scale = await seedListScale(ctx, 'T069');
    const { families, heavyUser } = scale;
    const perFamily = CONCURRENT / LIST_FAMILIES;
    const firstFamily = families[0];
    // Профиль-получатель: вне замеряемых владельцев и профиля прогрева.
    const readerUser = firstFamily?.users[perFamily + 1];
    const spareUser = firstFamily?.users[perFamily];
    if (!firstFamily || !readerUser || !spareUser) throw new Error('T069: нет профилей');

    const startedAt = performance.now();
    const shareRows: (typeof wishlistShare.$inferInsert)[] = [];
    const linkRows: (typeof shareLink.$inferInsert)[] = [];
    const recipientsOf = new Map<string, string[]>();
    let readerShared = 0;
    let sequence = 0;
    const nextTime = () => {
      sequence += 1;
      return new Date(SHARE_BASE_MS + sequence * 1000);
    };

    for (const [familyIndex, { family, users }] of families.entries()) {
      // Вишлист из 500 желаний — первым: он ДОЛЖЕН попасть в 120 вишлистов получателя.
      const ordered = [...users].sort((left, right) =>
        left === heavyUser ? -1 : right === heavyUser ? 1 : 0,
      );

      for (const user of ordered) {
        const data = scale.layout.get(user.profileId);
        if (!data) throw new Error('T069: нет данных профиля');
        const seat = users.indexOf(user);
        const candidates = users.filter(
          (other) => other !== user && (familyIndex !== 0 || other !== readerUser),
        );

        data.wishlists.forEach((wishlistId, index) => {
          const recipients = Array.from(
            { length: SHARES_PER_WISHLIST },
            (_, offset) =>
              candidates[(seat * 7 + index + offset) % candidates.length]?.profileId ?? '',
          );
          // Получателю — первые 120 вишлистов семьи, кроме своих; пятый получатель заменяется.
          if (familyIndex === 0 && user !== readerUser && readerShared < READER_SHARED) {
            recipients[SHARES_PER_WISHLIST - 1] = readerUser.profileId;
            readerShared += 1;
          }
          recipientsOf.set(wishlistId, recipients);
          for (const profileId of recipients) {
            shareRows.push({
              wishlistId,
              recipientProfileId: profileId,
              familyId: family.id,
              createdAt: nextTime(),
            });
          }

          for (let revoked = 0; revoked < REVOKED_LINKS_PER_WISHLIST; revoked += 1) {
            const createdAt = nextTime();
            linkRows.push({
              wishlistId,
              familyId: family.id,
              tokenHash: hashToken(generateToken()),
              createdAt,
              revokedAt: new Date(createdAt.getTime() + 60_000),
            });
          }
          const token = generateToken();
          if (user === heavyUser && index === 0) guestToken = token;
          linkRows.push({
            wishlistId,
            familyId: family.id,
            tokenHash: hashToken(token),
            createdAt: nextTime(),
          });
        });
      }
    }

    await insertInBatches(shareRows, (batch) => ctx.db.insert(wishlistShare).values(batch));
    await insertInBatches(linkRows, (batch) => ctx.db.insert(shareLink).values(batch));
    await ctx.db.execute(sql`ANALYZE wishlist_share`);
    await ctx.db.execute(sql`ANALYZE share_link`);
    const insertMs = performance.now() - startedAt;

    const [shares] = await ctx.db.select({ value: count() }).from(wishlistShare);
    const [links] = await ctx.db.select({ value: count() }).from(shareLink);
    const [readerRows] = await ctx.db
      .select({ value: count() })
      .from(wishlistShare)
      .where(eq(wishlistShare.recipientProfileId, readerUser.profileId));
    const wishlistTotal =
      (LIST_FAMILIES * LIST_PROFILES_PER_FAMILY - 1) * WISHLISTS_PER_PROFILE + WISHLIST_LIMIT;

    expect(shares?.value).toBe(wishlistTotal * SHARES_PER_WISHLIST);
    expect(links?.value).toBe(wishlistTotal * (REVOKED_LINKS_PER_WISHLIST + 1));
    expect(readerRows?.value).toBe(READER_SHARED);

    console.info(
      `T069 заполнение F5: ${shareRows.length} строк wishlist_share, ${linkRows.length} строк share_link ` +
        `(${wishlistTotal} активных), получателю открыто ${READER_SHARED} вишлистов; ` +
        `пачками по ${LIST_INSERT_BATCH} и ANALYZE за ${Math.round(insertMs)} мс`,
    );

    const owner = async (family: TestFamily, user: TestUser): Promise<ShareOwner> => {
      const base = await listOwnerOf(ctx, scale, family, user);
      return {
        ...base,
        recipients: base.wishlists.map((id) => recipientsOf.get(id) ?? []),
      };
    };
    for (const { family, users } of families) {
      for (const user of users.slice(0, perFamily)) owners.push(await owner(family, user));
    }
    reader = await listOwnerOf(ctx, scale, firstFamily.family, readerUser);
    const heavyData = scale.layout.get(heavyUser.profileId);
    heavyList = heavyData?.wishlists[0] ?? '';
    heavyItems = heavyData?.items[0] ?? [];
    expect(recipientsOf.get(heavyList)).toContain(readerUser.profileId);

    // Прогрев вне замера — профилем вне замеров, получателем и одним запросом G-1.
    const spare = await owner(firstFamily.family, spareUser);
    const warm = async (
      who: ListOwner,
      method: 'GET' | 'POST' | 'DELETE',
      url: string,
      status: number,
      payload?: object,
    ) => {
      expect((await request(who, method, url, payload)).statusCode).toBe(status);
    };
    const spareList = (index: number) => `/api/wishlists/${spare.wishlists[index] ?? ''}`;
    await warm(spare, 'GET', '/api/wishlists', 200);
    await warm(spare, 'GET', `${spareList(READ_LIST)}/access`, 200);
    await warm(spare, 'POST', `${spareList(SHARE_LIST)}/shares`, 204, {
      profileIds: [freeProfiles(firstFamily.users, spare, SHARE_LIST, 1)[0]],
    });
    await warm(
      spare,
      'DELETE',
      `${spareList(UNSHARE_LIST)}/shares/${spare.recipients[UNSHARE_LIST]?.[0] ?? ''}`,
      204,
    );
    await warm(spare, 'POST', `${spareList(LINK_ISSUE_LIST)}/link`, 201);
    await warm(spare, 'DELETE', `${spareList(LINK_REVOKE_LIST)}/link`, 204);
    await warm(reader, 'GET', '/api/shared-wishlists', 200);
    await warm(reader, 'GET', `/api/shared-wishlists/${heavyList}`, 200);
    expect((await guest()).statusCode).toBe(200);

    familyUsers = new Map(families.map(({ family, users }) => [family.id, users]));
  }, SEED_TIMEOUT_MS);

  let familyUsers: Map<string, TestUser[]>;

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Профили семьи без доступа к вишлисту `index` владельца, кроме самого владельца.
  function freeProfiles(users: TestUser[], owner: ShareOwner, index: number, total: number) {
    const taken = new Set([owner.user.profileId, ...(owner.recipients[index] ?? [])]);
    const free = users.map((user) => user.profileId).filter((id) => !taken.has(id));

    expect(free.length).toBeGreaterThanOrEqual(total);

    return free.slice(0, total);
  }

  function request(
    who: ListOwner,
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    payload?: object,
  ): Promise<TestResponse> {
    return ctx.app.inject({
      method,
      url,
      headers: {
        cookie: who.cookie,
        ...(method === 'GET' ? {} : { origin: ctx.config.appUrl }),
      },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  // G-1 без сессии, токен — в `Authorization`; адрес клиента — новый на каждый запрос.
  function guest(cursor?: string): Promise<TestResponse> {
    return ctx.app.inject({
      method: 'GET',
      url:
        cursor === undefined
          ? '/api/public/wishlist'
          : `/api/public/wishlist?cursor=${encodeURIComponent(cursor)}`,
      headers: { authorization: `Bearer ${guestToken}` },
      remoteAddress: nextIp(),
    });
  }

  async function measure(
    title: string,
    requests: (() => Promise<TestResponse>)[],
    status: number,
    limit: number,
  ): Promise<TestResponse[]> {
    expect(requests).toHaveLength(CONCURRENT);
    const results = await Promise.all(
      requests.map(async (send) => {
        const startedAt = performance.now();
        const response = await send();

        return {
          response,
          sample: { status: response.statusCode, ms: performance.now() - startedAt },
        };
      }),
    );
    const samples = results.map((result) => result.sample);
    const result = summary(samples);

    // Числа замера — в вывод прогона для `docs/process-log.md`. Данных пользователей нет.
    console.info(`T069 ${title}: ${JSON.stringify(result)} мс (порог p95 ${limit})`);
    expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(status));
    expect(result.p95).toBeLessThanOrEqual(limit);

    return results.map((item) => item.response);
  }

  // Курсор страницы `pages + 1` — обходом `pages` страниц, вне замера.
  async function cursorAfter(
    pages: number,
    load: (cursor: string | null) => Promise<TestResponse>,
  ): Promise<string> {
    let cursor: string | null = null;

    for (let page = 0; page < pages; page += 1) {
      const response = await load(cursor);

      expect(response.statusCode).toBe(200);
      cursor = response.json<{ nextCursor: string | null }>().nextCursor;
      expect(cursor).not.toBeNull();
    }

    return cursor ?? '';
  }

  const listPath = (owner: ListOwner, index: number) =>
    `/api/wishlists/${owner.wishlists[index] ?? ''}`;
  const sharedPath = () => `/api/shared-wishlists/${heavyList}`;
  const withCursor = (path: string, cursor: string | null) =>
    cursor === null ? path : `${path}?cursor=${encodeURIComponent(cursor)}`;

  it(
    'F5 T069 SC-012, N-PERF-01: 50 одновременных SH-1 GET /api/shared-wishlists, первая страница (получатель 120 вишлистов и 49 участников) — все 200, p95 ≤ 300 мс',
    async () => {
      const readers: ListOwner[] = [reader, ...owners.slice(1)];
      const responses = await measure(
        'SH-1 первая страница',
        readers.map((who) => () => request(who, 'GET', '/api/shared-wishlists')),
        200,
        READ_P95_LIMIT_MS,
      );

      responses.forEach((response, index) => {
        const page = response.json<SharedWishlistsResponse>();

        if (readers[index] === reader) {
          expect(page.wishlists).toHaveLength(SHARED_WISHLISTS_PAGE_SIZE);
          expect(page.nextCursor).not.toBeNull();
        } else {
          expect(page.wishlists.length).toBeGreaterThan(0);
        }
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-04: 50 одновременных SH-1 ?cursor=, третья страница из 120 вишлистов — все 200 по 20, p95 ≤ 300 мс',
    async () => {
      const cursor = await cursorAfter(SHARED_PAGES_BEFORE_THIRD, (after) =>
        request(reader, 'GET', withCursor('/api/shared-wishlists', after)),
      );
      const responses = await measure(
        'SH-1 третья страница',
        Array.from(
          { length: CONCURRENT },
          () => () => request(reader, 'GET', withCursor('/api/shared-wishlists', cursor)),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        const page = response.json<SharedWishlistsResponse>();

        expect(page.wishlists).toHaveLength(
          READER_SHARED - SHARED_PAGES_BEFORE_THIRD * SHARED_WISHLISTS_PAGE_SIZE,
        );
        expect(page.nextCursor).toBeNull();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-01: 50 одновременных SH-2 GET /api/shared-wishlists/:wishlistId, первая страница вишлиста из 500 — все 200 по 50 желаний, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'SH-2 первая страница',
        Array.from({ length: CONCURRENT }, () => () => request(reader, 'GET', sharedPath())),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        const page = response.json<SharedWishlistPage>();

        expect(page.wishes.map((item) => item.id)).toEqual(
          heavyItems.slice(0, WISHLIST_WISHES_PAGE_SIZE),
        );
        expect(page.nextCursor).not.toBeNull();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-04: 50 одновременных SH-2 ?cursor=, десятая страница — все 200, желания 451…500, p95 ≤ 300 мс',
    async () => {
      const cursor = await cursorAfter(LIST_PAGES_BEFORE_TENTH, (after) =>
        request(reader, 'GET', withCursor(sharedPath(), after)),
      );
      const responses = await measure(
        'SH-2 десятая страница',
        Array.from(
          { length: CONCURRENT },
          () => () => request(reader, 'GET', withCursor(sharedPath(), cursor)),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        const page = response.json<SharedWishlistPage>();

        expect(page.wishes.map((item) => item.id)).toEqual(
          heavyItems.slice(LIST_PAGES_BEFORE_TENTH * WISHLIST_WISHES_PAGE_SIZE),
        );
        expect(page.nextCursor).toBeNull();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-01: 50 одновременных G-1 GET /api/public/wishlist, первая страница вишлиста из 500, разные адреса клиента — все 200, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'G-1 первая страница',
        Array.from({ length: CONCURRENT }, () => () => guest()),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<SharedWishlistPage>().wishes.map((item) => item.id)).toEqual(
          heavyItems.slice(0, WISHLIST_WISHES_PAGE_SIZE),
        );
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-04: 50 одновременных G-1 ?cursor=, десятая страница, разные адреса клиента — все 200, желания 451…500, p95 ≤ 300 мс',
    async () => {
      const cursor = await cursorAfter(LIST_PAGES_BEFORE_TENTH, (after) =>
        guest(after ?? undefined),
      );
      const responses = await measure(
        'G-1 десятая страница',
        Array.from({ length: CONCURRENT }, () => () => guest(cursor)),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        const page = response.json<SharedWishlistPage>();

        expect(page.wishes.map((item) => item.id)).toEqual(
          heavyItems.slice(LIST_PAGES_BEFORE_TENTH * WISHLIST_WISHES_PAGE_SIZE),
        );
        expect(page.nextCursor).toBeNull();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-01: 50 одновременных L-1 GET /api/wishlists с isOpen (все вишлисты открыты) — все 200, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'L-1 с isOpen',
        owners.map((owner) => () => request(owner, 'GET', '/api/wishlists')),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        const lists = response.json<{ wishlists: Wishlist[] }>().wishlists;

        expect(lists).toHaveLength(WISHLISTS_PER_PROFILE);
        expect(lists.every((item) => item.isOpen)).toBe(true);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-01: 50 одновременных L-11 GET /api/wishlists/:wishlistId/access — все 200, 5 получателей и активная ссылка, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'L-11 доступ',
        owners.map((owner) => () => request(owner, 'GET', `${listPath(owner, READ_LIST)}/access`)),
        200,
        READ_P95_LIMIT_MS,
      );

      responses.forEach((response, index) => {
        const access = response.json<WishlistAccess>();

        expect(access.recipients.map((item) => item.profileId).sort()).toEqual(
          [...(owners[index]?.recipients[READ_LIST] ?? [])].sort(),
        );
        expect(access.link.active).toBe(true);
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-01: 50 одновременных L-12 POST /api/wishlists/:wishlistId/shares на 5 профилей — все 204, p95 ≤ 500 мс',
    async () => {
      const targets = owners.map((owner) =>
        freeProfiles(familyUsers.get(owner.family.id) ?? [], owner, SHARE_LIST, 5),
      );

      await measure(
        'L-12 открытие 5 профилям',
        owners.map(
          (owner, index) => () =>
            request(owner, 'POST', `${listPath(owner, SHARE_LIST)}/shares`, {
              profileIds: targets[index],
            }),
        ),
        204,
        WRITE_P95_LIMIT_MS,
      );

      const [opened] = await ctx.db
        .select({ value: count() })
        .from(wishlistShare)
        .where(eq(wishlistShare.wishlistId, owners[0]?.wishlists[SHARE_LIST] ?? ''));
      expect(opened?.value).toBe(SHARES_PER_WISHLIST * 2);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-01: 50 одновременных L-13 DELETE /api/wishlists/:wishlistId/shares/:profileId — все 204, p95 ≤ 500 мс',
    async () => {
      await measure(
        'L-13 отзыв доступа',
        owners.map(
          (owner) => () =>
            request(
              owner,
              'DELETE',
              `${listPath(owner, UNSHARE_LIST)}/shares/${owner.recipients[UNSHARE_LIST]?.[0] ?? ''}`,
            ),
        ),
        204,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-01: 50 одновременных L-14 POST /api/wishlists/:wishlistId/link от 50 владельцев (активная и 2 отозванные ссылки) — все 201, p95 ≤ 500 мс',
    async () => {
      const responses = await measure(
        'L-14 выпуск ссылки',
        owners.map(
          (owner) => () => request(owner, 'POST', `${listPath(owner, LINK_ISSUE_LIST)}/link`),
        ),
        201,
        WRITE_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<ShareLinkCreated>().url.startsWith(`${ctx.config.appUrl}/s#`)).toBe(
          true,
        );
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F5 T069 SC-012, N-PERF-01: 50 одновременных L-15 DELETE /api/wishlists/:wishlistId/link — все 204, p95 ≤ 500 мс',
    async () => {
      await measure(
        'L-15 отзыв ссылки',
        owners.map(
          (owner) => () => request(owner, 'DELETE', `${listPath(owner, LINK_REVOKE_LIST)}/link`),
        ),
        204,
        WRITE_P95_LIMIT_MS,
      );

      const [active] = await ctx.db
        .select({ value: count() })
        .from(shareLink)
        .where(
          and(
            eq(shareLink.wishlistId, owners[0]?.wishlists[LINK_REVOKE_LIST] ?? ''),
            isNull(shareLink.revokedAt),
          ),
        );
      expect(active?.value).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );
});

// F7 T056. Источник: specs/005-admin-panel/tasks.md T056; research.md R-16; spec.md SC-009;
// docs/nfr.md N-PERF-01 (чтение p95 ≤ 300 мс, запись ≤ 500 мс). Масштаб: 10 семей по 30 участников
// и 300 приглашений; в каждой семье 5 admin — акторы замеров, 5 участников — цели E-12 (у каждого
// 500 желаний, 50 вишлистов по 50 желаний, 50 событий), 5 участников — цели E-11. Профили и
// приглашения — фабриками, данные целей E-12 — пачками многострочных INSERT вне замера, затем
// `ANALYZE`. Методика — как у T077: 50 одновременных запросов через `app.inject`, p95 — метод
// ближайшего ранга. E-11, E-12, E-13 одной семьи идут по очереди под блокировкой строки семьи
// (R-4, R-7): по 5 запросов на семью ждут друг друга, ожидание входит в замер. Цели замеров
// не пересекаются: порядок тестов не важен.

const ADMIN_FAMILIES = 10;
const ADMIN_MEMBERS_PER_FAMILY = 30;
const ADMIN_INVITATIONS_PER_FAMILY = 300;
const ADMINS_PER_FAMILY = CONCURRENT / ADMIN_FAMILIES;
const REMOVED_WISHES = 500;
const REMOVED_ITEMS_PER_WISHLIST = 50;
const ADMIN_BASE_MS = Date.parse('2026-03-01T00:00:00.000Z');
// Фиктивный пароль только для тестов (C14).
const ADMIN_PASSWORD = 'perf-admin-password-0001';

type AdminFamily = {
  family: TestFamily;
  admins: { user: TestUser; cookie: string }[];
  removeTargets: TestUser[];
  roleTargets: TestUser[];
};

describe('F7 T056 время ответа панели администратора E-4, E-6, E-11…E-13 (R-16, SC-009; N-PERF-01)', () => {
  let ctx: TestApp;
  const families: AdminFamily[] = [];
  // Участников, удалённых замером E-12, в каждой семье: E-4 сверяет число записей.
  let removedPerFamily = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);

    const startedAt = performance.now();
    const wishRows: (typeof wish.$inferInsert)[] = [];
    const wishlistRows: (typeof wishlist.$inferInsert)[] = [];
    const itemRows: (typeof wishlistItem.$inferInsert)[] = [];
    const eventRows: (typeof event.$inferInsert)[] = [];

    for (let index = 0; index < ADMIN_FAMILIES; index += 1) {
      const { family, admin } = await createFamily(ctx, { admin: { password: ADMIN_PASSWORD } });
      const admins = [admin];
      const removeTargets: TestUser[] = [];
      const roleTargets: TestUser[] = [];
      const others: TestUser[] = [];

      for (let seat = 1; seat < ADMINS_PER_FAMILY; seat += 1) {
        admins.push(await addMember(ctx, family, { password: ADMIN_PASSWORD, role: 'admin' }));
      }
      for (let seat = 0; seat < ADMINS_PER_FAMILY; seat += 1) {
        removeTargets.push(await addMember(ctx, family, { password: ADMIN_PASSWORD }));
        roleTargets.push(await addMember(ctx, family, { password: ADMIN_PASSWORD }));
      }
      while (
        admins.length + removeTargets.length + roleTargets.length + others.length <
        ADMIN_MEMBERS_PER_FAMILY
      ) {
        others.push(await addMember(ctx, family, { password: ADMIN_PASSWORD }));
      }
      // История: 300 приглашений всех четырёх состояний от admin семьи, разное время создания.
      const states = ['active', 'used', 'revoked', 'expired'] as const;
      for (let number = 0; number < ADMIN_INVITATIONS_PER_FAMILY; number += 1) {
        const state = states[number % states.length] ?? 'active';
        const ageMs = (number + 1) * 60_000 + (state === 'expired' ? INVITATION_TTL_MS : 0);

        await createInvitation(ctx, family, admins[number % admins.length] ?? admin, {
          state,
          createdAt: new Date(Date.now() - ageMs),
          ...(state === 'used' ? { usedBy: others[number % others.length] ?? admin } : {}),
        });
      }

      // Цели E-12: 500 желаний, 50 вишлистов по 50 желаний (вишлист i — событие i), 50 событий.
      for (const target of removeTargets) {
        const wishIds = Array.from({ length: REMOVED_WISHES }, () => randomUUID());
        const events = Array.from({ length: EVENT_LIMIT }, () => randomUUID());

        wishIds.forEach((id, number) => {
          wishRows.push({ id, ...wishRow(family, target.profileId, number) });
        });
        events.forEach((id, number) => {
          eventRows.push({
            id,
            familyId: family.id,
            profileId: target.profileId,
            type: 'custom',
            title: `Perf admin event ${number}`,
            date: '2099-06-15',
            yearly: false,
            createdAt: new Date(ADMIN_BASE_MS + number * 60_000),
          });
        });
        for (let number = 0; number < WISHLIST_LIMIT; number += 1) {
          const id = randomUUID();
          const offset =
            (number % (REMOVED_WISHES / REMOVED_ITEMS_PER_WISHLIST)) * REMOVED_ITEMS_PER_WISHLIST;

          wishlistRows.push({
            id,
            familyId: family.id,
            ownerProfileId: target.profileId,
            title: `Perf admin wishlist ${number}`,
            eventId: events[number] ?? null,
            createdAt: new Date(ADMIN_BASE_MS + number * 60_000),
          });
          wishIds.slice(offset, offset + REMOVED_ITEMS_PER_WISHLIST).forEach((wishId, position) => {
            itemRows.push({ wishlistId: id, wishId, familyId: family.id, position: position + 1 });
          });
        }
      }

      families.push({
        family,
        admins: await Promise.all(
          admins.map(async (user) => ({ user, cookie: await sessionCookie(ctx, user) })),
        ),
        removeTargets,
        roleTargets,
      });
    }
    const profilesMs = performance.now() - startedAt;

    const insertStartedAt = performance.now();
    const insertAll = async <T>(rows: T[], insert: (batch: T[]) => Promise<unknown>) => {
      for (let offset = 0; offset < rows.length; offset += LIST_INSERT_BATCH) {
        await insert(rows.slice(offset, offset + LIST_INSERT_BATCH));
      }
    };
    await insertAll(wishRows, (batch) => ctx.db.insert(wish).values(batch));
    await insertAll(eventRows, (batch) => ctx.db.insert(event).values(batch));
    await insertAll(wishlistRows, (batch) => ctx.db.insert(wishlist).values(batch));
    await insertAll(itemRows, (batch) => ctx.db.insert(wishlistItem).values(batch));
    for (const table of ['wish', 'event', 'wishlist', 'wishlist_item', 'family_invitation']) {
      await ctx.db.execute(sql`ANALYZE ${sql.identifier(table)}`);
    }
    const insertMs = performance.now() - insertStartedAt;

    const [items] = await ctx.db.select({ value: count() }).from(wishlistItem);
    expect(items?.value).toBe(
      ADMIN_FAMILIES * ADMINS_PER_FAMILY * WISHLIST_LIMIT * REMOVED_ITEMS_PER_WISHLIST,
    );

    console.info(
      `T056 заполнение: ${ADMIN_FAMILIES * ADMIN_MEMBERS_PER_FAMILY} профилей и ` +
        `${ADMIN_FAMILIES * ADMIN_INVITATIONS_PER_FAMILY} приглашений за ${Math.round(profilesMs)} мс; ` +
        `${wishRows.length} желаний, ${wishlistRows.length} вишлистов, ${itemRows.length} строк состава, ` +
        `${eventRows.length} событий пачками по ${LIST_INSERT_BATCH} и ANALYZE за ${Math.round(insertMs)} мс`,
    );

    // Прогрев вне замера — отдельной семьёй: соединения пула, кэш сессий, планы запросов.
    const warmUp = await createFamily(ctx, { admin: { password: ADMIN_PASSWORD } });
    const warmMember = await addMember(ctx, warmUp.family, { password: ADMIN_PASSWORD });
    const warmRemoved = await addMember(ctx, warmUp.family, { password: ADMIN_PASSWORD });
    const warmCookie = await sessionCookie(ctx, warmUp.admin);
    await createInvitation(ctx, warmUp.family, warmUp.admin);
    const warm = async (
      method: 'GET' | 'PUT' | 'PATCH' | 'DELETE',
      url: string,
      status: number,
      payload?: object,
    ) => {
      expect((await request(warmCookie, method, url, payload)).statusCode).toBe(status);
    };
    await warm('GET', '/api/invitations', 200);
    await warm('GET', '/api/family/members', 200);
    await warm('PUT', `/api/family/members/${warmMember.profileId}/role`, 200, { role: 'admin' });
    await warm('PATCH', '/api/family', 200, { name: 'Perf warm-up' });
    await warm('DELETE', `/api/family/members/${warmRemoved.profileId}`, 204);
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function request(
    cookie: string,
    method: 'GET' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ): Promise<TestResponse> {
    return ctx.app.inject({
      method,
      url,
      headers: { cookie, ...(method === 'GET' ? {} : { origin: ctx.config.appUrl }) },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  // 50 акторов: 5 admin каждой из 10 семей; `target` — цель актора в его семье.
  function actors() {
    return families.flatMap((family) =>
      family.admins.map((admin, seat) => ({ family, cookie: admin.cookie, seat })),
    );
  }

  // Замер: 50 одновременных запросов, все со статусом `status`, p95 ≤ `limit`.
  async function measure(
    title: string,
    requests: (() => Promise<TestResponse>)[],
    status: number,
    limit: number,
  ): Promise<TestResponse[]> {
    expect(requests).toHaveLength(CONCURRENT);
    const results = await Promise.all(
      requests.map(async (send) => {
        const startedAt = performance.now();
        const response = await send();

        return {
          response,
          sample: { status: response.statusCode, ms: performance.now() - startedAt },
        };
      }),
    );
    const samples = results.map((result) => result.sample);
    const result = summary(samples);

    // Числа замера — в вывод прогона для `docs/process-log.md`. Данных пользователей нет.
    console.info(`T056 ${title}: ${JSON.stringify(result)} мс (порог p95 ${limit})`);
    expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(status));
    expect(result.p95).toBeLessThanOrEqual(limit);

    return results.map((item) => item.response);
  }

  it(
    'T056 SC-009, N-PERF-01: 50 одновременных E-6 GET /api/invitations, первая страница истории из 300 — все 200 по 50 записей, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'E-6 первая страница',
        actors().map((actor) => () => request(actor.cookie, 'GET', '/api/invitations')),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        const page = response.json<InvitationHistoryResponse>();

        expect(page.invitations).toHaveLength(INVITATION_HISTORY_PAGE_SIZE);
        expect(page.nextCursor).not.toBeNull();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T056 SC-009, N-PERF-01: 50 одновременных E-6 GET /api/invitations?cursor=, вторая страница — все 200 по 50 записей, p95 ≤ 300 мс',
    async () => {
      const list = actors();
      const cursors = await Promise.all(
        list.map(async (actor) => {
          const response = await request(actor.cookie, 'GET', '/api/invitations');

          expect(response.statusCode).toBe(200);
          return response.json<InvitationHistoryResponse>().nextCursor ?? '';
        }),
      );

      const responses = await measure(
        'E-6 вторая страница',
        list.map(
          (actor, index) => () =>
            request(
              actor.cookie,
              'GET',
              `/api/invitations?cursor=${encodeURIComponent(cursors[index] ?? '')}`,
            ),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<InvitationHistoryResponse>().invitations).toHaveLength(
          INVITATION_HISTORY_PAGE_SIZE,
        );
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T056 SC-009, N-PERF-01: 50 одновременных E-4 GET /api/family/members в семьях по 30 участников — все 200, p95 ≤ 300 мс',
    async () => {
      const expected = ADMIN_MEMBERS_PER_FAMILY - removedPerFamily;
      const responses = await measure(
        'E-4 участники семьи',
        actors().map((actor) => () => request(actor.cookie, 'GET', '/api/family/members')),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<MembersResponse>().members).toHaveLength(expected);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T056 SC-009, N-PERF-01: 50 одновременных E-11 PUT /api/family/members/:profileId/role member → admin, по 5 на семью — все 200, p95 ≤ 500 мс',
    async () => {
      await measure(
        'E-11 смена роли',
        actors().map((actor) => () => {
          const target = actor.family.roleTargets[actor.seat];
          if (!target) throw new Error('T056: нет цели E-11');
          return request(actor.cookie, 'PUT', `/api/family/members/${target.profileId}/role`, {
            role: 'admin',
          });
        }),
        200,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T056 SC-009, N-PERF-01: 50 одновременных E-13 PATCH /api/family, по 5 на семью — все 200, p95 ≤ 500 мс',
    async () => {
      await measure(
        'E-13 переименование семьи',
        actors().map(
          (actor) => () =>
            request(actor.cookie, 'PATCH', '/api/family', { name: `Perf family ${actor.seat}` }),
        ),
        200,
        WRITE_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T056 SC-009, N-PERF-01: 50 одновременных E-12 DELETE /api/family/members/:profileId участника с 500 желаниями, 50 вишлистами по 50 желаний и 50 событиями, по 5 на семью — все 204, данные удалены, p95 ≤ 500 мс',
    async () => {
      const list = actors();
      const targets = list.map((actor) => {
        const target = actor.family.removeTargets[actor.seat];
        if (!target) throw new Error('T056: нет цели E-12');
        return target;
      });

      await measure(
        'E-12 удаление участника с данными',
        list.map(
          (actor, index) => () =>
            request(actor.cookie, 'DELETE', `/api/family/members/${targets[index]?.profileId}`),
        ),
        204,
        WRITE_P95_LIMIT_MS,
      );
      removedPerFamily = ADMINS_PER_FAMILY;

      const [items] = await ctx.db.select({ value: count() }).from(wishlistItem);
      const [wishes] = await ctx.db.select({ value: count() }).from(wish);
      const [events] = await ctx.db.select({ value: count() }).from(event);

      expect(items?.value).toBe(0);
      expect(wishes?.value).toBe(0);
      expect(events?.value).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );
});

// F8 T068. Источник: specs/007-child-profiles/tasks.md T068; research.md R-16; spec.md SC-010;
// docs/nfr.md N-PERF-01 (чтение p95 ≤ 300 мс, запись ≤ 500 мс). Масштаб R-16: 10 семей по
// 30 профилей, из них 20 детских (предел CHILD_PROFILES_MAX) и 10 взрослых — 5 admin (акторы
// замеров) и 5 member (новые управляющие CH-4). У каждого ребёнка 500 желаний, 10 вишлистов по
// 50 желаний и 10 событий; у целей CH-5 — 50 вишлистов по 50 желаний и 50 событий: удаление
// каскадом наибольшего объёма (R-16). Профили — фабриками, прочее — пачками многострочных INSERT
// вне замера, затем `ANALYZE`. Методика — как у T077: 50 одновременных запросов через
// `app.inject`, по одному на admin; p95 — метод ближайшего ранга. CH-2 и CH-5 — с восполнением
// под пределом 20 вне замера: перед CH-2 удаляется группа запасных детей, после CH-5 удалённые
// восполняются фабрикой. Группы детей admin (по одному ребёнку на admin в группе) не пересекаются
// между замерами: порядок тестов не важен, после каждого теста в семье 20 детских профилей.
const CHILD_FAMILIES = 10;
const CHILD_ADMINS_PER_FAMILY = CONCURRENT / CHILD_FAMILIES;
const CHILD_MEMBERS_PER_FAMILY = 5;
const CHILD_WISHES = 500;
const CHILD_BASE_MS = Date.parse('2026-04-01T00:00:00.000Z');
// Фиктивный пароль только для тестов (C14).
const CHILD_PASSWORD = 'perf-child-password-0001';
// Группы детских профилей: ребёнок `group * CHILD_ADMINS_PER_FAMILY + seat` управляется admin `seat`.
const CHILD_READ_GROUP = 0; // W-1, L-1, EV-1 с заголовком ребёнка; W-2 в его пул
const CHILD_EDIT_GROUP = 1; // CH-3, CH-4
const CHILD_DELETE_GROUP = 2; // CH-5
const CHILD_SPARE_GROUP = 3; // удаляются перед CH-2
const CHILD_GROUPS = CHILD_PROFILES_MAX / CHILD_ADMINS_PER_FAMILY;

type ChildFamily = {
  family: TestFamily;
  admins: { user: TestUser; cookie: string }[];
  members: TestUser[];
  // Детские профили по группам: groups[group][seat].
  groups: string[][];
};

describe('F8 T068 время ответа детских профилей CH-1…CH-5 и W-1, W-2, L-1, EV-1 с X-Profile-Id ребёнка (R-16, SC-010; N-PERF-01)', () => {
  let ctx: TestApp;
  const families: ChildFamily[] = [];

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);

    const startedAt = performance.now();
    const wishRows: (typeof wish.$inferInsert)[] = [];
    const wishlistRows: (typeof wishlist.$inferInsert)[] = [];
    const itemRows: (typeof wishlistItem.$inferInsert)[] = [];
    const eventRows: (typeof event.$inferInsert)[] = [];

    for (let index = 0; index < CHILD_FAMILIES; index += 1) {
      const { family, admin } = await createFamily(ctx, { admin: { password: CHILD_PASSWORD } });
      const admins = [admin];
      const members: TestUser[] = [];

      for (let seat = 1; seat < CHILD_ADMINS_PER_FAMILY; seat += 1) {
        admins.push(await addMember(ctx, family, { password: CHILD_PASSWORD, role: 'admin' }));
      }
      for (let seat = 0; seat < CHILD_MEMBERS_PER_FAMILY; seat += 1) {
        members.push(await addMember(ctx, family, { password: CHILD_PASSWORD }));
      }

      const groups: string[][] = [];
      for (let group = 0; group < CHILD_GROUPS; group += 1) {
        const ids: string[] = [];
        for (const manager of admins) {
          const child = await createChildProfile(ctx, family, manager);
          const heavy = group === CHILD_DELETE_GROUP;
          const wishIds = Array.from({ length: CHILD_WISHES }, () => randomUUID());
          const events = Array.from({ length: heavy ? EVENT_LIMIT : EVENTS_PER_PROFILE }, () =>
            randomUUID(),
          );
          const wishlistCount = heavy ? WISHLIST_LIMIT : WISHLISTS_PER_PROFILE;

          wishIds.forEach((id, number) => {
            wishRows.push({ id, ...wishRow(family, child.profileId, number) });
          });
          events.forEach((id, number) => {
            eventRows.push({
              id,
              familyId: family.id,
              profileId: child.profileId,
              type: number % 3 === 0 ? 'birthday' : number % 3 === 1 ? 'anniversary' : 'custom',
              title: `Perf child event ${number}`,
              date: `2099-${String((number % 12) + 1).padStart(2, '0')}-15`,
              yearly: number % 3 !== 2,
              createdAt: new Date(CHILD_BASE_MS + number * 60_000),
            });
          });
          for (let number = 0; number < wishlistCount; number += 1) {
            const id = randomUUID();
            const offset = (number % (CHILD_WISHES / ITEMS_PER_WISHLIST)) * ITEMS_PER_WISHLIST;

            wishlistRows.push({
              id,
              familyId: family.id,
              ownerProfileId: child.profileId,
              title: `Perf child wishlist ${number}`,
              eventId: events[number] ?? null,
              createdAt: new Date(CHILD_BASE_MS + number * 60_000),
            });
            wishIds.slice(offset, offset + ITEMS_PER_WISHLIST).forEach((wishId, position) => {
              itemRows.push({
                wishlistId: id,
                wishId,
                familyId: family.id,
                position: position + 1,
              });
            });
          }
          ids.push(child.profileId);
        }
        groups.push(ids);
      }

      families.push({
        family,
        admins: await Promise.all(
          admins.map(async (user) => ({ user, cookie: await sessionCookie(ctx, user) })),
        ),
        members,
        groups,
      });
    }
    const profilesMs = performance.now() - startedAt;

    const insertStartedAt = performance.now();
    await insertInBatches(wishRows, (batch) => ctx.db.insert(wish).values(batch));
    await insertInBatches(eventRows, (batch) => ctx.db.insert(event).values(batch));
    await insertInBatches(wishlistRows, (batch) => ctx.db.insert(wishlist).values(batch));
    await insertInBatches(itemRows, (batch) => ctx.db.insert(wishlistItem).values(batch));
    for (const table of ['profile', 'wish', 'event', 'wishlist', 'wishlist_item']) {
      await ctx.db.execute(sql`ANALYZE ${sql.identifier(table)}`);
    }
    const insertMs = performance.now() - insertStartedAt;

    const [profiles] = await ctx.db.select({ value: count() }).from(profile);
    const [children] = await ctx.db
      .select({ value: count() })
      .from(profile)
      .where(isNotNull(profile.managedByProfileId));
    expect(profiles?.value).toBe(
      CHILD_FAMILIES * (CHILD_ADMINS_PER_FAMILY + CHILD_MEMBERS_PER_FAMILY + CHILD_PROFILES_MAX),
    );
    expect(children?.value).toBe(CHILD_FAMILIES * CHILD_PROFILES_MAX);

    console.info(
      `T068 заполнение: ${profiles?.value} профилей, из них ${children?.value} детских, за ` +
        `${Math.round(profilesMs)} мс; ${wishRows.length} желаний, ${wishlistRows.length} вишлистов, ` +
        `${itemRows.length} строк состава, ${eventRows.length} событий пачками по ${LIST_INSERT_BATCH} ` +
        `и ANALYZE за ${Math.round(insertMs)} мс`,
    );

    // Прогрев вне замера — отдельной семьёй: соединения пула, кэш сессий, планы запросов.
    const warmUp = await createFamily(ctx, { admin: { password: CHILD_PASSWORD } });
    const warmMember = await addMember(ctx, warmUp.family, { password: CHILD_PASSWORD });
    const warmChild = await createChildProfile(ctx, warmUp.family, warmUp.admin);
    const warmCookie = await sessionCookie(ctx, warmUp.admin);
    const warm = async (
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      url: string,
      status: number,
      options: { payload?: object; profileId?: string } = {},
    ) => {
      const response = await request(warmCookie, method, url, options);

      expect(response.statusCode).toBe(status);
      return response;
    };
    const header = { profileId: warmChild.profileId };
    await warm('GET', '/api/wishes', 200, header);
    await warm('GET', '/api/wishlists', 200, header);
    await warm('GET', '/api/events', 200, header);
    await warm('POST', '/api/wishes', 201, { ...header, payload: { title: 'Perf warm-up' } });
    await warm('GET', '/api/family/children', 200);
    const created = (
      await warm('POST', '/api/family/children', 201, {
        payload: { displayName: 'Perf warm-up', managerProfileId: warmUp.admin.profileId },
      })
    ).json<ChildProfile>();
    await warm('PATCH', `/api/family/children/${created.id}`, 200, {
      payload: { displayName: 'Perf warm-up 2' },
    });
    await warm('PUT', `/api/family/children/${created.id}/manager`, 200, {
      payload: { managerProfileId: warmMember.profileId },
    });
    await warm('DELETE', `/api/family/children/${created.id}`, 204);
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function request(
    cookie: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    options: { payload?: object; profileId?: string } = {},
  ): Promise<TestResponse> {
    return ctx.app.inject({
      method,
      url,
      headers: {
        cookie,
        ...(method === 'GET' ? {} : { origin: ctx.config.appUrl }),
        ...(options.profileId === undefined
          ? {}
          : { [SELECTED_PROFILE_HEADER]: options.profileId }),
      },
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    });
  }

  // 50 акторов: 5 admin каждой из 10 семей; `child(group)` — ребёнок группы, которым управляет актор.
  function actors() {
    return families.flatMap((family) =>
      family.admins.map((admin, seat) => ({
        family,
        seat,
        user: admin.user,
        cookie: admin.cookie,
        child(group: number): string {
          const id = family.groups[group]?.[seat];
          if (!id) throw new Error(`T068: нет ребёнка группы ${group}`);
          return id;
        },
      })),
    );
  }

  async function childCount(family: TestFamily): Promise<number> {
    const [row] = await ctx.db
      .select({ value: count() })
      .from(profile)
      .where(and(eq(profile.familyId, family.id), isNotNull(profile.managedByProfileId)));

    return row?.value ?? 0;
  }

  // Замер: 50 одновременных запросов, все со статусом `status`, p95 ≤ `limit`.
  async function measure(
    title: string,
    requests: (() => Promise<TestResponse>)[],
    status: number,
    limit: number,
  ): Promise<TestResponse[]> {
    expect(requests).toHaveLength(CONCURRENT);
    const results = await Promise.all(
      requests.map(async (send) => {
        const startedAt = performance.now();
        const response = await send();

        return {
          response,
          sample: { status: response.statusCode, ms: performance.now() - startedAt },
        };
      }),
    );
    const samples = results.map((result) => result.sample);
    const result = summary(samples);

    // Числа замера — в вывод прогона для `docs/process-log.md`. Данных пользователей нет.
    console.info(`T068 ${title}: ${JSON.stringify(result)} мс (порог p95 ${limit})`);
    expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(status));
    expect(result.p95).toBeLessThanOrEqual(limit);

    return results.map((item) => item.response);
  }

  it(
    'T068 SC-010, N-PERF-01: 50 одновременных W-1 GET /api/wishes с X-Profile-Id ребёнка (500 желаний), первая страница — все 200 по 50 желаний, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'W-1 пул ребёнка',
        actors().map(
          (actor) => () =>
            request(actor.cookie, 'GET', '/api/wishes', {
              profileId: actor.child(CHILD_READ_GROUP),
            }),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        const page = response.json<WishPoolResponse>();

        expect(page.wishes).toHaveLength(PAGE_SIZE);
        expect(page.nextCursor).not.toBeNull();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T068 SC-010, N-PERF-01: 50 одновременных L-1 GET /api/wishlists с X-Profile-Id ребёнка (10 вишлистов) — все 200, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'L-1 вишлисты ребёнка',
        actors().map(
          (actor) => () =>
            request(actor.cookie, 'GET', '/api/wishlists', {
              profileId: actor.child(CHILD_READ_GROUP),
            }),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<WishlistsResponse>().wishlists).toHaveLength(WISHLISTS_PER_PROFILE);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T068 SC-010, N-PERF-01: 50 одновременных EV-1 GET /api/events с X-Profile-Id ребёнка (10 событий) — все 200, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'EV-1 события ребёнка',
        actors().map(
          (actor) => () =>
            request(actor.cookie, 'GET', '/api/events', {
              profileId: actor.child(CHILD_READ_GROUP),
            }),
        ),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<EventsResponse>().events).toHaveLength(EVENTS_PER_PROFILE);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T068 SC-010, N-PERF-01: 50 одновременных CH-1 GET /api/family/children в семьях по 20 детских профилей — все 200 по 20, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'CH-1 детские профили семьи',
        actors().map((actor) => () => request(actor.cookie, 'GET', '/api/family/children')),
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<ChildProfilesResponse>().children).toHaveLength(CHILD_PROFILES_MAX);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T068 SC-010, N-PERF-01: 50 одновременных W-2 POST /api/wishes с X-Profile-Id ребёнка — все 201, желание в пуле ребёнка, p95 ≤ 500 мс',
    async () => {
      const list = actors();
      const before = await Promise.all(
        list.map(async (actor) => {
          const [row] = await ctx.db
            .select({ value: count() })
            .from(wish)
            .where(eq(wish.ownerProfileId, actor.child(CHILD_READ_GROUP)));
          return row?.value ?? 0;
        }),
      );

      await measure(
        'W-2 создание в пуле ребёнка',
        list.map(
          (actor, index) => () =>
            request(actor.cookie, 'POST', '/api/wishes', {
              profileId: actor.child(CHILD_READ_GROUP),
              payload: { title: `Perf child new ${index}`, price: '1500.50', currency: 'EUR' },
            }),
        ),
        201,
        WRITE_P95_LIMIT_MS,
      );

      for (const [index, actor] of list.entries()) {
        const [row] = await ctx.db
          .select({ value: count() })
          .from(wish)
          .where(eq(wish.ownerProfileId, actor.child(CHILD_READ_GROUP)));
        expect(row?.value).toBe((before[index] ?? 0) + 1);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T068 SC-010, N-PERF-01, /speckit-analyze I5: 50 одновременных CH-3 PATCH /api/family/children/:profileId — все 200, p95 ≤ 500 мс',
    async () => {
      const responses = await measure(
        'CH-3 изменение имени',
        actors().map(
          (actor, index) => () =>
            request(
              actor.cookie,
              'PATCH',
              `/api/family/children/${actor.child(CHILD_EDIT_GROUP)}`,
              {
                payload: { displayName: `Perf child renamed ${index}` },
              },
            ),
        ),
        200,
        WRITE_P95_LIMIT_MS,
      );

      responses.forEach((response, index) => {
        expect(response.json<ChildProfile>().displayName).toBe(`Perf child renamed ${index}`);
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T068 SC-010, N-PERF-01: 50 одновременных CH-4 PUT /api/family/children/:profileId/manager, по 5 на семью — все 200, управляющий сменён, p95 ≤ 500 мс',
    async () => {
      const list = actors();
      const managers = list.map((actor) => {
        const member = actor.family.members[actor.seat];
        if (!member) throw new Error('T068: нет нового управляющего CH-4');
        return member.profileId;
      });

      const responses = await measure(
        'CH-4 смена управляющего',
        list.map(
          (actor, index) => () =>
            request(
              actor.cookie,
              'PUT',
              `/api/family/children/${actor.child(CHILD_EDIT_GROUP)}/manager`,
              { payload: { managerProfileId: managers[index] } },
            ),
        ),
        200,
        WRITE_P95_LIMIT_MS,
      );

      responses.forEach((response, index) => {
        expect(response.json<ChildProfile>().manager.profileId).toBe(managers[index]);
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T068 SC-010, N-PERF-01: 50 одновременных CH-2 POST /api/family/children, по 5 на семью до предела 20 — все 201, p95 ≤ 500 мс',
    async () => {
      // Восполнение вне замера: запасная группа удаляется через CH-5, в семье 15 детских профилей.
      for (const family of families) {
        const cookie = family.admins[0]?.cookie ?? '';
        for (const id of family.groups[CHILD_SPARE_GROUP] ?? []) {
          expect((await request(cookie, 'DELETE', `/api/family/children/${id}`)).statusCode).toBe(
            204,
          );
        }
        expect(await childCount(family.family)).toBe(CHILD_PROFILES_MAX - CHILD_ADMINS_PER_FAMILY);
      }

      const list = actors();
      const responses = await measure(
        'CH-2 создание детского профиля',
        list.map(
          (actor, index) => () =>
            request(actor.cookie, 'POST', '/api/family/children', {
              payload: {
                displayName: `Perf child created ${index}`,
                managerProfileId: actor.user.profileId,
              },
            }),
        ),
        201,
        WRITE_P95_LIMIT_MS,
      );

      // Созданные — новая запасная группа: следующий прогон замера удалит их.
      responses.forEach((response, index) => {
        const actor = list[index];
        const group = actor?.family.groups[CHILD_SPARE_GROUP];
        if (!actor || !group) throw new Error('T068: нет запасной группы');
        group[actor.seat] = response.json<ChildProfile>().id;
      });
      for (const family of families) {
        expect(await childCount(family.family)).toBe(CHILD_PROFILES_MAX);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T068 SC-010, N-PERF-01: 50 одновременных CH-5 DELETE /api/family/children/:profileId ребёнка с 500 желаниями, 50 вишлистами по 50 желаний и 50 событиями, по 5 на семью — все 204, данные удалены, p95 ≤ 500 мс',
    async () => {
      const list = actors();
      const targets = list.map((actor) => actor.child(CHILD_DELETE_GROUP));

      await measure(
        'CH-5 удаление детского профиля с данными',
        list.map(
          (actor, index) => () =>
            request(actor.cookie, 'DELETE', `/api/family/children/${targets[index]}`),
        ),
        204,
        WRITE_P95_LIMIT_MS,
      );

      const [wishes] = await ctx.db
        .select({ value: count() })
        .from(wish)
        .where(inArray(wish.ownerProfileId, targets));
      const [lists] = await ctx.db
        .select({ value: count() })
        .from(wishlist)
        .where(inArray(wishlist.ownerProfileId, targets));
      const [events] = await ctx.db
        .select({ value: count() })
        .from(event)
        .where(inArray(event.profileId, targets));
      expect(wishes?.value).toBe(0);
      expect(lists?.value).toBe(0);
      expect(events?.value).toBe(0);

      // Восполнение вне замера до предела 20: удалённые заменяются фабрикой.
      for (const actor of list) {
        const group = actor.family.groups[CHILD_DELETE_GROUP];
        if (!group) throw new Error('T068: нет группы CH-5');
        group[actor.seat] = (
          await createChildProfile(ctx, actor.family.family, actor.user)
        ).profileId;
      }
      for (const family of families) {
        expect(await childCount(family.family)).toBe(CHILD_PROFILES_MAX);
      }
    },
    TEST_TIMEOUT_MS,
  );
});

// F15 T061. Источник: specs/008-event-reminders/tasks.md T061; research.md R-7, R-8; spec.md SC-008;
// docs/nfr.md N-PERF-01 (чтение p95 ≤ 300 мс, запись ≤ 500 мс). Только эта часть:
// `RUN_PERF=1 pnpm vitest run --project api performance -t F15`.
// Масштаб R-7: 2 семьи по 30 профилей, у профиля 5 вишлистов, у каждого своё событие; каждому из
// 25 получателей семьи открыты 120 чужих вишлистов — 120 напоминаний, больше обычного ответа.
// Все события — в пределах 14 дней; у получателя скрыты эти же события прошлого года. Профили —
// фабриками, прочее — пачками многострочных INSERT, затем `ANALYZE`.
// Методика: пачки по 50 одновременных запросов 50 разных пользователей идут одна за другой, p95 —
// по всем запросам замера (метод ближайшего ранга); одна пачка каждого роута — прогрев вне замера.
// RM-2 — не больше 60 запросов в минуту на пользователя вместе с прогревом: иначе измеряется 429
// (R-8). RM-1 читает срок 14, RM-2 скрывает срок 3: замеры не влияют друг на друга.
const REMINDER_FAMILIES = 2;
const REMINDER_PROFILES_PER_FAMILY = 30;
const REMINDER_WISHLISTS_PER_PROFILE = 5;
const REMINDER_SHARED = 120;
const REMINDER_READERS_PER_FAMILY = CONCURRENT / REMINDER_FAMILIES;
const REMINDER_LIST_ROUNDS = 20;
const REMINDER_HIDE_ROUNDS = 20;
const REMINDER_REPEAT_ROUNDS = 10;
const REMINDER_HIDE_LIMIT = 60;
const REMINDER_BASE_MS = Date.parse('2026-05-01T00:00:00.000Z');
// События — 12…15 марта: от REMINDER_LIST_DAY 11…14 дней, от REMINDER_HIDE_DAY 0…3 дня.
const REMINDER_LIST_DAY = '2027-03-01';
const REMINDER_HIDE_DAY = '2027-03-12';
const REMINDER_MONTH_DAYS = ['03-12', '03-13', '03-14', '03-15'];
// Фиктивный пароль только для тестов (C14).
const REMINDER_PASSWORD = 'perf-reminder-password-0001';

type ReminderTarget = { eventId: string; occurrenceDate: string };
type ReminderReader = { cookie: string; targets: ReminderTarget[] };

describe('F15 T061 время ответа напоминаний RM-1, RM-2 при 120 открытых вишлистах с близкими событиями (R-7, R-8, SC-008; N-PERF-01)', () => {
  let ctx: TestApp;
  const readers: ReminderReader[] = [];

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);

    const startedAt = performance.now();
    const eventRows: (typeof event.$inferInsert)[] = [];
    const wishlistRows: (typeof wishlist.$inferInsert)[] = [];
    const shareRows: (typeof wishlistShare.$inferInsert)[] = [];
    const hiddenRows: (typeof hiddenReminder.$inferInsert)[] = [];

    for (let index = 0; index < REMINDER_FAMILIES; index += 1) {
      const { family, admin } = await createFamily(ctx, { admin: { password: REMINDER_PASSWORD } });
      const users = [admin];
      for (let seat = 1; seat < REMINDER_PROFILES_PER_FAMILY; seat += 1) {
        users.push(await addMember(ctx, family, { password: REMINDER_PASSWORD }));
      }

      const opened: (ReminderTarget & { ownerProfileId: string; wishlistId: string })[] = [];
      for (let list = 0; list < REMINDER_WISHLISTS_PER_PROFILE; list += 1) {
        for (const [seat, { profileId }] of users.entries()) {
          const monthDay = REMINDER_MONTH_DAYS[(seat + list) % REMINDER_MONTH_DAYS.length] ?? '';
          const eventId = randomUUID();
          const wishlistId = randomUUID();

          eventRows.push({
            id: eventId,
            familyId: family.id,
            profileId,
            type: 'birthday',
            title: `Perf reminder event ${seat}-${list}`,
            date: `1990-${monthDay}`,
            yearly: true,
          });
          wishlistRows.push({
            id: wishlistId,
            familyId: family.id,
            ownerProfileId: profileId,
            title: `Perf reminder wishlist ${seat}-${list}`,
            eventId,
          });
          opened.push({
            eventId,
            occurrenceDate: `2027-${monthDay}`,
            ownerProfileId: profileId,
            wishlistId,
          });
        }
      }

      for (const user of users.slice(0, REMINDER_READERS_PER_FAMILY)) {
        const targets = opened
          .filter(({ ownerProfileId }) => ownerProfileId !== user.profileId)
          .slice(0, REMINDER_SHARED);

        targets.forEach(({ eventId, occurrenceDate, wishlistId }, order) => {
          shareRows.push({
            wishlistId,
            recipientProfileId: user.profileId,
            familyId: family.id,
            createdAt: new Date(REMINDER_BASE_MS + order * 60_000),
          });
          hiddenRows.push({
            eventId,
            occurrenceDate: occurrenceDate.replace('2027', '2026'),
            recipientProfileId: user.profileId,
            offsetDays: 14,
            familyId: family.id,
          });
        });
        readers.push({ cookie: await sessionCookie(ctx, user), targets });
      }
    }

    await insertInBatches(eventRows, (batch) => ctx.db.insert(event).values(batch));
    await insertInBatches(wishlistRows, (batch) => ctx.db.insert(wishlist).values(batch));
    await insertInBatches(shareRows, (batch) => ctx.db.insert(wishlistShare).values(batch));
    await insertInBatches(hiddenRows, (batch) => ctx.db.insert(hiddenReminder).values(batch));
    await ctx.db.execute(sql`ANALYZE event`);
    await ctx.db.execute(sql`ANALYZE wishlist`);
    await ctx.db.execute(sql`ANALYZE wishlist_share`);
    await ctx.db.execute(sql`ANALYZE hidden_reminder`);

    expect(readers).toHaveLength(CONCURRENT);
    expect(shareRows).toHaveLength(CONCURRENT * REMINDER_SHARED);
    console.info(
      `T061 заполнение: ${REMINDER_FAMILIES * REMINDER_PROFILES_PER_FAMILY} профилей, ` +
        `${wishlistRows.length} вишлистов, ${shareRows.length} доступов, ${hiddenRows.length} скрытий ` +
        `за ${Math.round(performance.now() - startedAt)} мс`,
    );

    // Прогрев вне замера. Скрытие прогрева — цель 0, замера — цели с 1.
    const listed = await burst(list);
    expect(listed.map(({ response }) => response.statusCode)).toEqual(Array(CONCURRENT).fill(200));
    const hidden = await burst((reader) => hide(reader, 0));
    expect(hidden.map(({ response }) => response.statusCode)).toEqual(Array(CONCURRENT).fill(204));
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function list({ cookie }: ReminderReader): Promise<TestResponse> {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/reminders?today=${REMINDER_LIST_DAY}`,
      headers: { cookie },
    });
  }

  function hide({ cookie, targets }: ReminderReader, index: number): Promise<TestResponse> {
    const target = targets[index];
    if (!target) throw new Error(`T061: нет напоминания ${index}`);

    return ctx.app.inject({
      method: 'POST',
      url: `/api/reminders/${target.eventId}/hide`,
      headers: { cookie, origin: ctx.config.appUrl },
      payload: { today: REMINDER_HIDE_DAY, occurrenceDate: target.occurrenceDate },
    });
  }

  // Пачка: по одному одновременному запросу от каждого из 50 пользователей.
  function burst(send: (reader: ReminderReader) => Promise<TestResponse>) {
    return Promise.all(
      readers.map(async (reader) => {
        const startedAt = performance.now();
        const response = await send(reader);

        return { response, ms: performance.now() - startedAt };
      }),
    );
  }

  // Замер: `rounds` пачек подряд, все ответы — `status`, p95 всех запросов ≤ `limit`.
  async function measure(
    title: string,
    rounds: number,
    send: (reader: ReminderReader, round: number) => Promise<TestResponse>,
    status: number,
    limit: number,
  ): Promise<TestResponse[]> {
    const results: { response: TestResponse; ms: number }[] = [];
    for (let round = 0; round < rounds; round += 1) {
      results.push(...(await burst((reader) => send(reader, round))));
    }
    const samples = results.map(({ response, ms }) => ({ status: response.statusCode, ms }));
    const result = summary(samples);

    // Числа замера — в вывод прогона для `docs/process-log.md`. Данных пользователей нет.
    console.info(`T061 ${title}: ${JSON.stringify(result)} мс (порог p95 ${limit})`);
    expect(samples.map((sample) => sample.status)).toEqual(Array(rounds * CONCURRENT).fill(status));
    expect(result.p95).toBeLessThanOrEqual(limit);

    return results.map(({ response }) => response);
  }

  // Скрытия срока 3 — созданные RM-2; заполнение создаёт только срок 14.
  async function hiddenCount(): Promise<number> {
    const [row] = await ctx.db
      .select({ value: count() })
      .from(hiddenReminder)
      .where(eq(hiddenReminder.offsetDays, 3));

    return row?.value ?? 0;
  }

  it(
    'F15 T061 SC-008, N-PERF-01: RM-1 GET /api/reminders, 20 пачек по 50 одновременных запросов 50 пользователей — все 200 по 120 напоминаний, p95 ≤ 300 мс',
    async () => {
      const responses = await measure(
        'RM-1 напоминания',
        REMINDER_LIST_ROUNDS,
        list,
        200,
        READ_P95_LIMIT_MS,
      );

      for (const response of responses) {
        expect(response.json<RemindersResponse>().reminders).toHaveLength(REMINDER_SHARED);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F15 T061 SC-008, N-PERF-01: RM-2 POST /api/reminders/:eventId/hide, пачки по 50 одновременных запросов 50 пользователей: 20 пачек новых скрытий, 10 — повторов — все 204, p95 ≤ 500 мс',
    async () => {
      // Прогрев, новые скрытия и повторы одного пользователя — в пределах лимита минуты (R-8).
      expect(1 + REMINDER_HIDE_ROUNDS + REMINDER_REPEAT_ROUNDS).toBeLessThanOrEqual(
        REMINDER_HIDE_LIMIT,
      );
      const created = CONCURRENT * (1 + REMINDER_HIDE_ROUNDS);

      await measure(
        'RM-2 новое скрытие',
        REMINDER_HIDE_ROUNDS,
        (reader, round) => hide(reader, 1 + round),
        204,
        WRITE_P95_LIMIT_MS,
      );
      expect(await hiddenCount()).toBe(created);

      await measure(
        'RM-2 повтор',
        REMINDER_REPEAT_ROUNDS,
        (reader, round) => hide(reader, 1 + round),
        204,
        WRITE_P95_LIMIT_MS,
      );
      expect(await hiddenCount()).toBe(created);
    },
    TEST_TIMEOUT_MS,
  );
});

// F14 T094, T103-11. Источник: specs/009-updates-feed/tasks.md T094, T103-11; research.md R-10, R-11, RK-6,
// RK-8; spec.md SC-009, US2.15; docs/nfr.md N-PERF-01. Пороги p95 — решение пользователя 2026-12-25:
// чтение ≤ 300 мс; отметка, открытие доступа и изменение до 58 строк ленты ≤ 500 мс; до 290 строк
// ≤ 1 с; больше, до предельного объёма 1 450 строк, ≤ 3 с. Замер «без порога» — числа для решения человека. Только эта часть:
// `RUN_PERF=1 pnpm vitest run --project api performance -t F14`.
// Очистка ленты включена, как в server.ts: тот же пул из 10 соединений, запуск после каждого изменения и
// FD-3. Между замерами тест ждёт её окончания. Профили — фабриками, прочее — пачками INSERT, затем
// `ANALYZE`. Пачка — 50 одновременных запросов 50 разных владельцев или получателей; p95 — метод
// ближайшего ранга. В выводе — load average за минуту до и после замера: на занятой машине числа
// недействительны. На пользователя — меньше 60 запросов в минуту к роуту: иначе измеряется 429.
const FEED_PROFILES = 30;
const FEED_LISTS = WISHLIST_LIMIT;
const FEED_ROWS_PER_CHANGE = FEED_LISTS * (FEED_PROFILES - 1);
const FEED_READ_ROUNDS = 10;
// Изменение больше 58 и до 290 строк; больше 290 и до предельного объёма (SC-009).
const FEED_MIDDLE_CHANGE_P95_LIMIT_MS = 1_000;
const FEED_MAX_CHANGE_P95_LIMIT_MS = 3_000;
// Фиктивный пароль только для тестов (C14).
const FEED_PASSWORD = 'perf-feed-password-0001';

type CleaningApp = TestApp & {
  maintenance: FeedMaintenance;
  // Сбои очистки: только текст сообщения (C20).
  cleanupErrors: string[];
};

async function createCleaningApp(reportError?: (error: unknown) => void): Promise<CleaningApp> {
  const cleanupErrors: string[] = [];
  // Очистке нужен пул приложения, который создаёт `createTestApp`: цель задаётся ниже.
  const target: { maintenance?: FeedMaintenance } = {};
  const ctx = await createTestApp(
    {},
    {
      reportError,
      feedMaintenance: {
        run: (recipients) => target.maintenance?.run(recipients),
        idle: async () => target.maintenance?.idle(),
        stop: async () => target.maintenance?.stop(),
      },
    },
  );
  const maintenance = createFeedMaintenance({
    db: ctx.db,
    log: {
      error: (_details, message) => {
        cleanupErrors.push(message);
      },
    },
  });
  target.maintenance = maintenance;

  return {
    ...ctx,
    maintenance,
    cleanupErrors,
    close: async () => {
      await maintenance.stop();
      await resetDb(ctx.db);
      await ctx.close();
    },
  };
}

async function feedFamily(ctx: TestApp): Promise<{ family: TestFamily; users: TestUser[] }> {
  const { family, admin } = await createFamily(ctx, { admin: { password: FEED_PASSWORD } });
  const users = [admin];
  for (let seat = 1; seat < FEED_PROFILES; seat += 1) {
    users.push(await addMember(ctx, family, { password: FEED_PASSWORD }));
  }

  return { family, users };
}

type FeedOwner = {
  family: TestFamily;
  user: TestUser;
  cookie: string;
  // Остальные 29 профилей семьи.
  recipients: TestUser[];
  // Вишлисты, каждый давно открыт всем получателям.
  lists: { id: string }[];
  // Желания, которые есть в первых `wishLists` вишлистах.
  wishes: TestWish[];
};

async function feedOwner(
  ctx: TestApp,
  { family, users }: { family: TestFamily; users: TestUser[] },
  user: TestUser,
  wishCount: number,
  {
    listCount = FEED_LISTS,
    wishLists = listCount,
  }: { listCount?: number; wishLists?: number } = {},
): Promise<FeedOwner> {
  const recipients = users.filter(({ profileId }) => profileId !== user.profileId);
  const lists = Array.from({ length: listCount }, () => ({ id: randomUUID() }));
  const wishes = await insertFeedWishes(ctx, family, user, wishCount);

  await ctx.db.insert(wishlist).values(
    lists.map(({ id }, index) => ({
      id,
      familyId: family.id,
      ownerProfileId: user.profileId,
      title: `Perf feed wishlist ${index}`,
    })),
  );
  await insertInBatches(
    lists.slice(0, wishLists).flatMap(({ id }) =>
      wishes.map((item, index) => ({
        wishlistId: id,
        wishId: item.id,
        familyId: family.id,
        position: index + 1,
      })),
    ),
    (batch) => ctx.db.insert(wishlistItem).values(batch),
  );
  await insertInBatches(
    lists.flatMap(({ id }) =>
      recipients.map(({ profileId }) => ({
        wishlistId: id,
        recipientProfileId: profileId,
        familyId: family.id,
        createdAt: longAgo(),
      })),
    ),
    (batch) => ctx.db.insert(wishlistShare).values(batch),
  );

  return { family, user, cookie: await sessionCookie(ctx, user), recipients, lists, wishes };
}

function insertFeedWishes(
  ctx: TestApp,
  family: TestFamily,
  user: TestUser,
  total: number,
): Promise<TestWish[]> {
  return ctx.db
    .insert(wish)
    .values(
      Array.from({ length: total }, (_, index) => ({
        familyId: family.id,
        ownerProfileId: user.profileId,
        title: `Perf feed wish ${index}`,
      })),
    )
    .returning();
}

async function analyzeFeed(ctx: TestApp): Promise<void> {
  for (const table of [feedEntry, wish, wishlist, wishlistItem, wishlistShare]) {
    await ctx.db.execute(sql`VACUUM (ANALYZE) ${table}`);
  }
}

async function timed(send: () => Promise<TestResponse>): Promise<Sample> {
  const startedAt = performance.now();
  const response = await send();

  return { status: response.statusCode, ms: performance.now() - startedAt };
}

const loadNow = () => loadavg()[0] ?? Number.NaN;

// Числа — в вывод прогона для research.md, R-10. Данных пользователей нет.
function reportFeed(title: string, value: object, loadBefore: number, note: string): void {
  console.info(
    `T094 ${title}: ${JSON.stringify(value)} мс (${note}); ` +
      `load average ${loadBefore.toFixed(1)} → ${loadNow().toFixed(1)}`,
  );
}

type MeasureOptions = {
  status: number;
  // Порог p95, мс.
  limit: number;
  rounds?: number;
};

// Пачки по одному запросу от каждого из 50 пользователей; затем — ожидание очистки вне замера.
async function measureFeed(
  ctx: CleaningApp,
  owners: readonly FeedOwner[],
  title: string,
  send: (owner: FeedOwner, round: number) => Promise<TestResponse>,
  { status, limit, rounds = 1 }: MeasureOptions,
): Promise<void> {
  await ctx.maintenance.idle();
  const loadBefore = loadNow();
  const samples: Sample[] = [];
  for (let round = 0; round < rounds; round += 1) {
    samples.push(...(await Promise.all(owners.map((owner) => timed(() => send(owner, round))))));
  }
  const result = summary(samples);
  reportFeed(title, result, loadBefore, `порог p95 ${limit}`);
  await ctx.maintenance.idle();

  expect(owners).toHaveLength(CONCURRENT);
  expect(samples.map((sample) => sample.status)).toEqual(Array(rounds * CONCURRENT).fill(status));
  expect(ctx.cleanupErrors).toEqual([]);
  expect(result.p95).toBeLessThanOrEqual(limit);
}

const FEED_FAMILIES = 2;
const FEED_ACTIVE = CONCURRENT / FEED_FAMILIES;
// 10 желаний × 1 000 записей × 2 вишлиста: 10 000 записей, 20 000 строк у получателя.
const FEED_SOURCES = 10;
const FEED_ENTRIES_PER_SOURCE = 1_000;
const FEED_HISTORY_LISTS = 2;
const FEED_ENTRIES = FEED_SOURCES * FEED_ENTRIES_PER_SOURCE;
const FEED_ROWS = FEED_ENTRIES * FEED_HISTORY_LISTS;
// Записи одного желания — за 85 дней, желания вперемешку.
const FEED_ENTRY_STEP_MS = 7_344_000;
const FEED_SOURCE_SHIFT_MS = 720_000;
// Просроченные строки для W-4 при идущей очистке: 300 000 на всех.
const FEED_EXPIRED_ENTRIES = 3_000;
const FEED_EXPIRED_ROWS = CONCURRENT * FEED_EXPIRED_ENTRIES * FEED_HISTORY_LISTS;
// L-7: наибольшая пачка.
const FEED_ADDED_WISHES = 50;
// Желания владельца во всех вишлистах.
const FEED_HISTORY_WISH = 0;
const FEED_UPDATE_WISH = 1;
const FEED_DELETE_WISH = 2;
const FEED_EXCLUDE_WISH = 3;
const FEED_CLEANUP_WISH = 4;
const FEED_WISHES = 5;
// История — в вишлистах 0 и 1.
const FEED_ADD_LIST = 48;
const FEED_OPEN_LIST = 49;

describe('F14 T094 время ответа ленты FD-1…FD-3 и изменений W-4, W-5, L-7, L-8, L-12: 20 000 строк у получателя, желание в 50 вишлистах × 29 получателей (R-10, SC-009; N-PERF-01)', () => {
  let ctx: CleaningApp;
  const owners: FeedOwner[] = [];

  beforeAll(async () => {
    ctx = await createCleaningApp();
    await resetDb(ctx.db);

    const startedAt = performance.now();
    for (let index = 0; index < FEED_FAMILIES; index += 1) {
      const members = await feedFamily(ctx);
      for (const user of members.users.slice(0, FEED_ACTIVE)) {
        owners.push(await feedOwner(ctx, members, user, FEED_WISHES));
      }
    }
    const newestMs = Date.now() - 26 * HOUR_MS;
    await fillHistory({
      entries: FEED_ENTRIES_PER_SOURCE,
      stepMs: FEED_ENTRY_STEP_MS,
      sources: FEED_SOURCES,
      newestMs,
    });
    await analyzeFeed(ctx);

    expect(owners).toHaveLength(CONCURRENT);
    expect(await countRows(ctx)).toBe(CONCURRENT * FEED_ROWS);
    console.info(
      `T094 заполнение: ${FEED_FAMILIES} семьи × ${FEED_PROFILES} профилей, ${CONCURRENT} получателей по ` +
        `${FEED_ROWS} строк, ${CONCURRENT * FEED_LISTS} вишлистов × ${FEED_PROFILES - 1} получателей ` +
        `за ${Math.round(performance.now() - startedAt)} мс`,
    );

    // Прогрев вне замера.
    const warmUp = await Promise.all(
      owners.flatMap(({ cookie }) => [requestFeed(ctx, cookie), requestCount(ctx, cookie)]),
    );
    expect(new Set(warmUp.map(({ statusCode }) => statusCode))).toEqual(new Set([200]));
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await ctx.close();
  }, SEED_TIMEOUT_MS);

  // Каждому получателю — записи о желаниях `sources` соседних владельцев его семьи.
  async function fillHistory({
    entries,
    stepMs,
    sources,
    newestMs,
  }: {
    entries: number;
    stepMs: number;
    sources: number;
    newestMs: number;
  }): Promise<void> {
    for (const [index, recipient] of owners.entries()) {
      const familyStart = index - (index % FEED_ACTIVE);
      for (let source = 0; source < sources; source += 1) {
        const owner = owners[familyStart + ((index + 1 + source) % FEED_ACTIVE)]!;
        await fillFeed(ctx, {
          family: owner.family,
          recipient: recipient.user,
          lists: owner.lists.slice(0, FEED_HISTORY_LISTS),
          wishId: owner.wishes[FEED_HISTORY_WISH]!.id,
          entries,
          newestAt: new Date(newestMs - source * FEED_SOURCE_SHIFT_MS),
          stepMs,
        });
      }
    }
  }

  const measure = (
    title: string,
    send: (owner: FeedOwner, round: number) => Promise<TestResponse>,
    options: MeasureOptions,
  ) => measureFeed(ctx, owners, title, send, options);

  const read = { status: 200, limit: READ_P95_LIMIT_MS, rounds: FEED_READ_ROUNDS };
  const write = { status: 204, limit: WRITE_P95_LIMIT_MS };

  it(
    'F14 T094 SC-009, N-PERF-01: FD-1 GET /api/feed, 10 пачек по 50 одновременных, 10 000 записей у получателя — все 200, p95 ≤ 300 мс',
    () => measure('FD-1 первая страница', ({ cookie }) => requestFeed(ctx, cookie), read),
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T094 SC-009, N-PERF-01: FD-2 GET /api/feed/count, 10 пачек по 50 одновременных, все 10 000 записей новые — все 200, p95 ≤ 300 мс',
    async () => {
      const first = await requestCount(ctx, owners[0]!.cookie);
      expect(first.json<{ count: number }>().count).toBe(FEED_ENTRIES);

      await measure('FD-2 счётчик', ({ cookie }) => requestCount(ctx, cookie), read);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T094 SC-009, N-PERF-01: FD-3 PUT /api/feed/viewed, 10 пачек по 50 одновременных — все 204, p95 ≤ 500 мс',
    async () => {
      const base = Date.now() - HOUR_MS;

      await measure(
        'FD-3 отметка просмотра',
        ({ cookie }, round) =>
          markViewed(ctx, cookie, { asOf: new Date(base + round * 1_000).toISOString() }),
        { ...write, rounds: FEED_READ_ROUNDS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T094 SC-009, N-PERF-01: 50 одновременных W-4, у каждого 1 450 новых строк — все 200, p95 ≤ 3 с',
    () =>
      measure(
        'W-4 новая запись, 1 450 строк',
        ({ cookie, wishes }) =>
          updateWish(ctx, cookie, wishes[FEED_UPDATE_WISH]!, { description: 'Первая правка' }),
        { status: 200, limit: FEED_MAX_CHANGE_P95_LIMIT_MS },
      ),
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T094 SC-009, N-PERF-01: 50 одновременных W-4, каждая дополняет запись из 1 450 строк — все 200, p95 ≤ 3 с',
    async () => {
      // Запись создаётся вне замера: тест не зависит от предыдущего.
      for (const { cookie, wishes } of owners) {
        const { status } = await timed(() =>
          updateWish(ctx, cookie, wishes[FEED_UPDATE_WISH]!, { description: 'Вторая правка' }),
        );
        expect(status).toBe(200);
      }

      await measure(
        'W-4 дополнение записи, 1 450 строк',
        ({ cookie, wishes }) =>
          updateWish(ctx, cookie, wishes[FEED_UPDATE_WISH]!, { description: 'Третья правка' }),
        { status: 200, limit: FEED_MAX_CHANGE_P95_LIMIT_MS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T094 SC-009, N-PERF-01: 50 одновременных W-5 желания из 50 вишлистов — все 204, p95 ≤ 3 с',
    () =>
      measure(
        'W-5 удаление, 1 450 строк',
        ({ cookie, wishes }) => deleteWish(ctx, cookie, wishes[FEED_DELETE_WISH]!.id),
        { ...write, limit: FEED_MAX_CHANGE_P95_LIMIT_MS },
      ),
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T094 SC-009, N-PERF-01: 50 одновременных L-7 по 50 желаний в вишлист 29 получателей — все 204, p95 ≤ 3 с',
    async () => {
      const added = new Map<FeedOwner, string[]>();
      for (const owner of owners) {
        const rows = await insertFeedWishes(ctx, owner.family, owner.user, FEED_ADDED_WISHES);
        added.set(
          owner,
          rows.map(({ id }) => id),
        );
      }

      await measure(
        'L-7 50 желаний, 1 450 строк',
        (owner) => addWishes(ctx, owner.cookie, owner.lists[FEED_ADD_LIST]!.id, added.get(owner)!),
        { ...write, limit: FEED_MAX_CHANGE_P95_LIMIT_MS },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T094 SC-009, N-PERF-01: 50 одновременных L-8 из вишлиста 29 получателей — все 204, p95 ≤ 500 мс',
    () =>
      measure(
        'L-8 исключение, 29 строк',
        ({ cookie, lists, wishes }) =>
          excludeWish(ctx, cookie, lists[0]!.id, wishes[FEED_EXCLUDE_WISH]!.id),
        write,
      ),
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T094 SC-009, N-PERF-01: 50 одновременных L-12, вишлист открывается 29 получателям — все 204, p95 ≤ 500 мс',
    async () => {
      await ctx.db.delete(wishlistShare).where(
        inArray(
          wishlistShare.wishlistId,
          owners.map(({ lists }) => lists[FEED_OPEN_LIST]!.id),
        ),
      );

      await measure(
        'L-12 открытие 29 получателям',
        ({ cookie, lists, recipients }) =>
          openTo(
            ctx,
            cookie,
            lists[FEED_OPEN_LIST]!.id,
            recipients.map(({ profileId }) => profileId),
          ),
        write,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T094 SC-009, R-11: 50 одновременных W-4 при идущей очистке 300 000 просроченных строк — все 200, p95 ≤ 3 с',
    async () => {
      await ctx.maintenance.idle();
      await fillHistory({
        entries: FEED_EXPIRED_ENTRIES,
        stepMs: 1,
        sources: 1,
        newestMs: Date.now() - 91 * DAY_MS,
      });
      await ctx.db.execute(sql`VACUUM (ANALYZE) ${feedEntry}`);
      const expired = async () => {
        const [row] = await ctx.db
          .select({ value: count() })
          .from(feedEntry)
          .where(sql`${feedEntry.occurredAt} < now() - interval '90 days'`);
        return row!.value;
      };
      expect(await expired()).toBe(FEED_EXPIRED_ROWS);

      const loadBefore = loadNow();
      const cleaningStartedAt = performance.now();
      ctx.maintenance.run();
      const samples = await Promise.all(
        owners.map(({ cookie, wishes }) =>
          timed(() =>
            updateWish(ctx, cookie, wishes[FEED_CLEANUP_WISH]!, { description: 'При очистке' }),
          ),
        ),
      );
      const left = await expired();
      const result = summary(samples);
      reportFeed(
        'W-4 при идущей очистке, 1 450 строк',
        result,
        loadBefore,
        `порог p95 ${FEED_MAX_CHANGE_P95_LIMIT_MS}; просроченных строк ${FEED_EXPIRED_ROWS}, после пачки ${left}`,
      );
      await ctx.maintenance.idle();
      console.info(
        `T094 очистка целиком, срок и предел: ${Math.round(performance.now() - cleaningStartedAt)} мс`,
      );

      expect(samples.map((sample) => sample.status)).toEqual(Array(CONCURRENT).fill(200));
      expect(left, 'очистка закончилась раньше пачки: замер не о ней').toBeGreaterThan(0);
      expect(await expired()).toBe(0);
      expect(ctx.cleanupErrors).toEqual([]);
      expect(result.p95).toBeLessThanOrEqual(FEED_MAX_CHANGE_P95_LIMIT_MS);
    },
    SEED_TIMEOUT_MS,
  );
});

// F14 T103-11, обычный объём (R-10, SC-009): верхние границы docs/nfr.md, раздел 1, — 10 семей × 30
// профилей, 50 владельцев по 500 желаний. Желание — в 2 вишлистах × 29 получателей, история желания —
// одна запись, 58 строк. Изменение пишет 58 строк.
const NORMAL_FAMILIES = 10;
const NORMAL_OWNERS_PER_FAMILY = CONCURRENT / NORMAL_FAMILIES;
const NORMAL_WISHES = 500;
const NORMAL_WISH_LISTS = 2;
const NORMAL_ROWS_PER_CHANGE = NORMAL_WISH_LISTS * (FEED_PROFILES - 1);
const NORMAL_HISTORY_ROWS = CONCURRENT * NORMAL_WISHES * NORMAL_ROWS_PER_CHANGE;
// Верхняя граница среднего объёма (T103-16): желание в 10 вишлистах, 290 строк.
const MIDDLE_WISH_LISTS = 10;
const MIDDLE_ROWS_PER_CHANGE = MIDDLE_WISH_LISTS * (FEED_PROFILES - 1);
// Истории — от 26 часов до 88 дней: запись не дополняется (окно 24 часа) и не просрочена.
const NORMAL_HISTORY_NEWEST_HOURS = 26;
const NORMAL_HISTORY_STEP_MINUTES = 250;

const NORMAL_UPDATE_WISH = 0;
const NORMAL_EXTEND_WISH = 1;
const NORMAL_DELETE_WISH = 2;
const NORMAL_MIDDLE_WISH = 3;

describe('F14 T103-11 обычный объём: W-4, W-5, L-7 по 58 строк ленты, 10 семей × 30 профилей, 50 владельцев по 500 желаний (R-10, SC-009; N-PERF-01)', () => {
  let ctx: CleaningApp;
  const owners: FeedOwner[] = [];

  beforeAll(async () => {
    ctx = await createCleaningApp();
    await resetDb(ctx.db);

    const startedAt = performance.now();
    for (let index = 0; index < NORMAL_FAMILIES; index += 1) {
      const members = await feedFamily(ctx);
      for (const user of members.users.slice(0, NORMAL_OWNERS_PER_FAMILY)) {
        const owner = await feedOwner(ctx, members, user, NORMAL_WISHES, {
          listCount: MIDDLE_WISH_LISTS,
          wishLists: NORMAL_WISH_LISTS,
        });
        await fillOneEntryPerWish(owner);
        owners.push(owner);
      }
    }
    // Одно желание каждого владельца — ещё в 8 вишлистах, без записей ленты о них.
    await insertInBatches(
      owners.flatMap(({ family, lists, wishes }) =>
        lists.slice(NORMAL_WISH_LISTS).map(({ id }) => ({
          wishlistId: id,
          wishId: wishes[NORMAL_MIDDLE_WISH]!.id,
          familyId: family.id,
          position: 1,
        })),
      ),
      (batch) => ctx.db.insert(wishlistItem).values(batch),
    );
    await analyzeFeed(ctx);

    expect(await countRows(ctx)).toBe(NORMAL_HISTORY_ROWS);
    console.info(
      `T103-11 заполнение: ${NORMAL_FAMILIES} семей × ${FEED_PROFILES} профилей, ${CONCURRENT} владельцев по ` +
        `${NORMAL_WISHES} желаний, ${NORMAL_HISTORY_ROWS} строк ленты ` +
        `за ${Math.round(performance.now() - startedAt)} мс`,
    );

    // Прогрев вне замера.
    const warmUp = await Promise.all(owners.map(({ cookie }) => requestCount(ctx, cookie)));
    expect(new Set(warmUp.map(({ statusCode }) => statusCode))).toEqual(new Set([200]));
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await ctx.close();
  }, SEED_TIMEOUT_MS);

  // Каждому получателю — одна запись «изменена цена» о каждом желании владельца, по строке на вишлист.
  async function fillOneEntryPerWish({ family, user, lists }: FeedOwner): Promise<void> {
    const wishLists = lists.slice(0, NORMAL_WISH_LISTS).map(({ id }) => id);
    await ctx.db.execute(sql`
      INSERT INTO feed_entry (entry_id, wishlist_id, wish_id, recipient_profile_id, family_id, type,
                              created_at, occurred_at, changed_fields, live_wish_id)
      SELECT e.entry_id, i.wishlist_id, e.wish_id, e.recipient_profile_id, ${family.id}::uuid,
             'wish_updated', e.at, e.at, ARRAY['price'], e.wish_id
        FROM (SELECT gen_random_uuid() AS entry_id, w.id AS wish_id, s.recipient_profile_id,
                     now() - ${NORMAL_HISTORY_NEWEST_HOURS}::int * interval '1 hour'
                           - w.n * ${NORMAL_HISTORY_STEP_MINUTES}::int * interval '1 minute' AS at
                FROM (SELECT id, row_number() OVER (ORDER BY id) - 1 AS n
                        FROM wish WHERE owner_profile_id = ${user.profileId}::uuid) AS w
               CROSS JOIN (SELECT recipient_profile_id FROM wishlist_share
                            WHERE wishlist_id = ${wishLists[0]}::uuid) AS s) AS e
        JOIN wishlist_item AS i ON i.wish_id = e.wish_id
         AND i.wishlist_id IN (${sql.join(
           wishLists.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})`);
  }

  // Замер и число новых строк ленты на изменение: объём — тот, что в названии.
  async function measureRows(
    title: string,
    send: (owner: FeedOwner) => Promise<TestResponse>,
    options: MeasureOptions,
    newRows: number,
  ): Promise<void> {
    await ctx.maintenance.idle();
    const before = await countRows(ctx);

    await measureFeed(ctx, owners, title, send, options);

    expect((await countRows(ctx)) - before, 'новых строк ленты').toBe(CONCURRENT * newRows);
  }

  it(
    'F14 T103-11 SC-009, N-PERF-01: 50 одновременных W-4, у каждого 58 новых строк — все 200, p95 ≤ 500 мс',
    () =>
      measureRows(
        'обычный объём, W-4 новая запись, 58 строк',
        ({ cookie, wishes }) =>
          updateWish(ctx, cookie, wishes[NORMAL_UPDATE_WISH]!, { description: 'Первая правка' }),
        { status: 200, limit: WRITE_P95_LIMIT_MS },
        NORMAL_ROWS_PER_CHANGE,
      ),
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T103-11 SC-009, N-PERF-01: 50 одновременных W-4, каждая дополняет запись из 58 строк — все 200, p95 ≤ 500 мс',
    async () => {
      // Запись создаётся вне замера.
      for (const { cookie, wishes } of owners) {
        const { status } = await timed(() =>
          updateWish(ctx, cookie, wishes[NORMAL_EXTEND_WISH]!, { description: 'Первая правка' }),
        );
        expect(status).toBe(200);
      }

      await measureRows(
        'обычный объём, W-4 дополнение записи, 58 строк',
        ({ cookie, wishes }) =>
          updateWish(ctx, cookie, wishes[NORMAL_EXTEND_WISH]!, { description: 'Вторая правка' }),
        { status: 200, limit: WRITE_P95_LIMIT_MS },
        0,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T103-11 SC-009, N-PERF-01: 50 одновременных W-5 желания из 2 вишлистов, 58 строк — все 204, p95 ≤ 500 мс',
    () =>
      measureRows(
        'обычный объём, W-5 удаление, 58 строк',
        ({ cookie, wishes }) => deleteWish(ctx, cookie, wishes[NORMAL_DELETE_WISH]!.id),
        { status: 204, limit: WRITE_P95_LIMIT_MS },
        NORMAL_ROWS_PER_CHANGE,
      ),
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T103-11 SC-009, N-PERF-01: 50 одновременных L-7 по 2 желания в вишлист 29 получателей, 58 строк — все 204, p95 ≤ 500 мс',
    async () => {
      const added = new Map<FeedOwner, string[]>();
      for (const owner of owners) {
        const rows = await insertFeedWishes(ctx, owner.family, owner.user, 2);
        added.set(
          owner,
          rows.map(({ id }) => id),
        );
      }

      await measureRows(
        'обычный объём, L-7 2 желания, 58 строк',
        (owner) => addWishes(ctx, owner.cookie, owner.lists[0]!.id, added.get(owner)!),
        { status: 204, limit: WRITE_P95_LIMIT_MS },
        NORMAL_ROWS_PER_CHANGE,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T103-11, T103-16 SC-009, N-PERF-01: 50 одновременных W-4 желания из 10 вишлистов, 290 новых строк — все 200, p95 ≤ 1 с',
    () =>
      measureRows(
        'средний объём, W-4 новая запись, 290 строк',
        ({ cookie, wishes }) =>
          updateWish(ctx, cookie, wishes[NORMAL_MIDDLE_WISH]!, { description: 'Первая правка' }),
        { status: 200, limit: FEED_MIDDLE_CHANGE_P95_LIMIT_MS },
        MIDDLE_ROWS_PER_CHANGE,
      ),
    TEST_TIMEOUT_MS,
  );
});

// F14 T094, SR-5. Желание в 50 вишлистах × 29 получателей с правкой каждый день: 90 записей у
// получателя, 130 500 строк. Запросы идут по одному: замер — о размере истории, а не о нагрузке.
const HISTORY_DAYS = 90;
const HISTORY_ROWS = HISTORY_DAYS * FEED_ROWS_PER_CHANGE;
const HISTORY_FAMILIES = 2;
// Желаний с историей в семье: у получателя 13 500 строк, меньше предела 20 000.
const HISTORY_WISHES_PER_FAMILY = 3;
const HISTORY_EXCLUSIONS = 20;

type QueryTime = { text: string; ms: number };

// Части W-5 по тексту запроса; ожидание блокировок входит в запрос.
const HISTORY_PARTS: [string, RegExp][] = [
  ['блокировка и чтение истории', /^with "locked"/i],
  ['фиксация названия', /^update "feed_entry"/i],
  ['вставка «больше нет»', /^insert into "feed_entry"/i],
  ['COMMIT', /^commit/i],
];

describe('F14 T094 SR-5: W-5 и L-8 желания с историей ленты за 90 дней, 130 500 строк (R-10, SC-009; N-PERF-01)', () => {
  let ctx: CleaningApp;
  const owners: FeedOwner[] = [];
  // Запросы к БД текущего замера, до COMMIT включительно.
  let queries: QueryTime[] | undefined;

  beforeAll(async () => {
    ctx = await createCleaningApp();
    recordQueries();
    await resetDb(ctx.db);

    const startedAt = performance.now();
    for (let index = 0; index < HISTORY_FAMILIES; index += 1) {
      const members = await feedFamily(ctx);
      for (const user of members.users.slice(0, HISTORY_WISHES_PER_FAMILY)) {
        const owner = await feedOwner(ctx, members, user, 1);
        for (const recipient of owner.recipients) {
          await fillFeed(ctx, {
            family: owner.family,
            recipient,
            lists: owner.lists,
            wishId: owner.wishes[0]!.id,
            entries: HISTORY_DAYS,
            // Самая старая запись — 89,5 дня: срок не вышел.
            newestAt: new Date(Date.now() - DAY_MS / 2),
            stepMs: DAY_MS,
          });
        }
        owners.push(owner);
      }
    }
    await analyzeFeed(ctx);
    expect(await countRows(ctx)).toBe(owners.length * HISTORY_ROWS);
    console.info(
      `T094 SR-5 заполнение: ${owners.length} желаний по ${HISTORY_ROWS} строк истории ` +
        `за ${Math.round(performance.now() - startedAt)} мс`,
    );

    // Прогрев вне замера: желание без истории.
    const spare = owners[0]!;
    const [extra] = await insertFeedWishes(ctx, spare.family, spare.user, 1);
    const listId = spare.lists[0]!.id;
    expect((await addWishes(ctx, spare.cookie, listId, [extra!.id])).statusCode).toBe(204);
    expect((await excludeWish(ctx, spare.cookie, listId, extra!.id)).statusCode).toBe(204);
    expect((await deleteWish(ctx, spare.cookie, extra!.id)).statusCode).toBe(204);
    await ctx.maintenance.idle();
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await ctx.close();
  }, SEED_TIMEOUT_MS);

  // Время запросов транзакций: подменяется `query` каждого нового соединения пула.
  function recordQueries(): void {
    ctx.db.$client.on('connect', (client) => {
      const query = Reflect.get(client, 'query') as (...args: unknown[]) => unknown;
      Reflect.set(client, 'query', (...args: unknown[]) => {
        const [config] = args;
        const text = typeof config === 'string' ? config : (config as { text: string }).text;
        const target = queries;
        const startedAt = performance.now();
        const running = query.apply(client, args);
        // Колбэк-форма — запросы вне транзакций: они входят в «прочее».
        if (target && running instanceof Promise) {
          void running.then(
            () => {
              target.push({ text: text.trim(), ms: performance.now() - startedAt });
              // После COMMIT идут запросы очистки.
              if (/^commit/i.test(text.trim())) queries = undefined;
            },
            () => undefined,
          );
        }
        return running;
      });
    });
  }

  async function measureParts(
    send: () => Promise<TestResponse>,
  ): Promise<{ sample: Sample; parts: Record<string, number> }> {
    await ctx.maintenance.idle();
    const recorded: QueryTime[] = [];
    queries = recorded;
    const sample = await timed(send);
    queries = undefined;
    await ctx.maintenance.idle();

    const parts: Record<string, number> = {};
    let rest = sample.ms;
    for (const [name, pattern] of HISTORY_PARTS) {
      const matched = recorded.filter(({ text }) => pattern.test(text));
      expect(matched.length, name).toBeGreaterThan(0);
      const ms = matched.reduce((total, item) => total + item.ms, 0);
      parts[name] = Math.round(ms);
      rest -= ms;
    }
    parts['прочее'] = Math.round(rest);

    return { sample, parts };
  }

  it(
    'F14 T094 SR-5: 20 последовательных L-8 желания с историей, 2 610 строк истории в вишлисте — все 204, p95 ≤ 500 мс',
    async () => {
      const { cookie, lists, wishes } = owners[0]!;
      const loadBefore = loadNow();
      const samples: Sample[] = [];
      for (const { id } of lists.slice(0, HISTORY_EXCLUSIONS)) {
        const { sample } = await measureParts(() => excludeWish(ctx, cookie, id, wishes[0]!.id));
        samples.push(sample);
      }
      const result = summary(samples);
      reportFeed(
        'SR-5 L-8 желания с историей',
        result,
        loadBefore,
        `порог p95 ${WRITE_P95_LIMIT_MS}`,
      );

      expect(samples.map(({ status }) => status)).toEqual(Array(HISTORY_EXCLUSIONS).fill(204));
      expect(ctx.cleanupErrors).toEqual([]);
      expect(result.p95).toBeLessThanOrEqual(WRITE_P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F14 T094, T103-11 SR-5, RK-8: 5 последовательных W-5 желаний со 130 500 строками истории — все 204, вся история зафиксирована; время — в вывод, без порога',
    async () => {
      const measured = owners.slice(1);
      const loadBefore = loadNow();
      const samples: Sample[] = [];
      for (const { cookie, wishes } of measured) {
        const { sample, parts } = await measureParts(() => deleteWish(ctx, cookie, wishes[0]!.id));
        samples.push(sample);
        console.info(
          `T094 SR-5 W-5 части: всего ${Math.round(sample.ms)} мс, ${JSON.stringify(parts)}`,
        );
      }
      const result = summary(samples);
      reportFeed(
        'SR-5 W-5 желания с историей',
        result,
        loadBefore,
        // Исключение из SC-009, принятый риск RK-8 (решение пользователя 2026-12-25).
        'без порога',
      );

      expect(samples.map(({ status }) => status)).toEqual(Array(measured.length).fill(204));
      expect(ctx.cleanupErrors).toEqual([]);
      // Вся история зафиксирована, каждому получателю каждого вишлиста — «больше нет».
      const [row] = await ctx.db
        .select({ value: count() })
        .from(feedEntry)
        .where(and(eq(feedEntry.wishId, measured[0]!.wishes[0]!.id), isNull(feedEntry.liveWishId)));
      expect(row?.value).toBe(HISTORY_ROWS + FEED_ROWS_PER_CHANGE);
    },
    TEST_TIMEOUT_MS,
  );
});

// F14 T103-16, QS-2. Каскад L-5 удаляет всю историю вишлиста. Объём — как в RK-8: 50 желаний одного
// вишлиста с правкой каждый день, 90 записей о каждом у каждого из 29 получателей, 130 500 строк.
// Без порога: спека его не задаёт. Запросы идут по одному.
const LIST_HISTORY_WISHES = 50;
const LIST_HISTORY_ROWS = LIST_HISTORY_WISHES * (FEED_PROFILES - 1) * HISTORY_DAYS;
const LIST_HISTORY_FAMILIES = 2;
// У получателя 4 500 строк на вишлист, вместе 13 500: меньше предела 20 000.
const LIST_HISTORY_LISTS_PER_FAMILY = 3;

describe('F14 T103-16 QS-2: L-5 вишлиста с историей ленты за 90 дней, 130 500 строк (R-3, R-10)', () => {
  let ctx: CleaningApp;
  const owners: FeedOwner[] = [];

  beforeAll(async () => {
    ctx = await createCleaningApp();
    await resetDb(ctx.db);

    const startedAt = performance.now();
    for (let index = 0; index < LIST_HISTORY_FAMILIES; index += 1) {
      const members = await feedFamily(ctx);
      for (const user of members.users.slice(0, LIST_HISTORY_LISTS_PER_FAMILY)) {
        const owner = await feedOwner(ctx, members, user, LIST_HISTORY_WISHES, { listCount: 1 });
        for (const recipient of owner.recipients) {
          for (const { id } of owner.wishes) {
            await fillFeed(ctx, {
              family: owner.family,
              recipient,
              lists: owner.lists,
              wishId: id,
              entries: HISTORY_DAYS,
              // Самая старая запись — 89,5 дня: срок не вышел.
              newestAt: new Date(Date.now() - DAY_MS / 2),
              stepMs: DAY_MS,
            });
          }
        }
        owners.push(owner);
      }
    }
    await analyzeFeed(ctx);
    expect(await countRows(ctx)).toBe(owners.length * LIST_HISTORY_ROWS);
    console.info(
      `T103-16 QS-2 заполнение: ${owners.length} вишлистов по ${LIST_HISTORY_ROWS} строк истории ` +
        `за ${Math.round(performance.now() - startedAt)} мс`,
    );

    // Прогрев вне замера: вишлист без истории.
    const { family, user, cookie } = owners[0]!;
    const [empty] = await ctx.db
      .insert(wishlist)
      .values({ familyId: family.id, ownerProfileId: user.profileId, title: 'Perf feed empty' })
      .returning({ id: wishlist.id });
    expect((await deleteWishlist(ctx, cookie, empty!.id)).statusCode).toBe(204);
    await ctx.maintenance.idle();
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await ctx.close();
  }, SEED_TIMEOUT_MS);

  it(
    'F14 T103-16 QS-2: 6 последовательных L-5 вишлистов со 130 500 строками истории — все 204, вся история удалена; время — в вывод, без порога',
    async () => {
      const loadBefore = loadNow();
      const samples: Sample[] = [];
      for (const { cookie, lists } of owners) {
        const sample = await timed(() => deleteWishlist(ctx, cookie, lists[0]!.id));
        samples.push(sample);
        console.info(`T103-16 QS-2 L-5: ${Math.round(sample.ms)} мс`);
        await ctx.maintenance.idle();
      }
      reportFeed('QS-2 L-5 вишлиста с историей', summary(samples), loadBefore, 'без порога');

      expect(samples.map(({ status }) => status)).toEqual(Array(owners.length).fill(204));
      expect(ctx.cleanupErrors).toEqual([]);
      expect(await countRows(ctx)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );
});

// F14 T094, T103-11, T103-16, SR-2 (RK-6). Пачка запросов одного пользователя, рядом пользователь другой семьи
// открывает пул желаний (W-1). W-4 на одно желание (50 вишлистов × 29 получателей) и L-5, L-12,
// L-13 идут через очередь R-20: порог W-1 — US2.15. L-4, L-14 и L-15 вне очереди: без порога, числа — для
// решения человека (остаток R-20).
// У каждого размера пачки свой владелец: лимит роута — 60 в минуту на пользователя.
const PILE_SIZES = [10, 30, 60];
const PILE_BASELINE_REQUESTS = 50;
const PILE_NEIGHBOUR_WISHES = 50;
// История желания, 20 300 строк: `ANALYZE` пустой `feed_entry` дал бы планы, которых в проде нет.
const PILE_HISTORY_DAYS = 14;
// Долгое изменение — W-5 с историей за 90 дней: одно идёт около 2 с (RK-8).
const LONG_CHANGES = 2;
const LONG_PILE_SIZE = 50;
// L-4, L-14 и L-15 в пачке — по столько; L-14 — 30 в час на пользователя.
const UNQUEUED_PER_ROUTE = 20;

describe('F14 T094, T103-11, T103-16 SR-2: пачка одновременных изменений одного пользователя и запрос другой семьи (US2.15, FR-045, RK-6)', () => {
  let ctx: CleaningApp;
  let neighbourCookie: string;
  const owners: FeedOwner[] = [];
  // Владельцы двух желаний с длинной историей: по одному на семью, строк у получателя меньше 20 000.
  const longOwners: FeedOwner[] = [];
  // Владельцы для пачек L-4, L-14, L-15: желания без истории.
  const unqueuedOwners: FeedOwner[] = [];
  // Причины 500: код или имя ошибки, без текста (C20).
  const failures: string[] = [];

  beforeAll(async () => {
    ctx = await createCleaningApp((error) => {
      failures.push(failureCode(error));
    });
    await resetDb(ctx.db);

    const members = await feedFamily(ctx);
    for (const user of members.users.slice(0, PILE_SIZES.length)) {
      const owner = await feedOwner(ctx, members, user, 1);
      for (const recipient of owner.recipients) {
        await fillFeed(ctx, {
          family: owner.family,
          recipient,
          lists: owner.lists,
          wishId: owner.wishes[0]!.id,
          entries: PILE_HISTORY_DAYS,
          newestAt: new Date(Date.now() - 2 * DAY_MS),
          stepMs: DAY_MS,
        });
      }
      owners.push(owner);
    }
    for (let index = 0; index < LONG_PILES.length; index += 1) {
      const long = await feedFamily(ctx);
      const owner = await feedOwner(ctx, long, long.users[0]!, LONG_CHANGES);
      for (const recipient of owner.recipients) {
        for (const { id } of owner.wishes) {
          await fillFeed(ctx, {
            family: owner.family,
            recipient,
            lists: owner.lists,
            wishId: id,
            entries: HISTORY_DAYS,
            newestAt: new Date(Date.now() - DAY_MS / 2),
            stepMs: DAY_MS,
          });
        }
      }
      longOwners.push(owner);
    }
    const spare = await feedFamily(ctx);
    for (const user of spare.users.slice(0, UNQUEUED_LEADS.length)) {
      unqueuedOwners.push(await feedOwner(ctx, spare, user, LONG_CHANGES));
    }
    const { family, admin } = await createFamily(ctx, { admin: { password: FEED_PASSWORD } });
    await insertFeedWishes(ctx, family, admin, PILE_NEIGHBOUR_WISHES);
    neighbourCookie = await sessionCookie(ctx, admin);
    await analyzeFeed(ctx);
    // Прогрев вне замера.
    expect((await neighbour()).statusCode).toBe(200);
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await ctx.close();
  }, SEED_TIMEOUT_MS);

  function failureCode(error: unknown): string {
    if (!(error instanceof Error)) return 'не Error';
    const cause = error.cause instanceof Error ? error.cause : error;
    const { code } = cause as { code?: unknown };

    return typeof code === 'string' ? code : cause.name;
  }

  function neighbour(): Promise<TestResponse> {
    return ctx.app.inject({
      method: 'GET',
      url: '/api/wishes',
      headers: { cookie: neighbourCookie },
    });
  }

  const countOf = (values: (string | number)[]): Record<string, number> =>
    Object.fromEntries(
      [...Map.groupBy(values, String)].map(([value, list]) => [value, list.length]),
    );
  const statusesOf = (samples: Sample[]) => countOf(samples.map(({ status }) => status));

  it(
    'F14 T094 SR-2: 50 последовательных W-1 другой семьи без пачки — время для сравнения',
    async () => {
      const loadBefore = loadNow();
      const samples: Sample[] = [];
      for (let index = 0; index < PILE_BASELINE_REQUESTS; index += 1) {
        samples.push(await timed(neighbour));
      }
      reportFeed('SR-2 W-1 другой семьи без пачки', summary(samples), loadBefore, 'без порога');

      expect(statusesOf(samples)).toEqual({ 200: PILE_BASELINE_REQUESTS });
    },
    TEST_TIMEOUT_MS,
  );

  // Пачка запросов и W-1 другой семьи рядом с ней; `limit` — порог W-1, мс, `null` — без порога. Первый
  // W-1 стоит в пуле сразу за пачкой. Одного p95 мало: в T095 без очереди первый ждал 5 023 мс, а p95 с
  // сотнями следующих был 13 мс.
  async function measurePile(
    name: string,
    pileRequests: (() => Promise<TestResponse>)[],
    success: number[],
    limit: number | null,
  ): Promise<void> {
    const size = pileRequests.length;
    await ctx.maintenance.idle();
    failures.length = 0;
    const loadBefore = loadNow();
    const startedAt = performance.now();
    const pending = { pile: true };

    const pile = Promise.all(pileRequests.map((request) => timed(request))).finally(() => {
      pending.pile = false;
    });
    // Первый запрос — сразу за пачкой, следующие — один за другим до её окончания.
    const neighbours: Sample[] = [];
    do {
      neighbours.push(await timed(neighbour));
    } while (pending.pile);
    const samples = await pile;
    const totalMs = Math.round(performance.now() - startedAt);
    await ctx.maintenance.idle();

    reportFeed(
      `SR-2 пачка ${size} ${name}`,
      {
        ...summary(samples),
        'вся пачка': totalMs,
        статусы: statusesOf(samples),
        'причины 500': countOf(failures),
      },
      loadBefore,
      'без порога',
    );
    reportFeed(
      `SR-2 W-1 другой семьи при пачке ${size} ${name}`,
      {
        первый: Math.round(neighbours[0]!.ms),
        ...summary(neighbours),
        статусы: statusesOf(neighbours),
      },
      loadBefore,
      limit === null ? 'без порога' : `порог первого и p95 ${limit}`,
    );

    // Замер верен, только если лимит не сработал и изменения выполнены.
    expect(samples.every(({ status }) => success.includes(status) || status === 500)).toBe(true);
    expect(samples.some(({ status }) => success.includes(status))).toBe(true);
    expect(statusesOf(neighbours)).toEqual({ 200: neighbours.length });
    if (limit === null) return;
    expect(neighbours[0]!.ms, 'первый W-1 за пачкой').toBeLessThanOrEqual(limit);
    expect(summary(neighbours).p95).toBeLessThanOrEqual(limit);
  }

  const requests = (size: number, send: (index: number) => Promise<TestResponse>) =>
    Array.from({ length: size }, (_, index) => () => send(index));

  // L-12: вишлист открывается всем получателям.
  const openAll = ({ cookie, lists, recipients }: FeedOwner, index: number) =>
    openTo(
      ctx,
      cookie,
      lists[index % lists.length]!.id,
      recipients.map(({ profileId }) => profileId),
    );
  // L-13: пары «вишлист, получатель» не повторяются — 50 и 29 взаимно просты.
  const closeOne = ({ cookie, lists, recipients }: FeedOwner, index: number) =>
    closeTo(
      ctx,
      cookie,
      lists[index % lists.length]!.id,
      recipients[index % recipients.length]!.profileId,
    );

  const piles = PILE_SIZES.map((size, index) => ({ size, index }));

  it.each(piles)(
    'F14 T094, T103-11 US2.15, FR-045: $size одновременных W-4 одного пользователя на одно желание — первый W-1 другой семьи и p95 ≤ 300 мс; время пачки и число 500 — в вывод',
    async ({ size, index }) => {
      const { cookie, wishes } = owners[index]!;

      await measurePile(
        'W-4',
        requests(size, (edit) =>
          updateWish(ctx, cookie, wishes[0]!, { description: `Правка ${edit}` }),
        ),
        [200],
        READ_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it.each(piles)(
    'F14 T103-11, T103-16 US2.15, FR-045: $size одновременных L-13 одного пользователя, у каждого свой доступ, — первый W-1 другой семьи и p95 ≤ 300 мс; время пачки и число 500 — в вывод',
    async ({ size, index }) => {
      const owner = owners[index]!;

      await measurePile(
        'L-13',
        requests(size, (item) => closeOne(owner, item)),
        [204],
        READ_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it.each(piles)(
    'F14 T103-11, T103-16 US2.15, FR-045: $size одновременных L-12 одного пользователя, каждый открывает вишлист 29 получателям, — первый W-1 другой семьи и p95 ≤ 300 мс; время пачки и число 500 — в вывод',
    async ({ size, index }) => {
      const owner = owners[index]!;
      // Доступов нет: каждый L-12 их создаёт. Вишлистов 50, поэтому в пачке 60 десять повторов.
      await ctx.db.delete(wishlistShare).where(
        inArray(
          wishlistShare.wishlistId,
          owner.lists.map(({ id }) => id),
        ),
      );

      await measurePile(
        'L-12',
        requests(size, (item) => openAll(owner, item)),
        [204],
        READ_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  // Долгие изменения уходят первыми и занимают оба места очереди; пачка ждёт строк, которые они держат.
  const LONG_PILES: {
    name: string;
    send: (owner: FeedOwner, index: number) => Promise<TestResponse>;
  }[] = [
    { name: 'L-12', send: openAll },
    { name: 'L-13', send: closeOne },
    {
      name: 'L-5',
      send: ({ cookie, lists }, index) => deleteWishlist(ctx, cookie, lists[index]!.id),
    },
  ];

  it.each(LONG_PILES.map((pile, index) => ({ ...pile, index })))(
    'F14 T103-16 US2.15, FR-045, QR-1: два W-5 с длинной историей и 50 одновременных $name того же пользователя — первый W-1 другой семьи и p95 ≤ 300 мс; время пачки и число 500 — в вывод',
    async ({ name, send, index }) => {
      const owner = longOwners[index]!;

      await measurePile(
        `два долгих W-5 и ${LONG_PILE_SIZE} ${name}`,
        [
          ...owner.wishes.map(
            ({ id }) =>
              () =>
                deleteWish(ctx, owner.cookie, id),
          ),
          ...requests(LONG_PILE_SIZE, (item) => send(owner, item)),
        ],
        [204],
        READ_P95_LIMIT_MS,
      );
    },
    TEST_TIMEOUT_MS,
  );

  // Изменения предельного объёма, 1 450 строк, рядом с которыми идут L-4, L-14 и L-15.
  const UNQUEUED_LEADS: {
    name: string;
    lead: (owner: FeedOwner) => Promise<(() => Promise<TestResponse>)[]>;
  }[] = [
    {
      name: 'W-4',
      lead: ({ cookie, wishes }) =>
        Promise.resolve(
          wishes.map((item) => () => updateWish(ctx, cookie, item, { description: 'Правка' })),
        ),
    },
    {
      // Оба L-7 — в вишлист, который меняет пачка: L-7 держит его строку.
      name: 'L-7 на 50 желаний',
      lead: async ({ family, user, cookie, lists }) => {
        const batches: string[][] = [];
        for (let index = 0; index < LONG_CHANGES; index += 1) {
          const added = await insertFeedWishes(ctx, family, user, FEED_ADDED_WISHES);
          batches.push(added.map(({ id }) => id));
        }
        return batches.map((ids) => () => addWishes(ctx, cookie, lists[0]!.id, ids));
      },
    },
  ];

  it.each(UNQUEUED_LEADS.map((lead, index) => ({ ...lead, index })))(
    'F14 T103-16 R-20 «Остаток»: два $name предельного объёма и пачка L-4, L-14, L-15 того же пользователя на один вишлист — время W-1 другой семьи и число 500, без порога',
    async ({ name, lead, index }) => {
      const owner = unqueuedOwners[index]!;
      const url = `/api/wishlists/${owner.lists[0]!.id}`;
      const options = { cookie: owner.cookie };
      const leading = await lead(owner);

      await measurePile(
        `два ${name} и по ${UNQUEUED_PER_ROUTE} L-4, L-14, L-15`,
        [
          ...leading,
          ...requests(UNQUEUED_PER_ROUTE, (item) =>
            send(ctx, 'PUT', url, { title: `Perf feed renamed ${item}` }, options),
          ),
          ...requests(UNQUEUED_PER_ROUTE, () =>
            send(ctx, 'POST', `${url}/link`, undefined, options),
          ),
          ...requests(UNQUEUED_PER_ROUTE, () =>
            send(ctx, 'DELETE', `${url}/link`, undefined, options),
          ),
        ],
        [200, 201, 204],
        null,
      );
    },
    TEST_TIMEOUT_MS,
  );
});

// F6 T090. Источник: specs/010-reservations/tasks.md T090; research.md R-9, R-15; spec.md SC-012;
// docs/nfr.md N-PERF-01 (чтение p95 ≤ 300 мс, запись ≤ 500 мс). Только эта часть:
// `RUN_PERF=1 pnpm vitest run --project api performance -t F6`.
// Масштаб: 2 семьи по 30 взрослых профилей; у 25 из них — по детскому профилю: L-16 запрашивают
// 50 разных управляющих. У каждого профиля 500 желаний в 10 вишлистах по 50. Вишлисты 0, 1, 2 и 4
// забронированы полностью, у каждого вишлиста своя активная ссылка. Каждому взрослому открыты по
// 4 вишлиста других взрослых (116 доступов). Профили — фабриками, прочее — пачками многострочных
// INSERT, затем `ANALYZE`.
// Методика — как у T061: пачки по 50 одновременных запросов 50 разных пользователей, p95 — по всем
// запросам замера; одна пачка каждого роута — прогрев вне замера. SH-3: половина читателей — admin
// (ответ с именами), половина — member. G-2 и G-3: ссылка и адрес клиента у каждого запроса свои
// (R-9). G-4 и G-5 не замеряются (R-15). Цели замеров не пересекаются: порядок тестов не важен.
const RESERVATION_FAMILIES = 2;
const RESERVATION_ADULTS_PER_FAMILY = 30;
const RESERVATION_READERS_PER_FAMILY = CONCURRENT / RESERVATION_FAMILIES;
const RESERVATION_LISTS = 10;
const RESERVATION_ITEMS = 50;
const RESERVATION_READ_ROUNDS = 20;
const RESERVATION_WRITE_ROUNDS = 20;
const RESERVATION_BASE_MS = Date.parse('2026-06-01T00:00:00.000Z');
// Номера вишлистов профиля.
const RESERVED_LIST = 0; // SH-3, L-16: дарящие вперемешку — читатель, гость, другие участники
const RESERVED_MINE_LIST = 1; // RS-2: все брони одного читателя или управляющего, самые новые
const RESERVED_SPARE_LIST = 2; // дарящие как в RESERVED_LIST
const FREE_LIST = 3; // RS-1
const CANCEL_LIST = 4; // RS-3: у взрослого — брони читателя, у ребёнка — гостевые
const GUEST_FREE_LISTS = [5, 6, 7, 8, 9]; // G-3
const RESERVATION_FULL_LISTS = [RESERVED_LIST, RESERVED_MINE_LIST, RESERVED_SPARE_LIST];
const RESERVATION_SHARED_LISTS = [RESERVED_LIST, RESERVED_MINE_LIST, FREE_LIST, CANCEL_LIST];
// 110 профилей: 330 ссылок с 50 бронями и 550 — со свободными желаниями; одна пачка — прогрев.
const GUEST_READ_ROUNDS = 5;
const GUEST_WRITE_ROUNDS = 10;
// Фиктивный пароль только для тестов (C14).
const RESERVATION_PASSWORD = 'perf-reservation-password-0001';

type ReservationList = { id: string; wishIds: string[]; reservationIds: string[] };
type Reserver = {
  cookie: string;
  isAdmin: boolean;
  // Вишлисты другого взрослого, открытые читателю, и вишлисты его ребёнка.
  opened: ReservationList[];
  child: ReservationList[];
  childProfileId: string;
};

describe('F6 T090 время ответа броней SH-3, L-16, RS-1…RS-3, G-2, G-3 при 50 бронях в вишлисте (R-15, SC-012; N-PERF-01)', () => {
  let ctx: TestApp;
  const readers: Reserver[] = [];
  // Токены ссылок (C14: в вывод не попадают).
  const reservedLinks: string[] = [];
  const freeLinks: { token: string; wishId: string }[] = [];

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);

    const startedAt = performance.now();
    const wishRows: (typeof wish.$inferInsert)[] = [];
    const listRows: (typeof wishlist.$inferInsert)[] = [];
    const itemRows: (typeof wishlistItem.$inferInsert)[] = [];
    const shareRows: (typeof wishlistShare.$inferInsert)[] = [];
    const linkRows: (typeof shareLink.$inferInsert)[] = [];
    const reservationRows: (typeof reservation.$inferInsert)[] = [];

    // Вишлисты профиля. `reserverOf` — профиль дарящего, null — гость, undefined — желание свободно.
    function addLists(
      family: TestFamily,
      ownerProfileId: string,
      reserverOf: (list: number, item: number) => string | null | undefined,
    ): ReservationList[] {
      return Array.from({ length: RESERVATION_LISTS }, (_, list) => {
        const id = randomUUID();
        const linkId = randomUUID();
        const token = generateToken();
        const wishIds: string[] = [];
        const reservationIds: string[] = [];

        listRows.push({
          id,
          familyId: family.id,
          ownerProfileId,
          title: `Perf reservation wishlist ${list}`,
        });
        linkRows.push({
          id: linkId,
          familyId: family.id,
          wishlistId: id,
          tokenHash: hashToken(token),
        });
        for (let item = 0; item < RESERVATION_ITEMS; item += 1) {
          const wishId = randomUUID();
          const row = wishRow(family, ownerProfileId, list * RESERVATION_ITEMS + item);
          const reserver = reserverOf(list, item);

          wishIds.push(wishId);
          wishRows.push({ id: wishId, ...row });
          itemRows.push({ wishlistId: id, wishId, familyId: family.id, position: item + 1 });
          if (reserver === undefined) continue;

          const reservationId = randomUUID();
          const minutes = item + (list === RESERVED_MINE_LIST ? RESERVATION_ITEMS : 0);
          reservationIds.push(reservationId);
          reservationRows.push({
            id: reservationId,
            familyId: family.id,
            wishId,
            ...(reserver === null
              ? {
                  guestName: `Perf guest ${item}`,
                  guestTokenHash: hashToken(generateToken()),
                  shareLinkId: linkId,
                }
              : { reserverProfileId: reserver }),
            wishTitle: row.title,
            wishFingerprint: wishFingerprint(row),
            createdAt: new Date(RESERVATION_BASE_MS + minutes * 60_000),
          });
        }
        if (RESERVATION_FULL_LISTS.includes(list)) reservedLinks.push(token);
        if (GUEST_FREE_LISTS.includes(list)) freeLinks.push({ token, wishId: wishIds[0] ?? '' });

        return { id, wishIds, reservationIds };
      });
    }

    for (let index = 0; index < RESERVATION_FAMILIES; index += 1) {
      const { family, admin } = await createFamily(ctx, {
        admin: { password: RESERVATION_PASSWORD },
      });
      const users = [admin];
      for (let seat = 1; seat < RESERVATION_ADULTS_PER_FAMILY; seat += 1) {
        users.push(
          await addMember(ctx, family, {
            password: RESERVATION_PASSWORD,
            role: seat % 2 === 0 ? 'admin' : 'member',
          }),
        );
      }
      const at = (seat: number) => {
        const user = users[seat % RESERVATION_ADULTS_PER_FAMILY];
        if (!user) throw new Error('T090: нет профиля');

        return user;
      };
      // Дарящие вперемешку: из 5 желаний — `viewer`, гость и три других участника. Места
      // `seat + 1`…`seat + 28` не включают ни владельца или управляющего, ни читателя.
      const mixed = (viewer: TestUser, seat: number, item: number) => {
        if (item % 5 === 0) return viewer.profileId;
        if (item % 5 === 1) return null;

        return at(seat + 1 + (item % (RESERVATION_ADULTS_PER_FAMILY - 2))).profileId;
      };

      // Читатель вишлистов взрослого `seat` — предыдущее место.
      const adultLists = users.map((user, seat) => {
        const viewer = at(seat + RESERVATION_ADULTS_PER_FAMILY - 1);

        return addLists(family, user.profileId, (list, item) => {
          if (list === RESERVED_MINE_LIST || list === CANCEL_LIST) return viewer.profileId;

          return RESERVATION_FULL_LISTS.includes(list) ? mixed(viewer, seat, item) : undefined;
        });
      });

      users.forEach((user, seat) => {
        adultLists.forEach((lists, ownerSeat) => {
          if (ownerSeat === seat) return;
          for (const list of RESERVATION_SHARED_LISTS) {
            shareRows.push({
              wishlistId: lists[list]?.id ?? '',
              recipientProfileId: user.profileId,
              familyId: family.id,
            });
          }
        });
      });

      for (const [seat, user] of users.slice(0, RESERVATION_READERS_PER_FAMILY).entries()) {
        const child = await createChildProfile(ctx, family, user);
        const childLists = addLists(family, child.profileId, (list, item) => {
          if (list === RESERVED_MINE_LIST) return user.profileId;
          if (list === CANCEL_LIST) return null;

          return RESERVATION_FULL_LISTS.includes(list) ? mixed(user, seat, item) : undefined;
        });

        readers.push({
          cookie: await sessionCookie(ctx, user),
          isAdmin: user.role === 'admin',
          opened: adultLists[(seat + 1) % RESERVATION_ADULTS_PER_FAMILY] ?? [],
          child: childLists,
          childProfileId: child.profileId,
        });
      }
    }

    await insertInBatches(wishRows, (batch) => ctx.db.insert(wish).values(batch));
    await insertInBatches(listRows, (batch) => ctx.db.insert(wishlist).values(batch));
    await insertInBatches(itemRows, (batch) => ctx.db.insert(wishlistItem).values(batch));
    await insertInBatches(shareRows, (batch) => ctx.db.insert(wishlistShare).values(batch));
    await insertInBatches(linkRows, (batch) => ctx.db.insert(shareLink).values(batch));
    await insertInBatches(reservationRows, (batch) => ctx.db.insert(reservation).values(batch));
    await ctx.db.execute(
      sql`ANALYZE profile, wish, wishlist, wishlist_item, wishlist_share, share_link, reservation`,
    );

    expect(readers).toHaveLength(CONCURRENT);
    expect(reservedLinks.length).toBeGreaterThanOrEqual(CONCURRENT * (1 + GUEST_READ_ROUNDS));
    expect(freeLinks.length).toBeGreaterThanOrEqual(CONCURRENT * (1 + GUEST_WRITE_ROUNDS));
    console.info(
      `T090 заполнение: ${RESERVATION_FAMILIES * RESERVATION_ADULTS_PER_FAMILY} взрослых и ` +
        `${readers.length} детских профилей, ${wishRows.length} желаний, ${listRows.length} вишлистов, ` +
        `${shareRows.length} доступов, ${reservationRows.length} броней ` +
        `за ${Math.round(performance.now() - startedAt)} мс`,
    );

    // Прогрев вне замера: пачка 0 каждого роута; замеры идут с пачки 1.
    for (const [send, status] of [
      [listShared, 200],
      [listOfChild, 200],
      [listMine, 200],
      [readAsGuest, 200],
      [reserve, 204],
      [cancelOwn, 204],
      [cancelGuest, 204],
      [reserveAsGuest, 204],
    ] as const) {
      const results = await burst((reader, index) => send(reader, 0, index));
      expect(results.map(({ response }) => response.statusCode)).toEqual(
        Array(CONCURRENT).fill(status),
      );
    }
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  type Send = (reader: Reserver, round: number, index: number) => Promise<TestResponse>;

  function get(url: string, headers: Record<string, string>): Promise<TestResponse> {
    return ctx.app.inject({ method: 'GET', url, headers, remoteAddress: nextIp() });
  }

  function write(
    method: 'POST' | 'DELETE',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ): Promise<TestResponse> {
    return ctx.app.inject({
      method,
      url,
      headers: { ...headers, origin: ctx.config.appUrl },
      remoteAddress: nextIp(),
      ...(payload === undefined ? {} : { payload }),
    });
  }

  function required<T>(value: T | undefined): T {
    if (value === undefined) throw new Error('T090: нет цели запроса');

    return value;
  }

  const listShared: Send = ({ cookie, opened }) =>
    get(`/api/shared-wishlists/${required(opened[RESERVED_LIST]).id}/reservations`, { cookie });

  const listOfChild: Send = ({ cookie, child, childProfileId }) =>
    get(`/api/wishlists/${required(child[RESERVED_LIST]).id}/reservations`, {
      cookie,
      [SELECTED_PROFILE_HEADER]: childProfileId,
    });

  const listMine: Send = ({ cookie }) => get('/api/reservations', { cookie });

  const reserve: Send = ({ cookie, opened }, round) =>
    write(
      'POST',
      '/api/reservations',
      { cookie },
      { wishId: required(opened[FREE_LIST]?.wishIds[round]) },
    );

  const cancelOwn: Send = ({ cookie, opened }, round) =>
    write('DELETE', `/api/reservations/${required(opened[CANCEL_LIST]?.reservationIds[round])}`, {
      cookie,
    });

  const cancelGuest: Send = ({ cookie, child }, round) =>
    write('DELETE', `/api/reservations/${required(child[CANCEL_LIST]?.reservationIds[round])}`, {
      cookie,
    });

  const readAsGuest: Send = (_reader, round, index) =>
    get('/api/public/wishlist/reserved', {
      authorization: `Bearer ${required(reservedLinks[round * CONCURRENT + index])}`,
    });

  const reserveAsGuest: Send = (_reader, round, index) => {
    const { token, wishId } = required(freeLinks[round * CONCURRENT + index]);

    return write(
      'POST',
      '/api/public/reservations',
      { authorization: `Bearer ${token}` },
      { wishId, guestName: `Perf guest ${index}`, reservationToken: generateToken() },
    );
  };

  // Пачка: 50 одновременных запросов, по одному от каждого пользователя или гостя.
  function burst(send: (reader: Reserver, index: number) => Promise<TestResponse>) {
    return Promise.all(
      readers.map(async (reader, index) => {
        const startedAt = performance.now();
        const response = await send(reader, index);

        return { reader, response, ms: performance.now() - startedAt };
      }),
    );
  }

  // Замер: `rounds` пачек подряд после прогрева, все ответы — `status`, p95 всех запросов ≤ `limit`.
  async function measure(title: string, rounds: number, send: Send, status: number, limit: number) {
    const results: Awaited<ReturnType<typeof burst>> = [];
    for (let round = 1; round <= rounds; round += 1) {
      results.push(...(await burst((reader, index) => send(reader, round, index))));
    }
    const samples = results.map(({ response, ms }) => ({ status: response.statusCode, ms }));
    const result = summary(samples);

    // Числа замера — в вывод прогона для `docs/process-log.md`. Данных пользователей нет.
    console.info(`T090 ${title}: ${JSON.stringify(result)} мс (порог p95 ${limit})`);
    expect(samples.map((sample) => sample.status)).toEqual(Array(rounds * CONCURRENT).fill(status));
    expect(result.p95).toBeLessThanOrEqual(limit);

    return results;
  }

  async function reservationCount(): Promise<number> {
    const [row] = await ctx.db.select({ value: count() }).from(reservation);

    return row?.value ?? 0;
  }

  // Число броней каждого состояния в ответе SH-3 или L-16.
  function states(response: TestResponse): Record<string, number> {
    const result: Record<string, number> = {};
    const { reservations } = response.json<
      SharedReservationsResponse | WishlistReservationsResponse
    >();
    for (const { state } of reservations) result[state] = (result[state] ?? 0) + 1;

    return result;
  }

  const NAMED_STATES = { mine: 10, takenByGuest: 10, takenByMember: 30 };

  it(
    'F6 T090 SC-012, N-PERF-01: SH-3 GET /api/shared-wishlists/:wishlistId/reservations, 20 пачек по 50 одновременных запросов 50 пользователей — все 200 по 50 броней, p95 ≤ 300 мс',
    async () => {
      const results = await measure(
        'SH-3 брони открытого вишлиста',
        RESERVATION_READ_ROUNDS,
        listShared,
        200,
        READ_P95_LIMIT_MS,
      );

      for (const { reader, response } of results) {
        expect(states(response)).toEqual(reader.isAdmin ? NAMED_STATES : { mine: 10, taken: 40 });
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F6 T090 SC-012, N-PERF-01: L-16 GET /api/wishlists/:wishlistId/reservations, 20 пачек по 50 одновременных запросов 50 управляющих — все 200 по 50 броней с именами, p95 ≤ 300 мс',
    async () => {
      const results = await measure(
        'L-16 брони вишлиста ребёнка',
        RESERVATION_READ_ROUNDS,
        listOfChild,
        200,
        READ_P95_LIMIT_MS,
      );

      for (const { response } of results) expect(states(response)).toEqual(NAMED_STATES);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F6 T090 SC-012, N-PERF-01, N-PERF-04: RS-2 GET /api/reservations, 20 пачек по 50 одновременных запросов 50 пользователей — все 200, 50 броней на странице, p95 ≤ 300 мс',
    async () => {
      const results = await measure(
        'RS-2 «Мои брони»',
        RESERVATION_READ_ROUNDS,
        listMine,
        200,
        READ_P95_LIMIT_MS,
      );

      for (const { response } of results) {
        const { reservations, nextCursor } = response.json<MyReservationsResponse>();

        expect(reservations).toHaveLength(MY_RESERVATIONS_PAGE_SIZE);
        expect(nextCursor).not.toBeNull();
        expect(
          reservations.every((item) => item.status === 'available' && !item.changed),
          'видимые желания без пометки «изменено»',
        ).toBe(true);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F6 T090 SC-012, N-PERF-01: G-2 GET /api/public/wishlist/reserved, 5 пачек по 50 одновременных запросов, у каждого своя ссылка и адрес — все 200 по 50 желаний, p95 ≤ 300 мс',
    async () => {
      const results = await measure(
        'G-2 занятые желания для гостя',
        GUEST_READ_ROUNDS,
        readAsGuest,
        200,
        READ_P95_LIMIT_MS,
      );

      for (const { response } of results) {
        expect(response.json<ReservedWishesResponse>().wishIds).toHaveLength(RESERVATION_ITEMS);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F6 T090 SC-012, N-PERF-01: RS-1 POST /api/reservations, 20 пачек по 50 одновременных запросов 50 пользователей на свободные желания — все 204, p95 ≤ 500 мс',
    async () => {
      const before = await reservationCount();

      await measure(
        'RS-1 бронь участника',
        RESERVATION_WRITE_ROUNDS,
        reserve,
        204,
        WRITE_P95_LIMIT_MS,
      );
      expect(await reservationCount()).toBe(before + RESERVATION_WRITE_ROUNDS * CONCURRENT);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F6 T090 SC-012, N-PERF-01: RS-3 DELETE /api/reservations/:reservationId, пачки по 50 одновременных запросов 50 пользователей: 20 пачек своих броней, 20 — гостевых у ребёнка — все 204, p95 ≤ 500 мс',
    async () => {
      const before = await reservationCount();

      await measure(
        'RS-3 отмена своей брони',
        RESERVATION_WRITE_ROUNDS,
        cancelOwn,
        204,
        WRITE_P95_LIMIT_MS,
      );
      await measure(
        'RS-3 отмена гостевой брони',
        RESERVATION_WRITE_ROUNDS,
        cancelGuest,
        204,
        WRITE_P95_LIMIT_MS,
      );
      expect(await reservationCount()).toBe(before - 2 * RESERVATION_WRITE_ROUNDS * CONCURRENT);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F6 T090 SC-012, N-PERF-01: G-3 POST /api/public/reservations, 10 пачек по 50 одновременных запросов на свободные желания, у каждого своя ссылка и адрес — все 204, p95 ≤ 500 мс',
    async () => {
      const before = await reservationCount();

      await measure('G-3 бронь гостя', GUEST_WRITE_ROUNDS, reserveAsGuest, 204, WRITE_P95_LIMIT_MS);
      expect(await reservationCount()).toBe(before + GUEST_WRITE_ROUNDS * CONCURRENT);
    },
    TEST_TIMEOUT_MS,
  );
});

// F9 T055, T056. Источник: specs/011-gift-history/tasks.md T055, T056; research.md R-3, R-17, S-5; spec.md
// SC-010, FR-004; docs/nfr.md N-PERF-01, N-PERF-04; P-35, P-44, P-47. Только эта часть:
// `RUN_PERF=1 pnpm vitest run --project api performance -t F9`.
// Даты — прошлые относительно любого прогона, у «первого запроса после выпуска» событие ежегодное:
// часы не подменяются. Профили — фабриками, прочее — пачками INSERT, затем `ANALYZE`. В выводе — load
// average: на занятой машине числа недействительны (P-35).
const ARCHIVE_COUNT_FROM = '2026-01-01';
const ARCHIVE_EVENT_DATE = '2026-03-15';
const ARCHIVE_OPENED_AT = new Date('2026-01-01T12:00:00.000Z');
const ARCHIVE_PROFILES = 30;
// Фиктивный пароль только для тестов (C14).
const ARCHIVE_PASSWORD = 'perf-archive-password-0001';

function reportArchive(title: string, value: object, loadBefore: number, note: string): void {
  console.info(
    `F9 ${title}: ${JSON.stringify(value)} мс (${note}); ` +
      `load average ${loadBefore.toFixed(1)} → ${loadNow().toFixed(1)}`,
  );
}

async function archiveUsers(ctx: TestApp): Promise<{ family: TestFamily; users: TestUser[] }> {
  const { family, admin } = await createFamily(ctx, { admin: { password: ARCHIVE_PASSWORD } });
  const users = [admin];
  for (let seat = 1; seat < ARCHIVE_PROFILES; seat += 1) {
    users.push(await addMember(ctx, family, { password: ARCHIVE_PASSWORD }));
  }

  return { family, users };
}

// Дата через `days` дней после `from`.
function shiftDay(from: string, days: number): string {
  return new Date(Date.parse(`${from}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

// 2 семьи × 30 взрослых. У каждого 500 желаний, 120 архивных вишлистов по 50 желаний, открытых
// остальным 29, и 500 подаренных броней других участников: у читателя SH-4 — 3 480 вишлистов.
const HISTORY_READ_FAMILIES = 2;
const HISTORY_READ_LISTS = 120;
const HISTORY_READ_ITEMS = 50;
const HISTORY_READ_ROUNDS = 20;
const HISTORY_CANCEL_ROUNDS = 20;

describe('F9 T055 время ответа архива L-17, SH-4, «Подаренных» RS-4 и «Не подарил(а)» RS-3 (R-17, SC-010; N-PERF-01, N-PERF-04)', () => {
  let ctx: TestApp;
  const readers: { cookie: string; giftedIds: string[] }[] = [];

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);

    const wishRows: (typeof wish.$inferInsert)[] = [];
    const listRows: (typeof wishlist.$inferInsert)[] = [];
    const itemRows: (typeof wishlistItem.$inferInsert)[] = [];
    const shareRows: (typeof wishlistShare.$inferInsert)[] = [];
    const reservationRows: (typeof reservation.$inferInsert)[] = [];
    const gifted = new Map<string, string[]>();

    for (let index = 0; index < HISTORY_READ_FAMILIES; index += 1) {
      const { family, users } = await archiveUsers(ctx);
      for (const [seat, owner] of users.entries()) {
        const others = users.filter((user) => user !== owner);
        const wishIds = Array.from({ length: WISHES_PER_PROFILE }, () => randomUUID());
        wishIds.forEach((id, item) => {
          const row = wishRow(family, owner.profileId, item);
          const giver = others[(item + seat) % others.length]!.profileId;
          const reservationId = randomUUID();
          wishRows.push({ id, ...row });
          reservationRows.push({
            id: reservationId,
            familyId: family.id,
            wishId: id,
            reserverProfileId: giver,
            wishTitle: row.title,
            wishFingerprint: wishFingerprint(row),
            createdAt: new Date(ARCHIVE_OPENED_AT.getTime() + (item * 60 + seat) * 60_000),
            status: 'gifted',
          });
          gifted.set(giver, [...(gifted.get(giver) ?? []), reservationId]);
        });
        for (let list = 0; list < HISTORY_READ_LISTS; list += 1) {
          const id = randomUUID();
          // По три вишлиста на день: страницы режет и равный день архива.
          const eventDate = shiftDay(ARCHIVE_EVENT_DATE, -Math.floor(list / 3));
          listRows.push({
            id,
            familyId: family.id,
            ownerProfileId: owner.profileId,
            title: `Perf archived wishlist ${list}`,
            status: 'archived',
            countFrom: shiftDay(eventDate, -30),
            archiveOn: shiftDay(eventDate, 7),
            archivedEventTitle: 'Perf event',
            archivedEventDate: eventDate,
          });
          for (let item = 0; item < HISTORY_READ_ITEMS; item += 1) {
            itemRows.push({
              wishlistId: id,
              wishId: wishIds[(list * HISTORY_READ_ITEMS + item) % WISHES_PER_PROFILE]!,
              familyId: family.id,
              position: item + 1,
              addedOn: ARCHIVE_COUNT_FROM,
            });
          }
          for (const { profileId } of others) {
            shareRows.push({
              wishlistId: id,
              recipientProfileId: profileId,
              familyId: family.id,
              createdAt: ARCHIVE_OPENED_AT,
            });
          }
        }
      }
      for (const user of users.slice(0, CONCURRENT / HISTORY_READ_FAMILIES)) {
        readers.push({
          cookie: await sessionCookie(ctx, user),
          giftedIds: gifted.get(user.profileId) ?? [],
        });
      }
    }

    await insertInBatches(wishRows, (batch) => ctx.db.insert(wish).values(batch));
    await insertInBatches(listRows, (batch) => ctx.db.insert(wishlist).values(batch));
    await insertInBatches(itemRows, (batch) => ctx.db.insert(wishlistItem).values(batch));
    await insertInBatches(shareRows, (batch) => ctx.db.insert(wishlistShare).values(batch));
    await insertInBatches(reservationRows, (batch) => ctx.db.insert(reservation).values(batch));
    await ctx.db.execute(
      sql`ANALYZE profile, wish, wishlist, wishlist_item, wishlist_share, reservation`,
    );
    expect(readers).toHaveLength(CONCURRENT);
    console.info(
      `F9 T055 заполнение: ${wishRows.length} желаний, ${listRows.length} архивных вишлистов, ` +
        `${itemRows.length} строк состава, ${shareRows.length} доступов, ${reservationRows.length} «подарено»`,
    );
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  const get = (url: string, cookie: string) => send(ctx, 'GET', url, undefined, { cookie });

  // Пачка 0 — прогрев вне замера.
  async function measure(
    title: string,
    rounds: number,
    request: (reader: number, round: number) => Promise<TestResponse>,
    status: number,
    limit: number,
  ): Promise<TestResponse[]> {
    const samples: Sample[] = [];
    const responses: TestResponse[] = [];
    const loadBefore = loadNow();
    for (let round = 0; round <= rounds; round += 1) {
      const results = await Promise.all(
        readers.map((_, reader) =>
          timed(async () => {
            const response = await request(reader, round);
            if (round > 0) responses.push(response);

            return response;
          }),
        ),
      );
      if (round > 0) samples.push(...results);
    }
    const result = summary(samples);
    reportArchive(`T055 ${title}`, result, loadBefore, `порог p95 ${limit}`);
    expect(new Set(samples.map((sample) => sample.status))).toEqual(new Set([status]));
    expect(result.p95).toBeLessThanOrEqual(limit);

    return responses;
  }

  it.each([
    ['L-17 GET /api/wishlists/archive', '/api/wishlists/archive', 'wishlists', 50, 20],
    [
      'SH-4 GET /api/shared-wishlists/archive',
      '/api/shared-wishlists/archive',
      'wishlists',
      50,
      50,
    ],
    ['RS-4 GET /api/reservations/gifted', '/api/reservations/gifted', 'reservations', 50, 50],
  ] as const)(
    'F9 T055 SC-010, N-PERF-01, N-PERF-04: %s, первая и третья страницы, по 20 пачек из 50 одновременных запросов 50 пользователей — все 200, p95 ≤ 300 мс',
    async (title, url, key, firstSize, thirdSize) => {
      type Page = Record<typeof key, { id: string }[]> & { nextCursor: string | null };
      const page = (response: TestResponse) => response.json<Page>();

      const first = await measure(
        `${title}, первая страница`,
        HISTORY_READ_ROUNDS,
        (reader) => get(url, readers[reader]!.cookie),
        200,
        READ_P95_LIMIT_MS,
      );
      for (const response of first) expect(page(response)[key]).toHaveLength(firstSize);

      const cursors = await Promise.all(
        readers.map(async ({ cookie }) => {
          let next = url as string;
          for (let skipped = 0; skipped < 2; skipped += 1) {
            const { nextCursor } = page(await get(next, cookie));
            expect(nextCursor).not.toBeNull();
            next = `${url}?cursor=${encodeURIComponent(nextCursor ?? '')}`;
          }

          return next;
        }),
      );
      const third = await measure(
        `${title}, третья страница`,
        HISTORY_READ_ROUNDS,
        (reader) => get(cursors[reader]!, readers[reader]!.cookie),
        200,
        READ_P95_LIMIT_MS,
      );
      for (const response of third) expect(page(response)[key]).toHaveLength(thirdSize);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F9 T055 SC-010, N-PERF-01: RS-3 DELETE /api/reservations/:reservationId подаренной брони, 20 пачек по 50 одновременных запросов 50 пользователей — все 204, брони удалены, p95 ≤ 500 мс',
    async () => {
      const left = async () =>
        (await ctx.db.select({ value: count() }).from(reservation))[0]?.value ?? 0;
      const before = await left();

      await measure(
        'RS-3 «Не подарил(а)»',
        HISTORY_CANCEL_ROUNDS,
        (reader, round) => {
          const { cookie, giftedIds } = readers[reader]!;

          return send(ctx, 'DELETE', `/api/reservations/${giftedIds[round]}`, undefined, {
            cookie,
          });
        },
        204,
        WRITE_P95_LIMIT_MS,
      );
      expect(await left()).toBe(before - CONCURRENT * (1 + HISTORY_CANCEL_ROUNDS));
    },
    TEST_TIMEOUT_MS,
  );
});

// Переход R-17: у владельца 50 вишлистов, в каждом все 500 его желаний, 500 активных броней (каждая
// пятая — гостевая), каждый вишлист открыт 29 участникам и по ссылке. Замер — первый запрос семьи,
// EV-1; переход бывает один раз, поэтому у каждого замера своя семья.
const TRANSITION_LISTS = WISHLIST_LIMIT;
const TRANSITION_WARM_UP = 1;
const TRANSITION_FAMILIES = 10;
const TRANSITION_DAYS_FAMILIES = 5;
const TRANSITION_LIMIT_MS = 500;
// T056: 30 запросов семьи в момент перехода и 30 другой семьи, пять пачек.
const ARRIVAL_ROUNDS = 5;
// Первый запрос после выпуска: 30 профилей × 50 вишлистов, `archive_on` не рассчитан (R-2).
const RELEASE_FAMILIES = 5;
// То, что приложение запрашивает при открытии: читают вишлисты, доступы, брони и ленту.
const ARRIVAL_ROUTES = [
  '/api/wishlists',
  '/api/shared-wishlists',
  '/api/wishlists/archive',
  '/api/reservations',
  '/api/feed/count',
];

describe('F9 T055, T056 переход в архив: время первого запроса и пачка запросов семьи (R-3, R-17, S-5; FR-004)', () => {
  type ArchiveFamily = { family: TestFamily; users: TestUser[]; cookies: string[] };
  let ctx: TestApp;
  const sameDay: ArchiveFamily[] = [];
  const manyDays: ArchiveFamily[] = [];
  const arrivals: ArchiveFamily[] = [];
  const released: ArchiveFamily[] = [];
  let settled: ArchiveFamily;

  // `eventDates` — разовые события владельца по кругу его вишлистов.
  async function dueFamily(eventDates: readonly string[]): Promise<ArchiveFamily> {
    const { family, users } = await archiveUsers(ctx);
    const [owner, ...recipients] = users as [TestUser, ...TestUser[]];
    const by = { familyId: family.id, ownerProfileId: owner.profileId };
    const events = eventDates.map((date, index) => ({
      id: randomUUID(),
      familyId: family.id,
      profileId: owner.profileId,
      type: 'custom',
      title: `Perf event ${index}`,
      date,
      yearly: false,
    }));
    const wishes = Array.from({ length: WISHES_PER_PROFILE }, (_, index) => ({
      id: randomUUID(),
      ...wishRow(family, owner.profileId, index),
    }));
    const lists = Array.from({ length: TRANSITION_LISTS }, (_, index) => {
      const { id: eventId, date } = events[index % events.length]!;

      return {
        id: randomUUID(),
        ...by,
        title: `Perf wishlist ${index}`,
        eventId,
        countFrom: ARCHIVE_COUNT_FROM,
        archiveOn: shiftDay(date, 7),
      };
    });
    const links = lists.map(({ id }) => ({
      id: randomUUID(),
      familyId: family.id,
      wishlistId: id,
      tokenHash: hashToken(generateToken()),
      createdAt: ARCHIVE_OPENED_AT,
    }));

    await ctx.db.insert(event).values(events);
    await ctx.db.insert(wish).values(wishes);
    await ctx.db.insert(wishlist).values(lists);
    await insertInBatches(
      lists.flatMap((list) =>
        wishes.map(({ id }, index) => ({
          wishlistId: list.id,
          wishId: id,
          familyId: family.id,
          position: index + 1,
          addedOn: ARCHIVE_COUNT_FROM,
        })),
      ),
      (batch) => ctx.db.insert(wishlistItem).values(batch),
    );
    await ctx.db.insert(wishlistShare).values(
      lists.flatMap((list) =>
        recipients.map(({ profileId }) => ({
          wishlistId: list.id,
          recipientProfileId: profileId,
          familyId: family.id,
          createdAt: ARCHIVE_OPENED_AT,
        })),
      ),
    );
    await ctx.db.insert(shareLink).values(links);
    await ctx.db.insert(reservation).values(
      wishes.map((row, index) => ({
        familyId: family.id,
        wishId: row.id,
        ...(index % 5 === 0
          ? {
              guestName: `Perf guest ${index}`,
              guestTokenHash: hashToken(generateToken()),
              shareLinkId: links[index % links.length]!.id,
            }
          : { reserverProfileId: recipients[index % recipients.length]!.profileId }),
        wishTitle: row.title,
        wishFingerprint: wishFingerprint(row),
        createdAt: ARCHIVE_OPENED_AT,
      })),
    );

    return withCookies(family, users);
  }

  // 30 профилей × 50 вишлистов с 50 ежегодными событиями в разные дни: в семье до 365 разных дней архива.
  async function releasedFamily(): Promise<ArchiveFamily> {
    const { family, users } = await archiveUsers(ctx);
    const events = users.flatMap(({ profileId }, seat) =>
      Array.from({ length: EVENT_LIMIT }, (_, index) => ({
        id: randomUUID(),
        familyId: family.id,
        profileId,
        type: 'birthday',
        title: `Perf event ${index}`,
        date: shiftDay('1990-01-01', (seat * EVENT_LIMIT + index * 7) % 365),
        yearly: true,
      })),
    );
    await insertInBatches(events, (batch) => ctx.db.insert(event).values(batch));
    await insertInBatches(
      events.map(({ id, profileId }, index) => ({
        familyId: family.id,
        ownerProfileId: profileId,
        title: `Perf wishlist ${index}`,
        eventId: id,
        archiveOn: null,
      })),
      (batch) => ctx.db.insert(wishlist).values(batch),
    );

    return withCookies(family, users);
  }

  async function withCookies(family: TestFamily, users: TestUser[]): Promise<ArchiveFamily> {
    const cookies: string[] = [];
    for (const user of users) cookies.push(await sessionCookie(ctx, user));

    return { family, users, cookies };
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);

    const oneDay = [ARCHIVE_EVENT_DATE];
    const days = Array.from({ length: EVENT_LIMIT }, (_, index) =>
      shiftDay(ARCHIVE_EVENT_DATE, index),
    );
    for (let index = 0; index < TRANSITION_WARM_UP + TRANSITION_FAMILIES; index += 1) {
      sameDay.push(await dueFamily(oneDay));
    }
    for (let index = 0; index < TRANSITION_DAYS_FAMILIES; index += 1) {
      manyDays.push(await dueFamily(days));
    }
    for (let index = 0; index < ARRIVAL_ROUNDS; index += 1) arrivals.push(await dueFamily(oneDay));
    for (let index = 0; index < RELEASE_FAMILIES; index += 1) released.push(await releasedFamily());
    await ctx.db.execute(
      sql`ANALYZE profile, event, wish, wishlist, wishlist_item, wishlist_share, share_link, reservation`,
    );

    // Прогрев вне замера: переход одной семьи и роуты пачки; она же — «другая семья» T056.
    settled = sameDay.shift()!;
    expect((await visit(settled)).status).toBe(200);
    for (const samples of await Promise.all([arrive(settled), arrive(settled)])) {
      expect(samples.every(({ status }) => status === 200)).toBe(true);
    }
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  const get = (cookie: string, url: string) =>
    timed(() => send(ctx, 'GET', url, undefined, { cookie }));
  const visit = ({ cookies }: ArchiveFamily) => get(cookies[1]!, '/api/events');
  // По одному запросу от каждого из 30 участников.
  const arrive = ({ cookies }: ArchiveFamily) =>
    Promise.all(
      cookies.map((cookie, index) => get(cookie, ARRIVAL_ROUTES[index % ARRIVAL_ROUTES.length]!)),
    );

  async function stateOf({ family }: ArchiveFamily) {
    const lists = await ctx.db
      .select({ status: wishlist.status, archiveOn: wishlist.archiveOn })
      .from(wishlist)
      .where(eq(wishlist.familyId, family.id));
    const gifts = await ctx.db
      .select({ status: reservation.status })
      .from(reservation)
      .where(eq(reservation.familyId, family.id));

    return {
      archived: lists.filter(({ status }) => status === 'archived').length,
      undated: lists.filter(({ archiveOn }) => archiveOn === null).length,
      gifted: gifts.filter(({ status }) => status === 'gifted').length,
    };
  }

  const ARCHIVED = { archived: TRANSITION_LISTS, undated: 0, gifted: WISHES_PER_PROFILE };

  // Первый запрос каждой семьи и следующий за ним.
  async function firstVisits(families: ArchiveFamily[], title: string, note: string) {
    const loadBefore = loadNow();
    const first: Sample[] = [];
    const next: Sample[] = [];
    for (const family of families) {
      first.push(await visit(family));
      next.push(await visit(family));
    }
    reportArchive(`T055 ${title}`, summary(first), loadBefore, note);
    reportArchive(`T055 ${title}, следующий запрос`, summary(next), loadBefore, 'без порога');
    expect([...first, ...next].every(({ status }) => status === 200)).toBe(true);

    return summary(first);
  }

  it(
    'F9 T055 SC-010, R-17: первый запрос семьи в день архива — 50 вишлистов по 500 желаний, 500 броней — 200, всё в архиве и подарено, ≤ 500 мс',
    async () => {
      const result = await firstVisits(
        sameDay,
        'переход 50 вишлистов × 500 желаний, 500 броней, один день',
        `порог ${TRANSITION_LIMIT_MS}`,
      );

      for (const family of sameDay) expect(await stateOf(family)).toEqual(ARCHIVED);
      expect(result.p95).toBeLessThanOrEqual(TRANSITION_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F9 T055 R-4, R-17: то же, но у вишлистов 50 разных дней архива: семья долго не заходила — всё в архиве и подарено; время — в вывод, без порога',
    async () => {
      await firstVisits(
        manyDays,
        'переход 50 вишлистов × 500 желаний, 500 броней, 50 дней',
        'без порога',
      );

      for (const family of manyDays) expect(await stateOf(family)).toEqual(ARCHIVED);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F9 T055 R-2, R-17: первый запрос семьи после выпуска — 30 профилей × 50 вишлистов, дни архива не рассчитаны — 200, дни рассчитаны, в архиве ничего; ≤ 500 мс',
    async () => {
      const result = await firstVisits(
        released,
        'первый запрос после выпуска, 1 500 вишлистов',
        `порог ${TRANSITION_LIMIT_MS}`,
      );

      for (const family of released) {
        expect(await stateOf(family)).toEqual({ archived: 0, undated: 0, gifted: 0 });
      }
      expect(result.p95).toBeLessThanOrEqual(TRANSITION_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'F9 T056 S-5, FR-004, P-44: 30 одновременных запросов семьи в момент перехода и сразу за ними 30 другой семьи, 5 пачек — все 200, переход один, после пачки пул свободен, p95 другой семьи ≤ 300 мс; занятые соединения во время перехода — в вывод',
    async () => {
      const pool = ctx.db.$client;
      const loadBefore = loadNow();
      const own: Sample[] = [];
      const others: Sample[] = [];
      const baseline: Sample[] = [];
      const pools: object[] = [];

      for (const family of arrivals) {
        // Та же нагрузка без перехода: обе «семьи» — уже перешедшая.
        baseline.push(...(await Promise.all([arrive(settled), arrive(settled)])).flat());

        let maxWaiting = 0;
        const watch = setInterval(() => {
          maxWaiting = Math.max(maxWaiting, pool.waitingCount);
        }, 1);
        const running = { own: true };
        const { result, queries } = await withQueries(async () => {
          const first = arrive(family).finally(() => {
            running.own = false;
          });
          const second = arrive(settled).then((samples) => {
            // Другая семья ответила: сколько соединений держит семья с переходом.
            pools.push({
              'переход идёт': running.own,
              занято: pool.totalCount - pool.idleCount,
              'в очереди': pool.waitingCount,
            });

            return samples;
          });

          return Promise.all([first, second]);
        });
        clearInterval(watch);
        own.push(...result[0]);
        others.push(...result[1]);
        pools.push({ 'очередь, максимум': maxWaiting });

        expect(queries.filter((text) => /\bpg_advisory_xact_lock\(/.test(text))).toHaveLength(1);
        expect(await stateOf(family)).toEqual(ARCHIVED);
        expect({ waiting: pool.waitingCount, busy: pool.totalCount - pool.idleCount }).toEqual({
          waiting: 0,
          busy: 0,
        });
      }

      reportArchive(
        'T056 30 + 30 запросов без перехода',
        summary(baseline),
        loadBefore,
        'сравнение',
      );
      reportArchive('T056 30 запросов семьи с переходом', summary(own), loadBefore, 'без порога');
      reportArchive(
        'T056 30 запросов другой семьи',
        summary(others),
        loadBefore,
        `порог p95 ${READ_P95_LIMIT_MS}`,
      );
      console.info(`F9 T056 пул: ${JSON.stringify(pools)}`);
      expect([...own, ...others].every(({ status }) => status === 200)).toBe(true);
      expect(summary(others).p95).toBeLessThanOrEqual(READ_P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );
});
