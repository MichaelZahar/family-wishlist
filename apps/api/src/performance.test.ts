import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import {
  EVENT_LIMIT,
  INVITATION_HISTORY_PAGE_SIZE,
  WISH_POOL_PAGE_SIZE,
  WISHLIST_LIMIT,
  WISHLIST_WISHES_PAGE_SIZE,
  type EventsResponse,
  type InvitationHistoryResponse,
  type MembersResponse,
  type Wish,
  type Wishlist,
  type WishlistPoolResponse,
  type WishlistsResponse,
  type WishlistWishesResponse,
  type WishPoolResponse,
  type WishWishlistsResponse,
} from '@family-wishlist/shared';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { event, wish, wishlist, wishlistItem } from './db/schema/index.js';
import { createTestApp, type TestApp } from './test/app.js';
import {
  addMember,
  createFamily,
  createInvitation,
  INVITATION_TTL_MS,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from './test/factories.js';
import type { TestResponse } from './test/http.js';

// T074. Источник: specs/001-auth-family/tasks.md T074; spec.md SC-010 — вход, регистрация
// и принятие приглашения отвечают за ≤ 1 с для 95% попыток при 50 одновременных пользователях;
// docs/nfr.md N-PERF-01, исключение для операций с хешированием пароля: p95 ≤ 1 с.
// В `pnpm test` файл не входит: `vitest.config.ts` включает его только при `RUN_PERF=1`. Запуск:
// `RUN_PERF=1 pnpm vitest run --project api performance`.
// Методика: запросы пачки уходят одновременно через `app.inject`; время запроса — от отправки
// до ответа, ожидание в очереди процесса входит. p95 — метод ближайшего ранга. Перед замером —
// один прогревающий запрос E-1: первое обращение создаёт контекст Better Auth и соединения пула.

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
    ctx = await createTestApp();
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

describe('F4 T077 время ответа вишлистов L-1…L-10 и событий EV-1…EV-5 (R-21, SC-009; N-PERF-01, N-PERF-04)', () => {
  let ctx: TestApp;
  const owners: ListOwner[] = [];
  let heavy: ListOwner;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);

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
    if (!heavyUser) throw new Error('T077: нет профиля с 50 вишлистами');

    const wishRows: (typeof wish.$inferInsert)[] = [];
    const wishlistRows: (typeof wishlist.$inferInsert)[] = [];
    const itemRows: (typeof wishlistItem.$inferInsert)[] = [];
    const eventRows: (typeof event.$inferInsert)[] = [];
    const layout = new Map<string, Omit<ListOwner, 'cookie' | 'user' | 'family'>>();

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
    const insertAll = async <T>(rows: T[], insert: (batch: T[]) => Promise<unknown>) => {
      for (let offset = 0; offset < rows.length; offset += LIST_INSERT_BATCH) {
        await insert(rows.slice(offset, offset + LIST_INSERT_BATCH));
      }
    };
    await insertAll(wishRows, (batch) => ctx.db.insert(wish).values(batch));
    await insertAll(eventRows, (batch) => ctx.db.insert(event).values(batch));
    await insertAll(wishlistRows, (batch) => ctx.db.insert(wishlist).values(batch));
    await insertAll(itemRows, (batch) => ctx.db.insert(wishlistItem).values(batch));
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

    const owner = async (family: TestFamily, user: TestUser): Promise<ListOwner> => {
      const data = layout.get(user.profileId);
      if (!data) throw new Error('T077: нет данных профиля');
      return { family, user, cookie: await sessionCookie(ctx, user), ...data };
    };
    // По CONCURRENT / LIST_FAMILIES профилей из каждой семьи; профиль с 50 вишлистами — отдельно.
    const perFamily = CONCURRENT / LIST_FAMILIES;

    for (const { family, users } of families) {
      for (const user of users.slice(0, perFamily)) owners.push(await owner(family, user));
    }
    const firstFamily = families[0];
    if (!firstFamily) throw new Error('T077: нет семьи');
    heavy = await owner(firstFamily.family, heavyUser);

    console.info(
      `T077 заполнение: ${LIST_FAMILIES * LIST_PROFILES_PER_FAMILY} профилей за ${Math.round(profilesMs)} мс; ` +
        `${wishRows.length} желаний, ${wishlistRows.length} вишлистов, ${itemRows.length} строк состава, ` +
        `${eventRows.length} событий пачками по ${LIST_INSERT_BATCH} и ANALYZE за ${Math.round(insertMs)} мс`,
    );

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
