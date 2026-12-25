import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
import { expect } from 'vitest';

import type { Db } from '../db/client.js';
import {
  createChildProfile,
  createTwoFamilies,
  sessionCookie,
  type TestChildProfile,
  type TestContext,
  type TestFamily,
  type TestUser,
} from './factories.js';
import { expectEnvelope, type TestResponse } from './http.js';
import { dbSnapshot } from './isolation.js';

// F8 T011. Источник: specs/007-child-profiles/research.md, R-12, «Ревью безопасности плана» S-2, S-3;
// contracts/api.md, «Выбранный профиль», «Изоляция»; spec.md FR-032, FR-033; бриф AC-16.
// Помощник тестов изоляции выбранного профиля: заголовок `X-Profile-Id` вне области актора — `404`,
// БД без изменений. Заголовок не виден `modules/route-coverage.test.ts`, поэтому у 27 роутов
// выбранного профиля свой перечень и свой тест покрытия (`modules/selected-profile-coverage.test.ts`).

export type ProfileScopedCoverage = { route: string; test: string };

// Роуты выбранного профиля (contracts/api.md, «Выбранный профиль»): W-1…W-5, L-1…L-17, EV-1…EV-5.
//   route — «МЕТОД путь» так, как роут зарегистрирован;
//   test  — файл записи, путь от `apps/api/src`: вызывает `expectProfileIsolated` с ключом каждого
//           своего роута и `assertProfileIsolationCoverage` в `afterAll`.
// Роут под `/api/wishes`, `/api/wishlists`, `/api/events` без записи (кроме `POST /api/wishes/parse`,
// W-6 F3, FR-017) — падение теста покрытия.
export const PROFILE_SCOPED_ROUTES = [
  // F2 W-1…W-5 · tasks.md T012, T016.
  { route: 'GET /api/wishes', test: 'modules/wishes/selected-profile.test.ts' },
  { route: 'POST /api/wishes', test: 'modules/wishes/selected-profile.test.ts' },
  { route: 'GET /api/wishes/:wishId', test: 'modules/wishes/selected-profile.test.ts' },
  { route: 'PUT /api/wishes/:wishId', test: 'modules/wishes/selected-profile.test.ts' },
  { route: 'DELETE /api/wishes/:wishId', test: 'modules/wishes/selected-profile.test.ts' },
  // F4 L-1…L-10 · tasks.md T013, T017.
  { route: 'GET /api/wishlists', test: 'modules/wishlists/selected-profile.test.ts' },
  { route: 'POST /api/wishlists', test: 'modules/wishlists/selected-profile.test.ts' },
  { route: 'GET /api/wishlists/:wishlistId', test: 'modules/wishlists/selected-profile.test.ts' },
  { route: 'PUT /api/wishlists/:wishlistId', test: 'modules/wishlists/selected-profile.test.ts' },
  {
    route: 'DELETE /api/wishlists/:wishlistId',
    test: 'modules/wishlists/selected-profile.test.ts',
  },
  {
    route: 'GET /api/wishlists/:wishlistId/wishes',
    test: 'modules/wishlists/selected-profile.test.ts',
  },
  {
    route: 'POST /api/wishlists/:wishlistId/wishes',
    test: 'modules/wishlists/selected-profile.test.ts',
  },
  {
    route: 'DELETE /api/wishlists/:wishlistId/wishes/:wishId',
    test: 'modules/wishlists/selected-profile.test.ts',
  },
  {
    route: 'GET /api/wishlists/:wishlistId/pool',
    test: 'modules/wishlists/selected-profile.test.ts',
  },
  {
    route: 'GET /api/wishes/:wishId/wishlists',
    test: 'modules/wishlists/selected-profile.test.ts',
  },
  // F9 L-17 · specs/011-gift-history/tasks.md T021.
  { route: 'GET /api/wishlists/archive', test: 'modules/wishlists/selected-profile.test.ts' },
  // F4 EV-1…EV-5 · tasks.md T014, T018.
  { route: 'GET /api/events', test: 'modules/events/selected-profile.test.ts' },
  { route: 'POST /api/events', test: 'modules/events/selected-profile.test.ts' },
  { route: 'GET /api/events/:eventId', test: 'modules/events/selected-profile.test.ts' },
  { route: 'PUT /api/events/:eventId', test: 'modules/events/selected-profile.test.ts' },
  { route: 'DELETE /api/events/:eventId', test: 'modules/events/selected-profile.test.ts' },
  // F5 L-11…L-15 · tasks.md T015, T019.
  {
    route: 'GET /api/wishlists/:wishlistId/access',
    test: 'modules/wishlist-access/selected-profile.test.ts',
  },
  {
    route: 'POST /api/wishlists/:wishlistId/shares',
    test: 'modules/wishlist-access/selected-profile.test.ts',
  },
  {
    route: 'DELETE /api/wishlists/:wishlistId/shares/:profileId',
    test: 'modules/wishlist-access/selected-profile.test.ts',
  },
  {
    route: 'POST /api/wishlists/:wishlistId/link',
    test: 'modules/wishlist-access/selected-profile.test.ts',
  },
  {
    route: 'DELETE /api/wishlists/:wishlistId/link',
    test: 'modules/wishlist-access/selected-profile.test.ts',
  },
  // F6 L-16 · specs/010-reservations/tasks.md T068, T071.
  {
    route: 'GET /api/wishlists/:wishlistId/reservations',
    test: 'modules/reservations/child.test.ts',
  },
] as const satisfies readonly ProfileScopedCoverage[];

