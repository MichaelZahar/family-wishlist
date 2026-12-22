import { EVENT_LIMIT, SELECTED_PROFILE_HEADER, WISHLIST_LIMIT } from '@family-wishlist/shared';
import { asc, count, eq, inArray } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { event, wish, wishlist, wishlistItem } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createEvent,
  createFamily,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestChildProfile,
  type TestEvent,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';

// F8 T040. Источник: specs/007-child-profiles/tasks.md T040; spec.md US4 сценарии 1–4,
// FR-013…FR-015; research.md R-4 («Желание или событие другого профиля в вишлисте ребёнка» —
// `404`); data-model.md I-5, I-6; бриф AC-5; D-02, D-13, D-15, D-17.
// Управляющий «Маши» с `X-Profile-Id` ребёнка ведёт её события и вишлисты: владелец — ребёнок,
// данные управляющего не меняются; желание и событие управляющего в вишлисте ребёнка — `404`;
// лимиты вишлистов и событий — на каждый профиль отдельно.

const BIRTHDAY = {
  type: 'birthday',
  title: 'День рождения Маши',
  date: '2018-04-12',
  yearly: true,
} as const;

type Fixture = {
  family: TestFamily;
  manager: TestUser;
  managerCookie: string;
  child: TestChildProfile;
  // Пул ребёнка: 3 желания (US4 сценарий 1).
  childWishes: TestWish[];
  managerWish: TestWish;
  managerEvent: TestEvent;
  managerWishlist: TestWishlist;
};

