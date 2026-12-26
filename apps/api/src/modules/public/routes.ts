import {
  createGuestReservationInputSchema,
  reservationViewSchema,
  reservedWishesResponseSchema,
  sharedWishlistPageSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { assertCan, guestWishlist } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { AppError } from '../../plugins/errors.js';
import { createShareLinkLimiter, limitByIp } from '../../plugins/rate-limit.js';
import type { Archive } from '../archive/settle.js';
import { createReservationRepository } from '../reservations/repository.js';
import { guestWishlistPage } from '../shared-wishlists/page.js';
import { decodePositionCursor } from '../wishlists/cursor.js';
import { wishesQuerySchema } from '../wishlists/routes.js';
import { resolveGuest } from './guest.js';
import { resolveReservationGuest } from './reservation-guest.js';

// Гостевой API `/api/public/*`: specs/006-wishlist-access/contracts/api.md, G-1, «Гостевой
// просмотр»; research.md R-3…R-5, R-12…R-15; ADR-009. Порядок G-1 (R-3, C19): схема query (400) →
// лимит (429, preHandler) → субъект «гость» из `Authorization` (иначе 404) → assertCan →
// поиск в области guestWishlist (иначе 404).
// Брони гостя G-2…G-5: specs/010-reservations/contracts/api.md, «Порядок отказов»; research.md R-3…R-9,
// R-11; ADR-011. Порядок тот же; у G-3 после assertCan — лимит 10 в час на ссылку и адрес (429).
//
// Каждый роут `/api/public/*`:
//   - `config.session = 'skip'`: cookie сессии не читается, `Set-Cookie` нет (FR-025, R-5);
//   - общий обработчик лимита GUEST_LIMIT в `preHandler`, без своего `config.rateLimit`: свой
//     `config.rateLimit` даёт роуту отдельное хранилище счётчиков (R-13, S-13);
//   - без `HEAD` (`exposeHeadRoute: false`): Fastify зарегистрировал бы `HEAD` отдельным роутом.

// Общий лимит: 60 запросов в минуту на адрес клиента, один счётчик на все `/api/public/*` (FR-029).
const GUEST_LIMIT = limitByIp(60, '1 minute');

// Лимит брони G-3: 10 в час на пару «ссылка + адрес клиента» (FR-027).
const RESERVE_MAX = 10;
const RESERVE_WINDOW = '1 hour';

const ROBOTS_HEADER = 'x-robots-tag';
const ROBOTS_NOINDEX = 'noindex';

export const publicRoutes: FastifyPluginCallbackZod<{ db: Db; archive: Archive }> = (
  app,
  { db, archive },
  done,
) => {
  // Обработчик создаётся на экземпляр приложения: счётчики живут в памяти процесса (ADR-007).
  const guestLimit = app.rateLimit(GUEST_LIMIT);
  const limitReserve = createShareLinkLimiter(app, RESERVE_MAX, RESERVE_WINDOW);
  const reservations = createReservationRepository(db);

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
      const guest = await resolveGuest(db, archive, request.headers.authorization);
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

  // G-2. Занятые желания вишлиста ссылки: без имён, состояний и страниц (FR-019, FR-023).
  app.get(
    '/api/public/wishlist/reserved',
    {
      exposeHeadRoute: false,
      config: { session: 'skip' },
      preHandler: [guestLimit],
      schema: { response: { 200: reservedWishesResponseSchema } },
    },
    async (request) => {
      const guest = await resolveGuest(db, archive, request.headers.authorization);
      if (!guest) throw new AppError('NOT_FOUND');

      assertCan(guest, 'reservation.view');

      const wishIds = await reservations.listTakenForGuest(guestWishlist(guest));
      if (!wishIds) throw new AppError('NOT_FOUND');

      return { wishIds };
    },
  );

  // G-3. Токен ссылки — в заголовке, токен брони создаёт браузер и передаёт в теле (R-3); в ответе
  // его нет. Повтор с тем же токеном — 204 (FR-030). Занято — 409 без имени и времени (FR-004).
  app.post(
    '/api/public/reservations',
    {
      config: { session: 'skip' },
      preHandler: [guestLimit],
      schema: { body: createGuestReservationInputSchema },
    },
    async (request, reply) => {
      const guest = await resolveGuest(db, archive, request.headers.authorization);
      if (!guest) throw new AppError('NOT_FOUND');

      assertCan(guest, 'reservation.create');

      request.shareLinkId = guest.shareLinkId;
      await limitReserve(request, reply);

      const result = await reservations.reserveAsGuest(guestWishlist(guest), request.body);
      if (result === 'not_found') throw new AppError('NOT_FOUND');
      if (result === 'taken') throw new AppError('WISH_ALREADY_RESERVED');

      return reply.code(204).send();
    },
  );

  // G-4. Одна бронь по её токену; id, имени гостя и wishId в ответе нет (FR-033, FR-040).
  app.get(
    '/api/public/reservation',
    {
      exposeHeadRoute: false,
      config: { session: 'skip' },
      preHandler: [guestLimit],
      schema: { response: { 200: reservationViewSchema } },
    },
    async (request) => {
      const guest = await resolveReservationGuest(db, archive, request.headers.authorization);
      if (!guest) throw new AppError('NOT_FOUND');

      assertCan(guest, 'reservation.viewOwn');

      const view = await reservations.findForGuest(guest);
      if (!view) throw new AppError('NOT_FOUND');

      return view;
    },
  );

  // G-5. Отмена брони её токеном: от ссылки вишлиста и состояния желания не зависит (FR-032). Брони
  // нет — тот же 404, что у G-4 (FR-034).
  app.delete(
    '/api/public/reservation',
    { config: { session: 'skip' }, preHandler: [guestLimit] },
    async (request, reply) => {
      const guest = await resolveReservationGuest(db, archive, request.headers.authorization);
      if (!guest) throw new AppError('NOT_FOUND');

      assertCan(guest, 'reservation.cancel');

      if (!(await reservations.cancelForGuest(guest))) throw new AppError('NOT_FOUND');

      return reply.code(204).send();
    },
  );

  done();
};