export type ProfileScopedRoute = (typeof PROFILE_SCOPED_ROUTES)[number]['route'];

// --- Роут, обработавший запрос (S-3) ---

type HandledRoute = { method: string; url: string | undefined };

// Минимум интерфейса Fastify: подходит и `buildApp`, и голый `Fastify()`.
type HookedRequest = { method: string; routeOptions: { url?: string | undefined } };
export type RouteTrackingSource = {
  addHook(
    name: 'onRequest',
    hook: (request: HookedRequest, reply: unknown, done: () => void) => void,
  ): unknown;
};

const handledRoutes = new WeakMap<object, HandledRoute[]>();

// Включает запись роута каждого запроса: метод и `routeOptions.url` (путь так, как роут
// зарегистрирован; у ответа «роута нет» — `undefined`). Вызывается до первого запроса: после
// `ready()` Fastify хуки не принимает.
export function trackHandledRoutes<App extends RouteTrackingSource>(app: App): App {
  const log: HandledRoute[] = [];

  handledRoutes.set(app, log);
  app.addHook('onRequest', (request, _reply, done) => {
    log.push({ method: request.method, url: request.routeOptions.url });
    done();
  });

  return app;
}

export type ProfileIsolationApp = {
  inject(options: InjectOptions): Promise<TestResponse>;
};

// Запрос и роут, который его обработал. Без `trackHandledRoutes` — ошибка, а не пропуск проверки.
async function injectOnRoute(
  app: ProfileIsolationApp,
  route: ProfileScopedRoute,
  options: InjectOptions,
  label: string,
): Promise<TestResponse> {
  const log = handledRoutes.get(app);

  if (!log) {
    throw new Error(
      'expectProfileIsolated: запись роутов не включена — нужен trackHandledRoutes(app) до первого запроса',
    );
  }

  const start = log.length;
  const response = await app.inject(options);
  const seen = log.slice(start).map(({ method, url }) => `${method} ${String(url)}`);

  expect(seen, `${label}: запрос обработан роутом ключа ${route}`).toEqual([route]);

  return response;
}

// --- Регистрация вызовов (S-3) ---

// Ключи успешно завершённых вызовов `expectProfileIsolated`. Состояние модуля — на файл теста:
// Vitest изолирует модули файлов.
const calledRoutes = new Set<ProfileScopedRoute>();

