import { sql } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { expect } from 'vitest';

import type { Db } from '../db/client.js';
import { expectEnvelope, type TestResponse } from './http.js';

// Помощник тестов изоляции семей (T044). Источник: spec.md US6, FR-031; contracts/api.md,
// «Общие правила» («Ресурс другой семьи: 404 NOT_FOUND»); docs/nfr.md N-SEC-02; D-01.

// Роуты с параметром пути, покрытые вызовом `expectIsolated` (N-SEC-02).
//   route — «МЕТОД путь» так, как роут зарегистрирован: `DELETE /api/invitations/:id`;
//   test  — файл теста с вызовом `expectIsolated`, путь от `apps/api/src`.
// Список сверяет `modules/route-coverage.test.ts` (T046): роут с параметром без записи,
// запись без роута и запись без вызова `expectIsolated` в названном файле — падение.
// В F1 роутов с параметром пути два: E-8 (US3) и E-5 (US4).
export type IsolationCoverage = { route: string; test: string };

export const ISOLATION_COVERED_ROUTES: readonly IsolationCoverage[] = [
  // E-8 · tasks.md T048, T053.
  { route: 'DELETE /api/invitations/:id', test: 'modules/invitations/admin-routes.test.ts' },
  // E-5 · tasks.md T058, T061.
  {
    route: 'POST /api/family/members/:profileId/password-reset',
    test: 'modules/family/password-reset.test.ts',
  },
  // F2 W-3 · specs/002-wish-pool/tasks.md T030, T033.
  { route: 'GET /api/wishes/:wishId', test: 'modules/wishes/get.test.ts' },
  // F2 W-4 · specs/002-wish-pool/tasks.md T036, T038.
  { route: 'PUT /api/wishes/:wishId', test: 'modules/wishes/update.test.ts' },
  // F2 W-5 · specs/002-wish-pool/tasks.md T041, T043.
  { route: 'DELETE /api/wishes/:wishId', test: 'modules/wishes/delete.test.ts' },
  // F4 L-3 · specs/003-wishlists/tasks.md T024, T034.
  { route: 'GET /api/wishlists/:wishlistId', test: 'modules/wishlists/get.test.ts' },
  // F4 L-4 · specs/003-wishlists/tasks.md T053, T056.
  { route: 'PUT /api/wishlists/:wishlistId', test: 'modules/wishlists/update.test.ts' },
  // F4 L-5 · specs/003-wishlists/tasks.md T054, T056.
  { route: 'DELETE /api/wishlists/:wishlistId', test: 'modules/wishlists/delete.test.ts' },
  // F4 L-6 · specs/003-wishlists/tasks.md T025, T034.
  { route: 'GET /api/wishlists/:wishlistId/wishes', test: 'modules/wishlists/wishes.test.ts' },
  // F4 L-7 · specs/003-wishlists/tasks.md T026, T034.
  {
    route: 'POST /api/wishlists/:wishlistId/wishes',
    test: 'modules/wishlists/add-wishes.test.ts',
  },
  // F4 L-8 · specs/003-wishlists/tasks.md T045, T050.
  {
    route: 'DELETE /api/wishlists/:wishlistId/wishes/:wishId',
    test: 'modules/wishlists/remove-wish.test.ts',
  },
  // F4 L-9 · specs/003-wishlists/tasks.md T027, T034.
  { route: 'GET /api/wishlists/:wishlistId/pool', test: 'modules/wishlists/pool.test.ts' },
  // F4 L-10 · specs/003-wishlists/tasks.md T046, T050.
  { route: 'GET /api/wishes/:wishId/wishlists', test: 'modules/wishlists/wish-wishlists.test.ts' },
  // F4 EV-3 · specs/003-wishlists/tasks.md T060, T066.
  { route: 'GET /api/events/:eventId', test: 'modules/events/get.test.ts' },
  // F4 EV-4 · specs/003-wishlists/tasks.md T060, T066.
  { route: 'PUT /api/events/:eventId', test: 'modules/events/update.test.ts' },
  // F4 EV-5 · specs/003-wishlists/tasks.md T060, T066.
  { route: 'DELETE /api/events/:eventId', test: 'modules/events/delete.test.ts' },
  // F5 L-11 · specs/006-wishlist-access/tasks.md T017, T025.
  {
    route: 'GET /api/wishlists/:wishlistId/access',
    test: 'modules/wishlist-access/access.test.ts',
  },
  // F5 L-12 · specs/006-wishlist-access/tasks.md T018, T025.
  {
    route: 'POST /api/wishlists/:wishlistId/shares',
    test: 'modules/wishlist-access/share.test.ts',
  },
  // F5 L-13 · specs/006-wishlist-access/tasks.md T019, T025.
  {
    route: 'DELETE /api/wishlists/:wishlistId/shares/:profileId',
    test: 'modules/wishlist-access/unshare.test.ts',
  },
  // F5 L-14 · specs/006-wishlist-access/tasks.md T037, T047.
  {
    route: 'POST /api/wishlists/:wishlistId/link',
    test: 'modules/wishlist-access/link-issue.test.ts',
  },
  // F5 L-15 · specs/006-wishlist-access/tasks.md T038, T047.
  {
    route: 'DELETE /api/wishlists/:wishlistId/link',
    test: 'modules/wishlist-access/link-revoke.test.ts',
  },
  // F5 SH-2 · specs/006-wishlist-access/tasks.md T021, T026.
  { route: 'GET /api/shared-wishlists/:wishlistId', test: 'modules/shared-wishlists/get.test.ts' },
  // F7 E-11 · specs/005-admin-panel/tasks.md T022, T024.
  { route: 'PUT /api/family/members/:profileId/role', test: 'modules/family/role.test.ts' },
  // F7 E-12 · specs/005-admin-panel/tasks.md T017, T019.
  { route: 'DELETE /api/family/members/:profileId', test: 'modules/family/remove.test.ts' },
  // F8 CH-4 · specs/007-child-profiles/tasks.md T049, T053.
  {
    route: 'PUT /api/family/children/:profileId/manager',
    test: 'modules/children/manager.test.ts',
  },
  // F8 CH-3 · specs/007-child-profiles/tasks.md T057, T061.
  { route: 'PATCH /api/family/children/:profileId', test: 'modules/children/rename.test.ts' },
  // F8 CH-5 · specs/007-child-profiles/tasks.md T058, T061.
  { route: 'DELETE /api/family/children/:profileId', test: 'modules/children/delete.test.ts' },
  // F15 RM-2 · specs/008-event-reminders/tasks.md T043, T052.
  {
    route: 'POST /api/reminders/:eventId/hide',
    test: 'modules/reminders/hide-isolation.test.ts',
  },
  // F6 SH-3 · specs/010-reservations/tasks.md T022, T030.
  {
    route: 'GET /api/shared-wishlists/:wishlistId/reservations',
    test: 'modules/reservations/shared.test.ts',
  },
  // F6 RS-3 · specs/010-reservations/tasks.md T024, T030.
  {
    route: 'DELETE /api/reservations/:reservationId',
    test: 'modules/reservations/cancel.test.ts',
  },
  // F6 L-16 · specs/010-reservations/tasks.md T068, T071.
  {
    route: 'GET /api/wishlists/:wishlistId/reservations',
    test: 'modules/reservations/child.test.ts',
  },
  // GN-3, GN-4, GN-6, GN-7 F16.
  { route: 'PUT /api/gift-notes/:noteId', test: 'modules/gift-notes/routes.test.ts' },
  { route: 'DELETE /api/gift-notes/:noteId', test: 'modules/gift-notes/routes.test.ts' },
  { route: 'DELETE /api/gift-notes/names/:nameId', test: 'modules/gift-notes/routes.test.ts' },
  {
    route: 'GET /api/gift-notes/for-wishlist/:wishlistId',
    test: 'modules/gift-notes/routes.test.ts',
  },
];

