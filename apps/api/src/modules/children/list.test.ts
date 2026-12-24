import { childProfilesResponseSchema, type ChildProfilesResponse } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { profile } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createTwoFamilies,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { get, send } from '../../test/family-requests.js';
import { expectEnvelope } from '../../test/http.js';

// F8 T020 · CH-1 `GET /api/family/children`. Источник: specs/007-child-profiles/contracts/api.md,
// «Типы», CH-1, «Уточнения», «Изоляция»; research.md R-10, R-12; FR-008, FR-028, FR-035; бриф AC-15,
// AC-19. Детские профили создаются фабрикой `createChildProfile` (CH-2 проверяет `create.test.ts`).
// Данные вымышленные (C14).

const CHILDREN_URL = '/api/family/children';

function listChildren(ctx: TestApp, cookie: string) {
  return get(ctx, CHILDREN_URL, cookie);
}

function childrenOf(response: { json<T>(): T }): ChildProfilesResponse['children'] {
  return response.json<ChildProfilesResponse>().children;
}

describe('F8 T020 CH-1 GET /api/family/children', () => {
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

  it('T020 FR-028, «Уточнения» CH-1: детских профилей нет → 200 { children: [] }', async () => {
    const { family, admin } = await createFamily(ctx);
    await addMember(ctx, family);

    const response = await listChildren(ctx, await sessionCookie(ctx, admin));

    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toEqual({ children: [] });
  });

  it('T020 R-10, «Типы»: элемент — ключи ровно id, displayName, manager { profileId, displayName }; ответ проходит childProfilesResponseSchema', async () => {
    const { family, admin } = await createFamily(ctx);
    const manager = await addMember(ctx, family, { displayName: 'Борис' });
    const child = await createChildProfile(ctx, family, manager, 'Маша');

    const response = await listChildren(ctx, await sessionCookie(ctx, admin));

    expect(response.statusCode).toBe(200);
    const body = response.json<unknown>();
    expect(Object.keys(body as object)).toEqual(['children']);
    expect(childProfilesResponseSchema.safeParse(body).success).toBe(true);
    const [item] = childrenOf(response);
    expect(item).toEqual({
      id: child.profileId,
      displayName: 'Маша',
      manager: { profileId: manager.profileId, displayName: 'Борис' },
    });
    expect(Object.keys(item ?? {}).sort()).toEqual(['displayName', 'id', 'manager']);
    expect(Object.keys(item?.manager ?? {}).sort()).toEqual(['displayName', 'profileId']);
  });

  it('T020 «Типы», спека Assumptions: порядок — created_at по возрастанию, при равенстве — id', async () => {
    const { family, admin } = await createFamily(ctx);
    const manager = await addMember(ctx, family);
    const late = await createChildProfile(ctx, family, manager, 'Поздний');
    const tieA = await createChildProfile(ctx, family, manager, 'Равный А');
    const tieB = await createChildProfile(ctx, family, manager, 'Равный Б');
    const early = await createChildProfile(ctx, family, admin, 'Ранний');
    const setCreatedAt = (profileId: string, at: string) =>
      ctx.db
        .update(profile)
        .set({ createdAt: new Date(at) })
        .where(eq(profile.id, profileId));
    await setCreatedAt(late.profileId, '2026-03-01T00:00:00.000Z');
    await setCreatedAt(tieA.profileId, '2026-02-01T00:00:00.000Z');
    await setCreatedAt(tieB.profileId, '2026-02-01T00:00:00.000Z');
    await setCreatedAt(early.profileId, '2026-01-01T00:00:00.000Z');
    const ties = [tieA.profileId, tieB.profileId].sort();

    const response = await listChildren(ctx, await sessionCookie(ctx, admin));

    expect(response.statusCode).toBe(200);
    expect(childrenOf(response).map((child) => child.id)).toEqual([
      early.profileId,
      ...ties,
      late.profileId,
    ]);
  });

  it('T020 R-10: manager.displayName — текущее имя управляющего после E-3 PATCH /api/me', async () => {
    const { family, admin } = await createFamily(ctx);
    const manager = await addMember(ctx, family, { displayName: 'Борис' });
    const child = await createChildProfile(ctx, family, manager, 'Маша');
    const managerCookie = await sessionCookie(ctx, manager);

    const renamed = await send(
      ctx,
      'PATCH',
      '/api/me',
      { displayName: 'Борис Новый' },
      { cookie: managerCookie },
    );
    expect(renamed.statusCode).toBe(200);

    const response = await listChildren(ctx, await sessionCookie(ctx, admin));

    expect(response.statusCode).toBe(200);
    expect(childrenOf(response)).toEqual([
      {
        id: child.profileId,
        displayName: 'Маша',
        manager: { profileId: manager.profileId, displayName: 'Борис Новый' },
      },
    ]);
  });

  it('T020 FR-028, «Уточнения» CH-1, AC-15: member и admin получают одинаковый список — в том числе детские профили под чужим управлением', async () => {
    const { family, admin } = await createFamily(ctx);
    const member = await addMember(ctx, family);
    const other = await addMember(ctx, family);
    await createChildProfile(ctx, family, admin, 'Под admin');
    await createChildProfile(ctx, family, member, 'Под member');
    await createChildProfile(ctx, family, other, 'Под другим');

    const asAdmin = await listChildren(ctx, await sessionCookie(ctx, admin));
    const asMember = await listChildren(ctx, await sessionCookie(ctx, member));

    expect(asAdmin.statusCode).toBe(200);
    expect(asMember.statusCode).toBe(200);
    expect(childrenOf(asAdmin)).toHaveLength(3);
    expect(asMember.json<unknown>()).toEqual(asAdmin.json<unknown>());
  });

  it('T020 R-12, «Изоляция», N-SEC-02: детских профилей семьи Б в CH-1 семьи А нет; семья Б видит только свои', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const ownChild = await createChildProfile(ctx, a.family, a.member, 'Ребёнок А');
    const foreignChild = await createChildProfile(ctx, b.family, b.member, 'Ребёнок Б');

    const responseA = await listChildren(ctx, await sessionCookie(ctx, a.admin));
    const responseB = await listChildren(ctx, await sessionCookie(ctx, b.member));

    expect(childrenOf(responseA).map((child) => child.id)).toEqual([ownChild.profileId]);
    expect(responseA.body).not.toContain(foreignChild.profileId);
    expect(responseA.body).not.toContain('Ребёнок Б');
    expect(responseA.body).not.toContain(b.member.profileId);
    expect(childrenOf(responseB).map((child) => child.id)).toEqual([foreignChild.profileId]);
    expect(responseB.body).not.toContain(ownChild.profileId);
  });

  it('T020 FR-035, AC-19, C13: полей language, createdAt, familyId, userId и брони нет; email управляющего нет', async () => {
    const { family, admin } = await createFamily(ctx);
    const manager = await addMember(ctx, family);
    const child = await createChildProfile(ctx, family, manager, 'Маша');
    // Язык у детского профиля допустим в БД (D-11 — только у взрослого обязателен): в ответ не попадает.
    await ctx.db.update(profile).set({ language: 'en' }).where(eq(profile.id, child.profileId));

    const response = await listChildren(ctx, await sessionCookie(ctx, admin));

    expect(response.statusCode).toBe(200);
    const [item] = response.json<{ children: Record<string, unknown>[] }>().children;
    for (const key of ['language', 'createdAt', 'familyId', 'userId', 'avatarUrl']) {
      expect(item, key).not.toHaveProperty(key);
    }
    for (const fragment of [
      'language',
      'createdAt',
      'familyId',
      'userId',
      'reserv',
      'booking',
      family.id,
      manager.email,
      manager.userId,
    ]) {
      expect(response.body, fragment).not.toContain(fragment);
    }
  });

  it('T020 FR-037: без сессии → 401 UNAUTHENTICATED', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: CHILDREN_URL });

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
  });

  it('T020 contracts/api.md F1 «Общие правила»: ответ 200 — Cache-Control: no-store', async () => {
    const { family, admin } = await createFamily(ctx);
    await createChildProfile(ctx, family, admin, 'Маша');

    const response = await listChildren(ctx, await sessionCookie(ctx, admin));

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('T020 «Уточнения» CH-1: HEAD /api/family/children — как GET, тело пустое; без сессии — 401, тело пустое', async () => {
    const { family, admin } = await createFamily(ctx);
    await createChildProfile(ctx, family, admin, 'Маша');
    const cookie = await sessionCookie(ctx, admin);

    const getResponse = await listChildren(ctx, cookie);
    const head = await ctx.app.inject({ method: 'HEAD', url: CHILDREN_URL, headers: { cookie } });
    const anonymous = await ctx.app.inject({ method: 'HEAD', url: CHILDREN_URL });

    expect(getResponse.statusCode).toBe(200);
    expect(getResponse.body).toContain('Маша');
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
    expect(head.headers['content-type']).toBe(getResponse.headers['content-type']);
    expect(head.headers['cache-control']).toBe('no-store');
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.body).toBe('');
  });
});