// Для `afterAll` файла записи: множество вызванных ключей равно множеству записей перечня
// с этим `test`. Недостающий или лишний ключ — падение.
export function assertProfileIsolationCoverage(file: string): void {
  const expected = PROFILE_SCOPED_ROUTES.filter(({ test }) => test === file)
    .map(({ route }) => route as string)
    .sort();

  if (expected.length === 0) {
    throw new Error(`assertProfileIsolationCoverage: в PROFILE_SCOPED_ROUTES нет записей ${file}`);
  }

  expect(
    [...calledRoutes].sort(),
    `${file}: expectProfileIsolated вызван не для всех роутов записи (PROFILE_SCOPED_ROUTES)`,
  ).toEqual(expected);
}

// --- Фикстура ---

export type ProfileIsolationProfiles = {
  // Р — детский профиль, ресурс которого запрашивается; актор — его управляющий.
  child: string;
  // Взрослый участник семьи актора без управления Р.
  adult: string;
  // Детский профиль семьи актора под управлением другого взрослого.
  unmanagedChild: string;
  // Детский профиль другой семьи.
  otherFamilyChild: string;
  // Взрослый участник другой семьи.
  otherFamilyAdult: string;
};

export type ProfileIsolationFixture = {
  family: TestFamily;
  otherFamily: TestFamily;
  // Управляющий Р и Р2, member семьи А.
  manager: TestUser;
  managerCookie: string;
  // admin семьи А; управляет `unmanagedChild`, но не Р и не Р2.
  adult: TestUser;
  child: TestChildProfile;
  // Р2 — второй детский профиль того же управляющего (S-2).
  sibling: TestChildProfile;
  unmanagedChild: TestChildProfile;
  otherFamilyChild: TestChildProfile;
  otherFamilyAdult: TestUser;
  otherFamilyMember: TestUser;
  profiles: ProfileIsolationProfiles;
};

// Семья А: admin, member — управляющий Р и Р2, ребёнок под управлением admin. Семья Б: admin,
// member — управляющий ребёнка семьи Б. Данные профилей тест создаёт сам.
export async function createProfileIsolationFixture(
  ctx: TestContext,
): Promise<ProfileIsolationFixture> {
  const { a, b } = await createTwoFamilies(ctx);
  const child = await createChildProfile(ctx, a.family, a.member, 'Ребёнок Р');
  const sibling = await createChildProfile(ctx, a.family, a.member, 'Ребёнок Р2');
  const unmanagedChild = await createChildProfile(ctx, a.family, a.admin, 'Ребёнок admin');
  const otherFamilyChild = await createChildProfile(ctx, b.family, b.member, 'Ребёнок семьи Б');

  return {
    family: a.family,
    otherFamily: b.family,
    manager: a.member,
    managerCookie: await sessionCookie(ctx, a.member),
    adult: a.admin,
    child,
    sibling,
    unmanagedChild,
    otherFamilyChild,
    otherFamilyAdult: b.admin,
    otherFamilyMember: b.member,
    profiles: {
      child: child.profileId,
      adult: a.admin.profileId,
      unmanagedChild: unmanagedChild.profileId,
      otherFamilyChild: otherFamilyChild.profileId,
      otherFamilyAdult: b.admin.profileId,
    },
  };
}

// --- Помощник ---

const UNKNOWN_PROFILE_ID = '00000000-0000-4000-8000-000000000000';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };

export type ExpectProfileIsolatedOptions = {
  // Ключ записи `PROFILE_SCOPED_ROUTES`: каждый запрос помощника ДОЛЖЕН обработать этот роут.
  route: ProfileScopedRoute;
  // Приложение с `trackHandledRoutes`.
  app: ProfileIsolationApp;
  // Тестовая БД: снимок до и после каждого отказа.
  db: Db;
  // Cookie сессии управляющего Р. Сессия моложе суток: продление изменило бы строку `session`.
  actorCookie: string;
  profiles: ProfileIsolationProfiles;
  // Запрос к ресурсу Р без cookie и `X-Profile-Id`. Для POST, PUT, PATCH, DELETE нужен `origin`.
  request: InjectOptions;
  // S-2: запросы к ресурсу Р2 и к ресурсу самого управляющего; помощник шлёт их с заголовком Р.
  // У роута с параметром пути — не меньше двух.
  otherProfileRequests?: readonly InjectOptions[];
  // S-2: идентификаторы в теле. Каждый из `ids` (данные Р2 и управляющего) подставляется в тело
  // `payload(id)` запроса `request` с заголовком Р.
  bodyIds?: { ids: readonly string[]; payload: (id: string) => InjectOptions['payload'] };
};

