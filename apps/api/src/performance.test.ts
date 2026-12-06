import { performance } from 'node:perf_hooks';

import { WISH_POOL_PAGE_SIZE, type Wish, type WishPoolResponse } from '@family-wishlist/shared';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wish } from './db/schema/index.js';
import { createTestApp, type TestApp } from './test/app.js';
import {
  addMember,
  createFamily,
  createInvitation,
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
