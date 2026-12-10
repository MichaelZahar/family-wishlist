import { sharedWishlistPageSchema } from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { assertCan, guestWishlist } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { AppError } from '../../plugins/errors.js';
import { limitByIp } from '../../plugins/rate-limit.js';
import { guestWishlistPage } from '../shared-wishlists/page.js';
import { decodePositionCursor } from '../wishlists/cursor.js';
import { wishesQuerySchema } from '../wishlists/routes.js';
import { resolveGuest } from './guest.js';

// Гостевой API `/api/public/*`: specs/006-wishlist-access/contracts/api.md, G-1, «Гостевой
// просмотр»; research.md R-3…R-5, R-12…R-15; ADR-009. Порядок G-1 (R-3, C19): схема query (400) →
// лимит (429, preHandler) → субъект «гость» из `Authorization` (иначе 404) → assertCan →
// поиск в области guestWishlist (иначе 404).
//
// Каждый роут `/api/public/*`:
//   - `config.session = 'skip'`: cookie сессии не читается, `Set-Cookie` нет (FR-025, R-5);
//   - общий обработчик лимита GUEST_LIMIT в `preHandler`, без своего `config.rateLimit`: свой
//     `config.rateLimit` даёт роуту отдельное хранилище счётчиков (R-13, S-13);
//   - без `HEAD` (`exposeHeadRoute: false`): Fastify зарегистрировал бы `HEAD` отдельным роутом.

// Лимит G-1: 60 запросов в минуту на адрес клиента, один счётчик на все `/api/public/*` (FR-029).
const GUEST_LIMIT = limitByIp(60, '1 minute');

const ROBOTS_HEADER = 'x-robots-tag';
const ROBOTS_NOINDEX = 'noindex';

export const publicRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  // Обработчик создаётся на экземпляр приложения: счётчики живут в памяти процесса (ADR-007).
  const guestLimit = app.rateLimit(GUEST_LIMIT);

  // `X-Robots-Tag: noindex` на все ответы роутов плагина, включая 400, 404, 429 и 500 (FR-028,
  // R-14). `Referrer-Policy` и `Cache-Control: no-store` ставятся глобально.
  app.addHook('onSend', (_request, reply, _payload, next) => {
    reply.header(ROBOTS_HEADER, ROBOTS_NOINDEX);
    next();
  });

  // G-1. Вишлист активной ссылки из заголовка; путь и query идентификатора вишлиста не принимают
  // (FR-039, AC-16). Ответ — схема получателя SH-2 (R-12): без id вишлиста (FR-026).
  app.get(
    '/api/public/wishlist',
    {
      exposeHeadRoute: false,
      config: { session: 'skip' },
      preHandler: [guestLimit],
      schema: { querystring: wishesQuerySchema, response: { 200: sharedWishlistPageSchema } },
    },
    async (request) => {
      const guest = await resolveGuest(db, request.headers.authorization);
      if (!guest) throw new AppError('NOT_FOUND');

      assertCan(guest, 'wishlist.view');

      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const { cursor } = request.query;
      const after = cursor === undefined ? undefined : (decodePositionCursor(cursor) ?? undefined);

      const page = await guestWishlistPage(db, guestWishlist(guest), after);
      if (!page) throw new AppError('NOT_FOUND');

      return page;
    },
  );

  done();
};