// Управляющий Р запрашивает ресурс Р:
//   - `X-Profile-Id` взрослого участника семьи, детского профиля без управления, детского профиля
//     другой семьи, взрослого другой семьи, несуществующий UUID, не-UUID → `404 NOT_FOUND`, тело —
//     только конверт, снимок БД без изменений (FR-033);
//   - S-2: с заголовком Р — ресурсы Р2 и управляющего, идентификаторы Р2 и управляющего в теле →
//     `404`, снимок без изменений;
//   - контроль последним: тот же запрос с заголовком Р — не `404`. Возвращается его ответ.
// Каждый запрос обработан роутом `route` (S-3); после всех проверок ключ регистрируется для
// `assertProfileIsolationCoverage`.
export async function expectProfileIsolated({
  route,
  app,
  db,
  actorCookie,
  profiles,
  request,
  otherProfileRequests = [],
  bodyIds,
}: ExpectProfileIsolatedOptions): Promise<TestResponse> {
  if (route.includes(':') && otherProfileRequests.length < 2) {
    throw new Error(
      `expectProfileIsolated ${route}: нужны otherProfileRequests к ресурсам Р2 и управляющего (S-2)`,
    );
  }

  const withHeader = (options: InjectOptions, value: string): InjectOptions => ({
    ...options,
    headers: { ...options.headers, cookie: actorCookie, [SELECTED_PROFILE_HEADER]: value },
  });

  async function expectNotFound(options: InjectOptions, label: string): Promise<void> {
    const before = await dbSnapshot(db);
    const response = await injectOnRoute(app, route, options, label);
    const after = await dbSnapshot(db);

    expect(response.statusCode, `${label}: статус`).toBe(404);
    expectEnvelope(response, 404, 'NOT_FOUND');
    // Строгое равенство: в теле ничего, кроме кода (FR-033).
    expect(response.json<unknown>(), `${label}: тело`).toEqual(NOT_FOUND_BODY);
    expect(after, `${label}: БД без изменений`).toEqual(before);
  }

  const outside: readonly (readonly [string, string])[] = [
    ['взрослый участник семьи', profiles.adult],
    ['детский профиль без управления', profiles.unmanagedChild],
    ['детский профиль другой семьи', profiles.otherFamilyChild],
    ['взрослый другой семьи', profiles.otherFamilyAdult],
    ['несуществующий UUID', UNKNOWN_PROFILE_ID],
    ['не UUID', 'not-a-uuid'],
  ];

  for (const [title, value] of outside) {
    await expectNotFound(withHeader(request, value), `${route}, X-Profile-Id: ${title}`);
  }

  for (const [index, options] of otherProfileRequests.entries()) {
    await expectNotFound(
      withHeader(options, profiles.child),
      `${route}, S-2: ресурс Р2 или управляющего №${index + 1} с заголовком Р`,
    );
  }

  for (const id of bodyIds?.ids ?? []) {
    await expectNotFound(
      withHeader({ ...request, payload: bodyIds?.payload(id) }, profiles.child),
      `${route}, S-2: идентификатор Р2 или управляющего в теле (${id})`,
    );
  }

  const control = await injectOnRoute(
    app,
    route,
    withHeader(request, profiles.child),
    `${route}, контроль: заголовок Р`,
  );

  expect(control.statusCode, `${route}, контроль: заголовок Р — не 404`).not.toBe(404);
  expect(control.statusCode, `${route}, контроль: заголовок Р — успех`).toBeLessThan(400);

  calledRoutes.add(route);

  return control;
}