const MIGRATIONS_TABLE = '__drizzle_migrations';

export type DbSnapshot = Record<string, unknown[]>;

// Все строки всех таблиц схемы `public`, кроме журнала миграций. Новая таблица попадает в снимок
// без правки помощника.
export async function dbSnapshot(db: Db): Promise<DbSnapshot> {
  const { rows: tables } = await db.execute<{ tablename: string }>(
    sql`SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> ${MIGRATIONS_TABLE}
        ORDER BY tablename`,
  );
  const snapshot: DbSnapshot = {};

  for (const { tablename } of tables) {
    const { rows } = await db.execute<{ rows: unknown[] }>(
      sql`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]'::jsonb) AS rows
          FROM ${sql.identifier(tablename)} AS t`,
    );

    snapshot[tablename] = rows[0]?.rows ?? [];
  }

  return snapshot;
}

export type IsolationApp = { inject(options: InjectOptions): Promise<TestResponse> };

export type ExpectIsolatedOptions = {
  app: IsolationApp;
  // Тестовая БД: до и после запроса снимается состояние всех таблиц.
  db: Db;
  // Cookie сессии актора семьи А. Сессия моложе суток: продление изменило бы строку `session`.
  actorCookie: string;
  // Запрос к ресурсу семьи Б. Для POST, PUT, PATCH, DELETE нужен заголовок `origin` = `APP_URL`,
  // иначе ответ — `403 ORIGIN_NOT_ALLOWED` и проверка падает.
  request: InjectOptions;
};

// Запрос под актором семьи А к ресурсу семьи Б: `404 NOT_FOUND` в конверте контракта, тело без
// данных ресурса, состояние БД прежнее. Возвращает ответ для дополнительных проверок.
// Помощник не отличает «ресурс чужой» от «роута нет»: оба ответа — `404 NOT_FOUND`. Тест ДОЛЖЕН
// рядом показать, что тот же запрос под актором семьи Б проходит.
export async function expectIsolated({
  app,
  db,
  actorCookie,
  request,
}: ExpectIsolatedOptions): Promise<TestResponse> {
  const before = await dbSnapshot(db);

  const response = await app.inject({
    ...request,
    headers: { ...request.headers, cookie: actorCookie },
  });

  const after = await dbSnapshot(db);

  expectEnvelope(response, 404, 'NOT_FOUND');
  // Строгое равенство: в теле нет ничего, кроме кода, — данные ресурса не раскрыты (FR-031).
  expect(response.json<unknown>()).toEqual({
    error: { code: 'NOT_FOUND', message: 'NOT_FOUND' },
  });
  expect(after).toEqual(before);

  return response;
}
