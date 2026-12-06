import { errorEnvelopeSchema } from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../test/app.js';
import {
  createFamily,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
} from '../test/factories.js';
import { dbSnapshot } from '../test/isolation.js';

// F4, /verify-spec (T084). Источник: specs/003-wishlists/contracts/api.md, «Общие правила»: «Роуты
// с параметром пути: 400 — параметр длиннее 100 символов (ошибка маршрутизатора F1, fields: [])»;
// specs/001-auth-family/contracts/api.md: путь запроса в ответ не попадает. Образец —
// `wishlists/get.test.ts` (L-3). Здесь — L-5, L-8 (оба параметра), L-10, EV-3, EV-5.

const LONG_ID = 'a'.repeat(101);
const ROUTER_ERROR = {
  error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
};

type Ids = { wishlistId: string; wishId: string };

const ROUTES: [string, (ids: Ids) => InjectOptions][] = [
  [
    'L-5 DELETE /api/wishlists/:wishlistId',
    () => ({ method: 'DELETE', url: `/api/wishlists/${LONG_ID}` }),
  ],
  [
    'L-8 DELETE /api/wishlists/:wishlistId/wishes/:wishId (wishlistId)',
    ({ wishId }) => ({ method: 'DELETE', url: `/api/wishlists/${LONG_ID}/wishes/${wishId}` }),
  ],
  [
    'L-8 DELETE /api/wishlists/:wishlistId/wishes/:wishId (wishId)',
    ({ wishlistId }) => ({
      method: 'DELETE',
      url: `/api/wishlists/${wishlistId}/wishes/${LONG_ID}`,
    }),
  ],
  [
    'L-10 GET /api/wishes/:wishId/wishlists',
    () => ({ method: 'GET', url: `/api/wishes/${LONG_ID}/wishlists` }),
  ],
  ['EV-3 GET /api/events/:eventId', () => ({ method: 'GET', url: `/api/events/${LONG_ID}` })],
  ['EV-5 DELETE /api/events/:eventId', () => ({ method: 'DELETE', url: `/api/events/${LONG_ID}` })],
];

describe('F4 параметр пути длиннее 100 символов → 400 VALIDATION_ERROR, fields: [] (contracts/api.md, «Общие правила»)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  describe.each(ROUTES)('F4 %s', (_route, request) => {
    it.each([
      ['с сессией', true],
      ['без сессии', false],
    ])(
      'F4 «Общие правила»: параметр из 101 символа %s → 400, fields: [], без эха; БД без изменений',
      async (_title, withSession) => {
        const { family, admin } = await createFamily(ctx);
        const owner = { family, profileId: admin.profileId };
        const wish = await createWish(ctx, owner);
        const list = await createWishlist(ctx, owner);
        const options = request({ wishlistId: list.id, wishId: wish.id });
        const cookie = withSession ? await sessionCookie(ctx, admin) : undefined;
        const before = await dbSnapshot(ctx.db);

        const response = await ctx.app.inject({
          ...options,
          headers: {
            origin: ctx.config.appUrl,
            ...(cookie ? { cookie } : {}),
          },
        });
        const body = response.json<Record<string, unknown>>();

        expect(response.statusCode).toBe(400);
        expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
        expect(body).toEqual(ROUTER_ERROR);
        expect(response.body).not.toContain(LONG_ID);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });
});
