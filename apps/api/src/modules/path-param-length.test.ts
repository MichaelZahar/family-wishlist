import { errorEnvelopeSchema } from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../test/app.js';
import {
  addMember,
  createFamily,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../test/factories.js';
import { dbSnapshot } from '../test/isolation.js';

// F4, /verify-spec (T084). Источник: specs/003-wishlists/contracts/api.md, «Общие правила»: «Роуты
// с параметром пути: 400 — параметр длиннее 100 символов (ошибка маршрутизатора F1, fields: [])»;
// specs/001-auth-family/contracts/api.md: путь запроса в ответ не попадает. Образец —
// `wishlists/get.test.ts` (L-3). Здесь — L-5, L-8 (оба параметра), L-10, EV-3, EV-5;
// F5 (T077) — L-11, L-12, L-13 (оба параметра), L-14, L-15, SH-2; F6 — SH-3, RS-3 (T026), L-16 (T069).

const LONG_ID = 'a'.repeat(101);
const ROUTER_ERROR = {
  error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
};

type Ids = { wishlistId: string; wishId: string; profileId: string };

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
  // F5 T077, /verify-spec. Источник: specs/006-wishlist-access/contracts/api.md, «Уточнения»:
  // «Роуты с параметром пути: `400` — параметр длиннее 100 символов (F1)».
  [
    'F5 L-11 GET /api/wishlists/:wishlistId/access',
    () => ({ method: 'GET', url: `/api/wishlists/${LONG_ID}/access` }),
  ],
  [
    'F5 L-12 POST /api/wishlists/:wishlistId/shares',
    ({ profileId }) => ({
      method: 'POST',
      url: `/api/wishlists/${LONG_ID}/shares`,
      payload: { profileIds: [profileId] },
    }),
  ],
  [
    'F5 L-13 DELETE /api/wishlists/:wishlistId/shares/:profileId (wishlistId)',
    ({ profileId }) => ({
      method: 'DELETE',
      url: `/api/wishlists/${LONG_ID}/shares/${profileId}`,
    }),
  ],
  [
    'F5 L-13 DELETE /api/wishlists/:wishlistId/shares/:profileId (profileId)',
    ({ wishlistId }) => ({
      method: 'DELETE',
      url: `/api/wishlists/${wishlistId}/shares/${LONG_ID}`,
    }),
  ],
  [
    'F5 L-14 POST /api/wishlists/:wishlistId/link',
    () => ({ method: 'POST', url: `/api/wishlists/${LONG_ID}/link` }),
  ],
  [
    'F5 L-15 DELETE /api/wishlists/:wishlistId/link',
    () => ({ method: 'DELETE', url: `/api/wishlists/${LONG_ID}/link` }),
  ],
  [
    'F5 SH-2 GET /api/shared-wishlists/:wishlistId',
    () => ({ method: 'GET', url: `/api/shared-wishlists/${LONG_ID}` }),
  ],
  // F6 T026. Источник: specs/010-reservations/research.md, R-15 («SH-3, L-16, RS-3: параметр пути
  // длиннее 100 символов — `400`»).
  [
    'F6 SH-3 GET /api/shared-wishlists/:wishlistId/reservations',
    () => ({ method: 'GET', url: `/api/shared-wishlists/${LONG_ID}/reservations` }),
  ],
  [
    'F6 RS-3 DELETE /api/reservations/:reservationId',
    () => ({ method: 'DELETE', url: `/api/reservations/${LONG_ID}` }),
  ],
  // F6 T069.
  [
    'F6 L-16 GET /api/wishlists/:wishlistId/reservations',
    () => ({ method: 'GET', url: `/api/wishlists/${LONG_ID}/reservations` }),
  ],
];

describe('F4, F5 параметр пути длиннее 100 символов → 400 VALIDATION_ERROR, fields: [] (contracts/api.md, «Общие правила»)', () => {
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
        // Получатель для L-12 и L-13 (F5): вишлист открыт ему, удаление доступа изменило бы БД.
        const recipient = await addMember(ctx, family);
        await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
        const options = request({
          wishlistId: list.id,
          wishId: wish.id,
          profileId: recipient.profileId,
        });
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
