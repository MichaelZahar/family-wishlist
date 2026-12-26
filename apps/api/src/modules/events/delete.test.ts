import type { Wishlist } from '@family-wishlist/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { event, wishlist, wishlistItem } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { listRow, setDay } from '../../test/archive.js';
import {
  addMember,
  addToWishlist,
  createEvent,
  createFamily,
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import {
  CHILD_ISOLATION_ACTORS,
  createChildIsolationFixture,
  expectChildIsolated,
  expectSiblingIsolated,
  injectAsManager,
} from '../../test/child-isolation.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// F4 T060, EV-5. Источник: specs/003-wishlists/tasks.md T060; spec.md US5 (сценарий 5), FR-028,
// FR-037, FR-040…FR-042, FR-045; contracts/api.md EV-5, «Уточнения» («EV-5: событие удаляется;
// у его вишлистов event становится null»), «Изоляция»; research.md R-1, R-2, R-11, R-16; AC-11;
// ✅ Q-34; D-14; SC-007; N-SEC-02.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

type Owner = { family: TestFamily; profileId: string };
type SendOptions = { cookie?: string; origin?: string | null };

describe('F4 T060 EV-5 DELETE /api/events/:eventId', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function deleteEvent(eventId: string, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({ method: 'DELETE', url: `/api/events/${eventId}`, headers });
  }

  async function actor(): Promise<{ owner: Owner; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      cookie: await sessionCookie(ctx, admin),
    };
  }

  async function eventExists(eventId: string): Promise<boolean> {
    const rows = await ctx.db.select({ id: event.id }).from(event).where(eq(event.id, eventId));

    return rows.length === 1;
  }

  function expectNoContent(response: TestResponse): void {
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('удаление (AC-11, ✅ Q-34, D-14, FR-037)', () => {
    it('F4 T060 AC-11: удаление → 204 без тела, Cache-Control: no-store; строки event нет', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);

      const response = await deleteEvent(created.id, { cookie });

      expectNoContent(response);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await eventExists(created.id)).toBe(false);
    });

    it('F4 T060 AC-11, ✅ Q-34, D-14, SC-007: у двух привязанных вишлистов event: null; вишлисты и их состав на месте', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);
      const first = await createWishlist(ctx, { ...owner, eventId: created.id });
      const second = await createWishlist(ctx, { ...owner, eventId: created.id });
      const item = await createWish(ctx, owner);
      await addToWishlist(ctx, {
        wishlistId: first.id,
        wishId: item.id,
        familyId: owner.family.id,
      });
      const itemsBefore = await ctx.db
        .select()
        .from(wishlistItem)
        .orderBy(asc(wishlistItem.wishlistId));

      expectNoContent(await deleteEvent(created.id, { cookie }));

      const rows = await ctx.db
        .select()
        .from(wishlist)
        .where(inArray(wishlist.id, [first.id, second.id]));
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.eventId).toBeNull();
      }
      expect(rows.find((row) => row.id === first.id)).toMatchObject({
        title: first.title,
        createdAt: first.createdAt,
      });
      expect(
        await ctx.db.select().from(wishlistItem).orderBy(asc(wishlistItem.wishlistId)),
      ).toEqual(itemsBefore);
      for (const list of [first, second]) {
        const response = await ctx.app.inject({
          method: 'GET',
          url: `/api/wishlists/${list.id}`,
          headers: { cookie },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json<Wishlist>().event).toBeNull();
      }
    });

    it('F4 T060 FR-037: удаляется только указанное событие', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);
      const other = await createEvent(ctx, owner);
      const bound = await createWishlist(ctx, { ...owner, eventId: other.id });

      expectNoContent(await deleteEvent(created.id, { cookie }));

      expect(await eventExists(other.id)).toBe(true);
      const [row] = await ctx.db.select().from(wishlist).where(eq(wishlist.id, bound.id));
      expect(row?.eventId).toBe(other.id);
    });

    it('F4 T060 FR-028: повторное удаление → 404, БД без изменений', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);
      expectNoContent(await deleteEvent(created.id, { cookie }));
      const before = await dbSnapshot(ctx.db);

      expectNotFound(await deleteEvent(created.id, { cookie }));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  // F9 T020. Источник: specs/011-gift-history/tasks.md T020; spec.md FR-006, FR-007, FR-009; US1.8;
  // contracts/api.md, EV-5; data-model.md, I-3; AC-9, D-14, D-44.
  it('F9 T020 US1.8, FR-007, FR-009: EV-5 — активный вишлист без события и без дня архива и через год; архивный того же события не изменён', async () => {
    setDay('2027-03-01');
    const { family, admin } = await createFamily(ctx);
    const owner = { family, profileId: admin.profileId };
    const own = await createEvent(ctx, {
      ...owner,
      type: 'custom',
      title: 'Именины',
      date: '1990-03-15',
      yearly: true,
    });
    const active = await createWishlist(ctx, { ...owner, eventId: own.id });
    const archived = await createWishlist(ctx, {
      ...owner,
      archived: { eventTitle: 'Именины', eventDate: '2026-03-15' },
    });
    const read = async (id: string) => {
      const response = await ctx.app.inject({
        method: 'GET',
        url: `/api/wishlists/${id}`,
        headers: { cookie: await sessionCookie(ctx, admin) },
      });
      return response.json<Wishlist>();
    };
    expect(await read(active.id)).toMatchObject({ archivesOn: '2027-03-22' });

    expectNoContent(await deleteEvent(own.id, { cookie: await sessionCookie(ctx, admin) }));

    expect(await read(active.id)).toMatchObject({ event: null, archivesOn: null, archive: null });
    expect(await listRow(ctx, archived.id)).toEqual(archived);
    expect(await read(archived.id)).toMatchObject({
      event: null,
      archivesOn: null,
      archive: { eventTitle: 'Именины', eventDate: '2026-03-15' },
    });
    setDay('2028-03-22');
    expect(await read(active.id)).toMatchObject({ archivesOn: null, archive: null });
  });

  describe('изоляция (FR-040, FR-041, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T060 FR-040, ✅ Q-41: %s удаляет событие %s своей семьи → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const users = { admin, member };
        const owner = { family, profileId: users[ownerRole].profileId };
        const created = await createEvent(ctx, owner);
        await createWishlist(ctx, { ...owner, eventId: created.id });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[actorRole]),
          request: {
            method: 'DELETE',
            url: `/api/events/${created.id}`,
            headers: { origin: ctx.config.appUrl },
          },
        });

        expect(await eventExists(created.id)).toBe(true);
        expectNoContent(
          await deleteEvent(created.id, { cookie: await sessionCookie(ctx, users[ownerRole]) }),
        );
      },
    );

    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T060 FR-041, N-SEC-02: %s семьи А удаляет событие %s семьи Б → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const ownerB = { family: b.family, profileId: b[ownerRole].profileId };
        const created = await createEvent(ctx, ownerB);
        await createWishlist(ctx, { ...ownerB, eventId: created.id });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: {
            method: 'DELETE',
            url: `/api/events/${created.id}`,
            headers: { origin: ctx.config.appUrl },
          },
        });

        expect(await eventExists(created.id)).toBe(true);
        expectNoContent(
          await deleteEvent(created.id, { cookie: await sessionCookie(ctx, b[ownerRole]) }),
        );
      },
    );
  });

  describe('единый 404 и порядок отказов (FR-042, FR-045, R-2, C19)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['не в формате UUID', 'not-a-uuid'],
    ])(
      'F4 T060 FR-042: eventId — %s → 404 NOT_FOUND, БД без изменений; своё → 204',
      async (_title, rawId) => {
        const { owner, cookie } = await actor();
        const created = await createEvent(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await deleteEvent(rawId, { cookie }));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectNoContent(await deleteEvent(created.id, { cookie }));
      },
    );

    it('F4 T060 FR-042: ответы на несуществующий и не-UUID eventId равны', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);

      const first = await deleteEvent(UNKNOWN_ID, { cookie });
      const second = await deleteEvent('not-a-uuid', { cookie });

      expectNotFound(first);
      expect(second.body).toBe(first.body);
      expectNoContent(await deleteEvent(created.id, { cookie }));
    });

    it('F4 T060 R-2: без сессии → 401 UNAUTHENTICATED, строка на месте; с сессией → 204', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await deleteEvent(created.id), 401, 'UNAUTHENTICATED');
      expectEnvelope(await deleteEvent('not-a-uuid'), 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectNoContent(await deleteEvent(created.id, { cookie }));
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F4 T060 FR-045, R-16: %s → 403 ORIGIN_NOT_ALLOWED, строка на месте; с Origin приложения → 204',
      async (_title, origin) => {
        const { owner, cookie } = await actor();
        const created = await createEvent(ctx, owner);
        await createWishlist(ctx, { ...owner, eventId: created.id });
        const before = await dbSnapshot(ctx.db);

        expectEnvelope(
          await deleteEvent(created.id, { cookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        // Контроль: отказ дан проверкой Origin, а не отсутствием роута.
        expectNoContent(await deleteEvent(created.id, { cookie }));
      },
    );
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «События», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 EV-5 DELETE /api/events/:eventId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «События» «%s» ❌: EV-5, событие ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 204',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createEvent(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Событие Р`,
      });
      const request = {
        method: 'DELETE' as const,
        url: `/api/events/${data.id}`,
        headers: { origin: ctx.config.appUrl },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(204);
    },
  );

  it('F8 T036 S-2, FR-033: EV-5, управляющий Р и Р2 — событие Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 204', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createEvent(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Событие Р2`,
    });
    const request = {
      method: 'DELETE' as const,
      url: `/api/events/${data.id}`,
      headers: { origin: ctx.config.appUrl },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(204);
  });
});
