import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';

import type { Db } from '../db/client.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  sessionCookie,
  type TestChildProfile,
  type TestContext,
  type TestFamily,
  type TestUser,
} from './factories.js';
import type { TestResponse } from './http.js';
import { expectIsolated, type IsolationApp } from './isolation.js';

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, SC-003; бриф AC-7; docs/permissions.md, столбцы «Член семьи», «admin», «Управляющий».
// Ресурс детского профиля в файлах `ISOLATION_COVERED_ROUTES` F2–F5: взрослый без управления —
// member или admin — не видит и не меняет данные ребёнка ни без заголовка `X-Profile-Id`, ни с
// заголовком ребёнка (`404`, БД без изменений). Управляющий с заголовком ребёнка проходит.

// Ячейки `docs/permissions.md` для взрослого без управления: название ячейки и ключ актора.
export const CHILD_ISOLATION_ACTORS = [
  ['Член семьи', 'member'],
  ['admin', 'admin'],
] as const;

export type ChildIsolationActor = (typeof CHILD_ISOLATION_ACTORS)[number][1];

export type ChildIsolationFixture = {
  family: TestFamily;
  // admin А — без управления детскими профилями.
  admin: TestUser;
  // member В — без управления детскими профилями.
  member: TestUser;
  // member Б — управляющий Р и Р2.
  manager: TestUser;
  // Взрослый участник без управления — получатель доступа L-12, L-13.
  recipient: TestUser;
  // Р — детский профиль, ресурс которого запрашивается.
  child: TestChildProfile;
  // Р2 — второй детский профиль того же управляющего (S-2).
  sibling: TestChildProfile;
  cookies: Record<ChildIsolationActor | 'manager', string>;
};

// Одна семья: admin А, member Б — управляющий Р и Р2, member В, получатель. Данные профилей тест
// создаёт сам.
export async function createChildIsolationFixture(
  ctx: TestContext,
): Promise<ChildIsolationFixture> {
  const { family, admin } = await createFamily(ctx);
  const manager = await addMember(ctx, family, { displayName: 'Управляющий Б' });
  const member = await addMember(ctx, family, { displayName: 'Участник В' });
  const recipient = await addMember(ctx, family, { displayName: 'Получатель' });
  const child = await createChildProfile(ctx, family, manager, 'Ребёнок Р');
  const sibling = await createChildProfile(ctx, family, manager, 'Ребёнок Р2');

  return {
    family,
    admin,
    member,
    manager,
    recipient,
    child,
    sibling,
    cookies: {
      admin: await sessionCookie(ctx, admin),
      member: await sessionCookie(ctx, member),
      manager: await sessionCookie(ctx, manager),
    },
  };
}

// Запрос с заголовком `X-Profile-Id`.
export function withSelectedProfile(request: InjectOptions, profileId: string): InjectOptions {
  return {
    ...request,
    headers: { ...request.headers, [SELECTED_PROFILE_HEADER]: profileId },
  };
}

export type ExpectChildIsolatedOptions = {
  app: IsolationApp;
  db: Db;
  fixture: ChildIsolationFixture;
  // Взрослый без управления Р.
  actor: ChildIsolationActor;
  // Запрос к ресурсу Р без cookie и `X-Profile-Id`. Для POST, PUT, DELETE нужен `origin`.
  request: InjectOptions;
};

// Взрослый без управления запрашивает ресурс Р: без заголовка и с заголовком Р → `404 NOT_FOUND`,
// тело — только конверт, БД без изменений (`expectIsolated`). Тест ДОЛЖЕН рядом показать, что тот
// же запрос управляющего с заголовком Р проходит (`injectAsManager`).
export async function expectChildIsolated({
  app,
  db,
  fixture,
  actor,
  request,
}: ExpectChildIsolatedOptions): Promise<void> {
  const actorCookie = fixture.cookies[actor];

  await expectIsolated({ app, db, actorCookie, request });
  await expectIsolated({
    app,
    db,
    actorCookie,
    request: withSelectedProfile(request, fixture.child.profileId),
  });
}

// S-2: управляющий Р и Р2 с заголовком Р запрашивает ресурс Р2 → `404`, БД без изменений.
export async function expectSiblingIsolated({
  app,
  db,
  fixture,
  request,
}: Omit<ExpectChildIsolatedOptions, 'actor'>): Promise<void> {
  await expectIsolated({
    app,
    db,
    actorCookie: fixture.cookies.manager,
    request: withSelectedProfile(request, fixture.child.profileId),
  });
}

// Тот же запрос управляющего с заголовком профиля (по умолчанию — Р).
export function injectAsManager(
  app: IsolationApp,
  fixture: ChildIsolationFixture,
  request: InjectOptions,
  profileId: string = fixture.child.profileId,
): Promise<TestResponse> {
  return app.inject(
    withSelectedProfile(
      { ...request, headers: { ...request.headers, cookie: fixture.cookies.manager } },
      profileId,
    ),
  );
}
