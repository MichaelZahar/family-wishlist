import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ResolveHost } from '../../outbound/safe-fetch.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  resetDb,
  sessionCookie,
  type TestChildProfile,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { type LinkPages, startLinkPages } from '../../test/link-pages.js';

// F8 T029 · общий лимит W-6 своего и детских профилей. Источник: specs/007-child-profiles/
// tasks.md T029; spec.md FR-017, US2 сценарий 6; бриф AC-17; research.md R-2, R-13;
// contracts/api.md, «Общие правила», «Выбранный профиль». W-6 считает запросы на пользователя
// (F3 R-3): разбор в своём пуле и в пуле ребёнка делят один счётчик 30 / мин. W-6 — не роут
// выбранного профиля: заголовок `X-Profile-Id` он не читает, любое значение — как без заголовка.
//
// Сети нет: страницы — `link-pages` на 127.0.0.1, DNS — подменённый `resolveHost`.
// Данные вымышленные (C14).

const PARSE_URL = '/api/wishes/parse';
const HOST = 'www.shop.test';
const LIMIT = 30;
const IP = '203.0.113.80';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

let pages: LinkPages;

const resolveHost = vi.fn<ResolveHost>((hostname) =>
  hostname === HOST
    ? Promise.resolve(['127.0.0.1'])
    : Promise.reject(Object.assign(new Error('queryA ENOTFOUND'), { code: 'ENOTFOUND' })),
);

function send(ctx: TestApp, cookie: string, profileId?: string): Promise<TestResponse> {
  return ctx.app.inject({
    method: 'POST',
    url: PARSE_URL,
    headers: {
      cookie,
      origin: ctx.config.appUrl,
      ...(profileId === undefined ? {} : { [SELECTED_PROFILE_HEADER]: profileId }),
    },
    remoteAddress: IP,
    payload: { url: pages.url('/full', HOST) },
  });
}

function expectRateLimited(response: TestResponse) {
  expectEnvelope(response, 429, 'RATE_LIMITED');
  const retryAfter = Number(response.headers['retry-after']);
  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThan(0);
  expect(retryAfter).toBeLessThanOrEqual(60);
}

function expectParsed(response: TestResponse, label: string) {
  expect(response.statusCode, label).toBe(200);
  expect(response.json<{ status: string }>().status, label).toBe('success');
}

beforeAll(async () => {
  pages = await startLinkPages();
});

afterAll(async () => {
  await pages.close();
});

describe('F8 T029 W-6 FR-017, AC-17, US2 сценарий 6: свой и детский профиль делят лимит 30 / мин', () => {
  let ctx: TestApp;
  let cookie: string;
  let child: TestChildProfile;
  let otherChild: TestChildProfile;
  let adultId: string;
  let foreignChild: TestChildProfile;

  // Счётчики лимита живут в экземпляре приложения: у каждого теста — своё приложение.
  beforeEach(async () => {
    ctx = await createTestApp({}, { config: { linkParseAllowLoopback: true }, resolveHost });
    await resetDb(ctx.db);
    pages.reset();
    resolveHost.mockClear();

    const { family, admin } = await createFamily(ctx);
    const member = await addMember(ctx, family);
    child = await createChildProfile(ctx, family, admin, 'Маша');
    otherChild = await createChildProfile(ctx, family, member, 'Вася');
    adultId = member.profileId;
    const foreign = await createFamily(ctx);
    foreignChild = await createChildProfile(ctx, foreign.family, foreign.admin, 'Петя');
    cookie = await sessionCookie(ctx, admin);
  });

  afterEach(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('F8 T029 AC-17: 30 разборов без заголовка → 200; 31-й с X-Profile-Id ребёнка → 429 RATE_LIMITED с Retry-After, страница не запрошена', async () => {
    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      expectParsed(await send(ctx, cookie), `разбор № ${attempt} в своём пуле`);
    }
    pages.reset();
    resolveHost.mockClear();

    expectRateLimited(await send(ctx, cookie, child.profileId));
    expect(pages.requests).toHaveLength(0);
    expect(resolveHost).not.toHaveBeenCalled();
  });

  it('F8 T029 FR-017: 30 разборов с X-Profile-Id ребёнка → 200; 31-й без заголовка → 429', async () => {
    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      expectParsed(await send(ctx, cookie, child.profileId), `разбор № ${attempt} в пуле ребёнка`);
    }

    expectRateLimited(await send(ctx, cookie));
  });

  it('F8 T029 FR-017: 15 разборов в своём пуле и 15 в пуле ребёнка → 31-й в любом профиле — 429', async () => {
    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      const profileId = attempt % 2 === 0 ? child.profileId : undefined;
      expectParsed(await send(ctx, cookie, profileId), `разбор № ${attempt}`);
    }

    expectRateLimited(await send(ctx, cookie));
    expectRateLimited(await send(ctx, cookie, child.profileId));
  });

  it.each<[string, () => string]>([
    ['не UUID', () => 'not-a-uuid'],
    ['пустое значение', () => ''],
    ['несуществующий UUID', () => UNKNOWN_ID],
    ['взрослый участник семьи', () => adultId],
    ['ребёнок под управлением другого', () => otherChild.profileId],
    ['ребёнок другой семьи', () => foreignChild.profileId],
  ])(
    'F8 T029 R-2: X-Profile-Id — %s: W-6 отвечает как без заголовка (200, не 404) и считает в тот же счётчик',
    async (_title, value) => {
      const header = value();

      expectParsed(await send(ctx, cookie, header), 'разбор с недопустимым заголовком');
      expect(pages.count('/full')).toBe(1);

      for (let attempt = 2; attempt <= LIMIT; attempt += 1) {
        expectParsed(await send(ctx, cookie, header), `разбор № ${attempt}`);
      }

      expectRateLimited(await send(ctx, cookie));
    },
  );
});