describe('F8 T040 вишлисты и события ребёнка (US4; FR-013…FR-015; AC-5)', () => {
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

  // Семья: admin, member — управляющий «Маши». У управляющего свои желание, событие и вишлист
  // с этим желанием и событием.
  async function setup(): Promise<Fixture> {
    const { family } = await createFamily(ctx, { familyName: 'Семья Маши' });
    const manager = await addMember(ctx, family);
    const child = await createChildProfile(ctx, family, manager, 'Маша');
    const childWishes = [];

    for (const title of ['Самокат', 'Пазл', 'Краски']) {
      childWishes.push(await createWish(ctx, { family, profileId: child.profileId, title }));
    }

    const managerWish = await createWish(ctx, {
      family,
      profileId: manager.profileId,
      title: 'Желание управляющего',
    });
    const managerEvent = await createEvent(ctx, {
      family,
      profileId: manager.profileId,
      title: 'Событие управляющего',
    });
    const managerWishlist = await createWishlist(ctx, {
      family,
      profileId: manager.profileId,
      eventId: managerEvent.id,
      title: 'Вишлист управляющего',
    });

    await addToWishlist(ctx, {
      wishlistId: managerWishlist.id,
      wishId: managerWish.id,
      familyId: family.id,
    });

    return {
      family,
      manager,
      managerCookie: await sessionCookie(ctx, manager),
      child,
      childWishes,
      managerWish,
      managerEvent,
      managerWishlist,
    };
  }

  // Запрос управляющего; по умолчанию — с заголовком ребёнка. `null` — без заголовка.
  function send(fixture: Fixture, options: InjectOptions, profileId: string | null) {
    return ctx.app.inject({
      ...options,
      headers: {
        ...options.headers,
        cookie: fixture.managerCookie,
        origin: ctx.config.appUrl,
        ...(profileId === null ? {} : { [SELECTED_PROFILE_HEADER]: profileId }),
      },
    });
  }

  function asChild(fixture: Fixture, options: InjectOptions) {
    return send(fixture, options, fixture.child.profileId);
  }

  // Данные профиля: вишлисты, их состав, события, желания. Сравнение до и после — «не изменены».
  async function profileState(profileId: string) {
    const lists = await ctx.db
      .select()
      .from(wishlist)
      .where(eq(wishlist.ownerProfileId, profileId))
      .orderBy(asc(wishlist.id));
    const items =
      lists.length === 0
        ? []
        : await ctx.db
            .select()
            .from(wishlistItem)
            .where(
              inArray(
                wishlistItem.wishlistId,
                lists.map(({ id }) => id),
              ),
            )
            .orderBy(asc(wishlistItem.wishlistId), asc(wishlistItem.wishId));
    const events = await ctx.db
      .select()
      .from(event)
      .where(eq(event.profileId, profileId))
      .orderBy(asc(event.id));
    const wishes = await ctx.db
      .select()
      .from(wish)
      .where(eq(wish.ownerProfileId, profileId))
      .orderBy(asc(wish.id));

    return { lists, items, events, wishes };
  }

  async function wishlistCount(profileId: string): Promise<number> {
    const [row] = await ctx.db
      .select({ value: count() })
      .from(wishlist)
      .where(eq(wishlist.ownerProfileId, profileId));

    return row?.value ?? -1;
  }

  async function eventCount(profileId: string): Promise<number> {
    const [row] = await ctx.db
      .select({ value: count() })
      .from(event)
      .where(eq(event.profileId, profileId));

    return row?.value ?? -1;
  }

  async function itemsOf(wishlistId: string): Promise<string[]> {
    const rows = await ctx.db
      .select({ wishId: wishlistItem.wishId })
      .from(wishlistItem)
      .where(eq(wishlistItem.wishlistId, wishlistId))
      .orderBy(asc(wishlistItem.position));

    return rows.map(({ wishId }) => wishId);
  }

  async function wishlistRow(id: string) {
    const [row] = await ctx.db.select().from(wishlist).where(eq(wishlist.id, id));

    return row;
  }

  async function fillWishlists(family: TestFamily, profileId: string, total: number) {
    for (let index = 0; index < total; index += 1) {
      await createWishlist(ctx, { family, profileId });
    }
  }

  async function fillEvents(family: TestFamily, profileId: string, total: number) {
    for (let index = 0; index < total; index += 1) {
      await createEvent(ctx, { family, profileId });
    }
  }

  describe('US4 сценарий 1: событие и вишлист ребёнка (AC-5, FR-013, I-5)', () => {
    it('F8 T040 AC-5, FR-013, I-5: EV-2 «День рождения Маши», L-2 с eventId события ребёнка, L-7 с 3 желаниями ребёнка → владелец — ребёнок; данные управляющего не изменились', async () => {
      const fixture = await setup();
      const before = await profileState(fixture.manager.profileId);

      const created = await asChild(fixture, {
        method: 'POST',
        url: '/api/events',
        payload: BIRTHDAY,
      });

      expect(created.statusCode).toBe(201);
      const eventId = created.json<{ id: string }>().id;
      const [eventRow] = await ctx.db.select().from(event).where(eq(event.id, eventId));
      expect(eventRow).toMatchObject({
        profileId: fixture.child.profileId,
        familyId: fixture.family.id,
        title: BIRTHDAY.title,
      });

      const list = await asChild(fixture, {
        method: 'POST',
        url: '/api/wishlists',
        payload: { title: 'На день рождения Маши', eventId },
      });

      expect(list.statusCode).toBe(201);
      const wishlistId = list.json<{ id: string }>().id;

      const added = await asChild(fixture, {
        method: 'POST',
        url: `/api/wishlists/${wishlistId}/wishes`,
        payload: { wishIds: fixture.childWishes.map(({ id }) => id) },
      });

      expect(added.statusCode).toBe(204);
      expect(await wishlistRow(wishlistId)).toMatchObject({
        ownerProfileId: fixture.child.profileId,
        familyId: fixture.family.id,
        eventId,
      });
      expect((await itemsOf(wishlistId)).sort()).toEqual(
        fixture.childWishes.map(({ id }) => id).sort(),
      );
      expect(await profileState(fixture.manager.profileId)).toEqual(before);
    });

    it('F8 T040 FR-013: L-1 и EV-1 с заголовком ребёнка — только созданное для ребёнка; без заголовка — только данные управляющего', async () => {
      const fixture = await setup();

      const created = await asChild(fixture, {
        method: 'POST',
        url: '/api/events',
        payload: BIRTHDAY,
      });
      const eventId = created.json<{ id: string }>().id;
      const list = await asChild(fixture, {
        method: 'POST',
        url: '/api/wishlists',
        payload: { title: 'На день рождения Маши', eventId },
      });
      const wishlistId = list.json<{ id: string }>().id;

      const wishlistIds = (response: { json: <T>() => T }) =>
        response.json<{ wishlists: { id: string }[] }>().wishlists.map(({ id }) => id);
      const eventIds = (response: { json: <T>() => T }) =>
        response.json<{ events: { id: string }[] }>().events.map(({ id }) => id);

      const childLists = await asChild(fixture, { method: 'GET', url: '/api/wishlists' });
      const childEvents = await asChild(fixture, { method: 'GET', url: '/api/events' });
      const ownLists = await send(fixture, { method: 'GET', url: '/api/wishlists' }, null);
      const ownEvents = await send(fixture, { method: 'GET', url: '/api/events' }, null);

      expect(wishlistIds(childLists)).toEqual([wishlistId]);
      expect(eventIds(childEvents)).toEqual([eventId]);
      expect(wishlistIds(ownLists)).toEqual([fixture.managerWishlist.id]);
      expect(eventIds(ownEvents)).toEqual([fixture.managerEvent.id]);
    });
  });

  describe('US4 сценарий 2: данные управляющего в вишлисте ребёнка — отказ (FR-014, D-02, D-13, I-6)', () => {
    it('F8 T040 FR-014, D-13: L-2 с eventId события управляющего → 404; вишлист не создан', async () => {
      const fixture = await setup();
      const childBefore = await profileState(fixture.child.profileId);
      const managerBefore = await profileState(fixture.manager.profileId);

      const response = await asChild(fixture, {
        method: 'POST',
        url: '/api/wishlists',
        payload: { title: 'К чужому событию', eventId: fixture.managerEvent.id },
      });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(await profileState(fixture.child.profileId)).toEqual(childBefore);
      expect(await profileState(fixture.manager.profileId)).toEqual(managerBefore);
    });

    it('F8 T040 FR-014, D-13: L-4 вишлиста ребёнка с eventId события управляющего → 404; вишлист не изменён', async () => {
      const fixture = await setup();
      const childEvent = await createEvent(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: 'Событие Маши',
      });
      const childList = await createWishlist(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        eventId: childEvent.id,
        title: 'Вишлист Маши',
      });
      const before = await wishlistRow(childList.id);
      const managerBefore = await profileState(fixture.manager.profileId);

      const response = await asChild(fixture, {
        method: 'PUT',
        url: `/api/wishlists/${childList.id}`,
        payload: { title: 'Переименован', eventId: fixture.managerEvent.id },
      });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(await wishlistRow(childList.id)).toEqual(before);
      expect(await profileState(fixture.manager.profileId)).toEqual(managerBefore);
    });

    it.each([
      ['только желание управляющего', (f: Fixture) => [f.managerWish.id]],
      [
        'желания ребёнка и желание управляющего',
        (f: Fixture) => [...f.childWishes.map(({ id }) => id), f.managerWish.id],
      ],
    ] as const)(
      'F8 T040 FR-014, D-02: L-7 в вишлист ребёнка — %s → 404; состав не изменён',
      async (_title, wishIdsOf) => {
        const fixture = await setup();
        const childList = await createWishlist(ctx, {
          family: fixture.family,
          profileId: fixture.child.profileId,
          title: 'Вишлист Маши',
        });
        const [first] = fixture.childWishes;
        await addToWishlist(ctx, {
          wishlistId: childList.id,
          wishId: first!.id,
          familyId: fixture.family.id,
        });
        const before = await wishlistRow(childList.id);
        const managerBefore = await profileState(fixture.manager.profileId);

        const response = await asChild(fixture, {
          method: 'POST',
          url: `/api/wishlists/${childList.id}/wishes`,
          payload: { wishIds: wishIdsOf(fixture) },
        });

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(await itemsOf(childList.id)).toEqual([first!.id]);
        expect(await wishlistRow(childList.id)).toEqual(before);
        expect(await profileState(fixture.manager.profileId)).toEqual(managerBefore);
      },
    );
  });

  describe('US4 сценарий 3: лимиты на каждый профиль (FR-015, D-15, D-17)', () => {
    it('F8 T040 FR-015, D-15, D-17: у управляющего 50 вишлистов и 50 событий — L-2 и EV-2 ребёнка → 201', async () => {
      const fixture = await setup();
      const { family, manager, child } = fixture;
      // У управляющего уже 1 вишлист и 1 событие из setup.
      await fillWishlists(family, manager.profileId, WISHLIST_LIMIT - 1);
      await fillEvents(family, manager.profileId, EVENT_LIMIT - 1);

      // Контроль: управляющий от своего имени упирается в лимиты.
      expectEnvelope(
        await send(
          fixture,
          { method: 'POST', url: '/api/wishlists', payload: { title: 'Свой 51-й' } },
          null,
        ),
        409,
        'WISHLIST_LIMIT_REACHED',
      );
      expectEnvelope(
        await send(fixture, { method: 'POST', url: '/api/events', payload: BIRTHDAY }, null),
        409,
        'EVENT_LIMIT_REACHED',
      );

      const list = await asChild(fixture, {
        method: 'POST',
        url: '/api/wishlists',
        payload: { title: 'Вишлист Маши' },
      });
      const created = await asChild(fixture, {
        method: 'POST',
        url: '/api/events',
        payload: BIRTHDAY,
      });

      expect(list.statusCode).toBe(201);
      expect(created.statusCode).toBe(201);
      expect(await wishlistCount(child.profileId)).toBe(1);
      expect(await eventCount(child.profileId)).toBe(1);
      expect(await wishlistCount(manager.profileId)).toBe(WISHLIST_LIMIT);
      expect(await eventCount(manager.profileId)).toBe(EVENT_LIMIT);
    });

    it('F8 T040 FR-015, D-15: у ребёнка 50 вишлистов — 51-й L-2 → 409 WISHLIST_LIMIT_REACHED; вишлистов ребёнка 50; управляющий создаёт свой', async () => {
      const fixture = await setup();
      const { family, manager, child } = fixture;
      await fillWishlists(family, child.profileId, WISHLIST_LIMIT);

      expectEnvelope(
        await asChild(fixture, {
          method: 'POST',
          url: '/api/wishlists',
          payload: { title: 'Пятьдесят первый' },
        }),
        409,
        'WISHLIST_LIMIT_REACHED',
      );
      expect(await wishlistCount(child.profileId)).toBe(WISHLIST_LIMIT);

      const own = await send(
        fixture,
        { method: 'POST', url: '/api/wishlists', payload: { title: 'Свой' } },
        null,
      );
      expect(own.statusCode).toBe(201);
      expect(await wishlistCount(manager.profileId)).toBe(2);
    });

    it('F8 T040 FR-015, D-17: у ребёнка 50 событий — 51-е EV-2 → 409 EVENT_LIMIT_REACHED; событий ребёнка 50; управляющий создаёт своё', async () => {
      const fixture = await setup();
      const { family, manager, child } = fixture;
      await fillEvents(family, child.profileId, EVENT_LIMIT);

      expectEnvelope(
        await asChild(fixture, { method: 'POST', url: '/api/events', payload: BIRTHDAY }),
        409,
        'EVENT_LIMIT_REACHED',
      );
      expect(await eventCount(child.profileId)).toBe(EVENT_LIMIT);

      const own = await send(
        fixture,
        { method: 'POST', url: '/api/events', payload: BIRTHDAY },
        null,
      );
      expect(own.statusCode).toBe(201);
      expect(await eventCount(manager.profileId)).toBe(2);
    });
  });

  describe('US4 сценарий 4: изменение и удаление данных ребёнка (FR-013)', () => {
    async function childData(fixture: Fixture) {
      const childEvent = await createEvent(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: 'Событие Маши',
      });
      const childList = await createWishlist(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        eventId: childEvent.id,
        title: 'Вишлист Маши',
      });

      for (const item of fixture.childWishes) {
        await addToWishlist(ctx, {
          wishlistId: childList.id,
          wishId: item.id,
          familyId: fixture.family.id,
        });
      }

      return { childEvent, childList };
    }

    it('F8 T040 US4-4: L-4 вишлиста ребёнка → 200, изменён вишлист ребёнка; данные управляющего не изменились', async () => {
      const fixture = await setup();
      const { childEvent, childList } = await childData(fixture);
      const managerBefore = await profileState(fixture.manager.profileId);

      const response = await asChild(fixture, {
        method: 'PUT',
        url: `/api/wishlists/${childList.id}`,
        payload: { title: 'Маше на лето', eventId: childEvent.id },
      });

      expect(response.statusCode).toBe(200);
      expect(await wishlistRow(childList.id)).toMatchObject({
        title: 'Маше на лето',
        eventId: childEvent.id,
        ownerProfileId: fixture.child.profileId,
      });
      expect(await profileState(fixture.manager.profileId)).toEqual(managerBefore);
    });

    it('F8 T040 US4-4: L-5 вишлиста ребёнка → 204, вишлиста нет, желания ребёнка на месте; данные управляющего не изменились', async () => {
      const fixture = await setup();
      const { childList } = await childData(fixture);
      const managerBefore = await profileState(fixture.manager.profileId);

      const response = await asChild(fixture, {
        method: 'DELETE',
        url: `/api/wishlists/${childList.id}`,
      });

      expect(response.statusCode).toBe(204);
      expect(await wishlistRow(childList.id)).toBeUndefined();
      expect(
        (await profileState(fixture.child.profileId)).wishes.map(({ id }) => id).sort(),
      ).toEqual(fixture.childWishes.map(({ id }) => id).sort());
      expect(await profileState(fixture.manager.profileId)).toEqual(managerBefore);
    });

    it('F8 T040 US4-4: EV-4 события ребёнка → 200, изменено событие ребёнка; данные управляющего не изменились', async () => {
      const fixture = await setup();
      const { childEvent } = await childData(fixture);
      const managerBefore = await profileState(fixture.manager.profileId);

      const response = await asChild(fixture, {
        method: 'PUT',
        url: `/api/events/${childEvent.id}`,
        payload: { ...BIRTHDAY, title: 'Маше 8 лет' },
      });

      expect(response.statusCode).toBe(200);
      const [row] = await ctx.db.select().from(event).where(eq(event.id, childEvent.id));
      expect(row).toMatchObject({
        title: 'Маше 8 лет',
        date: BIRTHDAY.date,
        profileId: fixture.child.profileId,
      });
      expect(await profileState(fixture.manager.profileId)).toEqual(managerBefore);
    });

    it('F8 T040 US4-4: EV-5 события ребёнка → 204, события нет, вишлист ребёнка без события; данные управляющего не изменились', async () => {
      const fixture = await setup();
      const { childEvent, childList } = await childData(fixture);
      const managerBefore = await profileState(fixture.manager.profileId);

      const response = await asChild(fixture, {
        method: 'DELETE',
        url: `/api/events/${childEvent.id}`,
      });

      expect(response.statusCode).toBe(204);
      expect(await ctx.db.select().from(event).where(eq(event.id, childEvent.id))).toEqual([]);
      expect(await wishlistRow(childList.id)).toMatchObject({
        ownerProfileId: fixture.child.profileId,
        eventId: null,
      });
      expect(await profileState(fixture.manager.profileId)).toEqual(managerBefore);
    });
  });
});
