import type {
  EventsResponse,
  SharedWishlistPage,
  SharedWishlistsResponse,
  WishlistsResponse,
  WishPoolResponse,
} from '@family-wishlist/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { member, wishlistItem } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createEvent,
  createFamily,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestEvent,
  type TestFamily,
  type TestUser,
  type TestWish,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F5 T031, T043 · User Story 2, столбец «Получатель». Источник: specs/006-wishlist-access/tasks.md
// T031, T043 (L-14, L-15; факт ссылки получателю не раскрывается — US2 сценарий 5);
// spec.md US2 (сценарии 3…5), Edge Cases («Роль получателя изменена»), FR-014, FR-037, ✅ Q-12,
// ✅ Q-64; research.md R-22 («Столбец „Получатель“ (API)»), S-1, D1; docs/permissions.md,
// «Пул желаний», «Вишлисты», «События и напоминания», столбец «Получатель»; AC-8.
// Код US1 уже ограничен областями: падение подтверждается временной поломкой продукта (P-8, P-10).
// Данные вымышленные (C14).

const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };

// Получатель — member или admin семьи (✅ Q-12: admin с доступом — как получатель).
type Who = 'member' | 'admin';

type Setup = {
  family: TestFamily;
  owner: TestUser;
  recipient: TestUser;
  // Второй получатель вишлиста владельца — цель L-13.
  coRecipient: TestUser;
  // Член семьи без доступа — цель L-12.
  candidate: TestUser;
  wishlistId: string;
  ownerEvent: TestEvent;
  inList: [TestWish, TestWish];
  // Желание пула владельца вне вишлиста.
  poolOnly: TestWish;
  // Свои данные получателя: вишлист с одним желанием, желание вне вишлиста, событие.
  ownWishlistId: string;
  ownWish: TestWish;
  ownExtraWish: TestWish;
  ownEvent: TestEvent;
  recipientCookie: string;
  ownerCookie: string;
};

// Роут над вишлистом владельца: запрос получателя → 404; тот же запрос владельца → `ok`.
type OwnerRoute = {
  id: string;
  cell: string;
  ok: number;
  request(s: Setup): InjectOptions;
  // Запрос владельца для контроля, если отличается от запроса получателя.
  control?(s: Setup): InjectOptions;
};

const OWNER_WISHLIST_ROUTES: OwnerRoute[] = [
  {
    id: 'L-3',
    cell: '«Вишлисты» × «Видеть вишлист» — только через SH-2',
    ok: 200,
    request: (s) => ({ method: 'GET', url: `/api/wishlists/${s.wishlistId}` }),
  },
  {
    id: 'L-4',
    cell: '«Вишлисты» × «Создать / изменить / удалить» ❌',
    ok: 200,
    request: (s) => ({
      method: 'PUT',
      url: `/api/wishlists/${s.wishlistId}`,
      payload: { title: 'Подмена названия' },
    }),
  },
  {
    id: 'L-5',
    cell: '«Вишлисты» × «Создать / изменить / удалить» ❌',
    ok: 204,
    request: (s) => ({ method: 'DELETE', url: `/api/wishlists/${s.wishlistId}` }),
  },
  {
    id: 'L-6',
    cell: '«Вишлисты» × «Видеть вишлист» — только через SH-2',
    ok: 200,
    request: (s) => ({ method: 'GET', url: `/api/wishlists/${s.wishlistId}/wishes` }),
  },
  {
    id: 'L-7',
    cell: '«Вишлисты» × «Создать / изменить / удалить» ❌',
    ok: 204,
    // Получатель добавляет своё желание: отказ вызван только областью вишлиста.
    request: (s) => ({
      method: 'POST',
      url: `/api/wishlists/${s.wishlistId}/wishes`,
      payload: { wishIds: [s.ownExtraWish.id] },
    }),
    control: (s) => ({
      method: 'POST',
      url: `/api/wishlists/${s.wishlistId}/wishes`,
      payload: { wishIds: [s.poolOnly.id] },
    }),
  },
  {
    id: 'L-8',
    cell: '«Вишлисты» × «Создать / изменить / удалить» ❌',
    ok: 204,
    request: (s) => ({
      method: 'DELETE',
      url: `/api/wishlists/${s.wishlistId}/wishes/${s.inList[0].id}`,
    }),
  },
  {
    id: 'L-9',
    cell: '«Пул желаний» × «Видеть весь пул» ❌',
    ok: 200,
    request: (s) => ({ method: 'GET', url: `/api/wishlists/${s.wishlistId}/pool` }),
  },
  {
    id: 'L-11',
    cell: '«Вишлисты» × «Видеть получателей и ссылку вишлиста» ❌',
    ok: 200,
    request: (s) => ({ method: 'GET', url: `/api/wishlists/${s.wishlistId}/access` }),
  },
  {
    id: 'L-12',
    cell: '«Вишлисты» × «Открыть пользователю / отозвать» ❌ (открыть участнику В)',
    ok: 204,
    request: (s) => ({
      method: 'POST',
      url: `/api/wishlists/${s.wishlistId}/shares`,
      payload: { profileIds: [s.candidate.profileId] },
    }),
  },
  {
    id: 'L-13',
    cell: '«Вишлисты» × «Открыть пользователю / отозвать» ❌ (отозвать доступ В)',
    ok: 204,
    request: (s) => ({
      method: 'DELETE',
      url: `/api/wishlists/${s.wishlistId}/shares/${s.coRecipient.profileId}`,
    }),
  },
  // F5 T043: ссылка не создаётся и активная не отзывается — снимок БД без изменений.
  {
    id: 'L-14',
    cell: '«Вишлисты» × «Создать / отозвать ссылку» ❌ (выпустить)',
    ok: 201,
    request: (s) => ({ method: 'POST', url: `/api/wishlists/${s.wishlistId}/link` }),
  },
  {
    id: 'L-15',
    cell: '«Вишлисты» × «Создать / отозвать ссылку» ❌ (отозвать)',
    ok: 204,
    request: (s) => ({ method: 'DELETE', url: `/api/wishlists/${s.wishlistId}/link` }),
  },
];

// Роут над желанием или событием владельца: `id` желаний — из ответа SH-2, `id` события — из
// фабрики (в SH-2 его нет, R-12).
type OwnerResourceRoute = {
  id: string;
  cell: string;
  ok: number;
  request(wishId: string, eventId: string): InjectOptions;
};

const OWNER_RESOURCE_ROUTES: OwnerResourceRoute[] = [
  {
    id: 'W-3',
    cell: '«Пул желаний» × «Видеть весь пул» ❌',
    ok: 200,
    request: (wishId) => ({ method: 'GET', url: `/api/wishes/${wishId}` }),
  },
  {
    id: 'W-4',
    cell: '«Пул желаний» × «Создать / изменить / удалить желание» ❌',
    ok: 200,
    request: (wishId) => ({
      method: 'PUT',
      url: `/api/wishes/${wishId}`,
      payload: { title: 'Подмена желания' },
    }),
  },
  {
    id: 'W-5',
    cell: '«Пул желаний» × «Создать / изменить / удалить желание» ❌',
    ok: 204,
    request: (wishId) => ({ method: 'DELETE', url: `/api/wishes/${wishId}` }),
  },
  {
    id: 'L-10',
    cell: '«Пул желаний» × «Видеть весь пул» ❌',
    ok: 200,
    request: (wishId) => ({ method: 'GET', url: `/api/wishes/${wishId}/wishlists` }),
  },
  {
    id: 'EV-3',
    cell: '«События и напоминания» × «Видеть события» ❌',
    ok: 200,
    request: (_wishId, eventId) => ({ method: 'GET', url: `/api/events/${eventId}` }),
  },
  {
    id: 'EV-4',
    cell: '«События и напоминания» × «Создать / изменить / удалить событие» ❌',
    ok: 200,
    request: (_wishId, eventId) => ({
      method: 'PUT',
      url: `/api/events/${eventId}`,
      payload: { type: 'birthday', title: 'Подмена события', date: '1990-06-15', yearly: true },
    }),
  },
  {
    id: 'EV-5',
    cell: '«События и напоминания» × «Создать / изменить / удалить событие» ❌',
    ok: 204,
    request: (_wishId, eventId) => ({ method: 'DELETE', url: `/api/events/${eventId}` }),
  },
];

const WHO: Who[] = ['member', 'admin'];

describe('F5 T031 US2: столбец «Получатель» (R-22, AC-8, FR-014)', () => {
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

  function send(request: InjectOptions, cookie: string): Promise<TestResponse> {
    return ctx.app.inject({
      ...request,
      headers: { ...request.headers, cookie, origin: ctx.config.appUrl },
    });
  }

  // Владелец — member. Получатель — второй member или admin семьи (✅ Q-12). Ещё в семье: второй
  // получатель (цель L-13) и член семьи без доступа (цель L-12).
  async function setup(who: Who): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipient = who === 'admin' ? admin : await addMember(ctx, family);
    const coRecipient = await addMember(ctx, family, { displayName: 'Вера' });
    const candidate = await addMember(ctx, family, { displayName: 'Глеб' });

    const ownerEvent = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      title: 'День рождения Анны',
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: 'На день рождения',
      eventId: ownerEvent.id,
    });
    const first = await createWish(ctx, { family, profileId: owner.profileId, title: 'Наушники' });
    const second = await createWish(ctx, { family, profileId: owner.profileId, title: 'Книга' });
    const poolOnly = await createWish(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Только в пуле',
    });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: first.id, familyId: family.id });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: second.id, familyId: family.id });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: coRecipient.profileId });
    // T043: вишлист открыт и по ссылке — L-15 получателя её не отзывает.
    await createShareLink(ctx, { family, wishlistId: list.id });

    const ownWish = await createWish(ctx, { family, profileId: recipient.profileId });
    const ownExtraWish = await createWish(ctx, { family, profileId: recipient.profileId });
    const ownList = await createWishlist(ctx, { family, profileId: recipient.profileId });
    await addToWishlist(ctx, { wishlistId: ownList.id, wishId: ownWish.id, familyId: family.id });
    const ownEvent = await createEvent(ctx, { family, profileId: recipient.profileId });

    return {
      family,
      owner,
      recipient,
      coRecipient,
      candidate,
      wishlistId: list.id,
      ownerEvent,
      inList: [first, second],
      poolOnly,
      ownWishlistId: ownList.id,
      ownWish,
      ownExtraWish,
      ownEvent,
      recipientCookie: await sessionCookie(ctx, recipient),
      ownerCookie: await sessionCookie(ctx, owner),
    };
  }

  // Ответ 404 в конверте без данных ресурса, снимок БД прежний.
  async function expectDenied(request: InjectOptions, cookie: string): Promise<TestResponse> {
    const before = await dbSnapshot(ctx.db);

    const response = await send(request, cookie);

    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
    return response;
  }

  async function sharedPage(s: Setup): Promise<SharedWishlistPage> {
    const response = await send(
      { method: 'GET', url: `/api/shared-wishlists/${s.wishlistId}` },
      s.recipientCookie,
    );
    expect(response.statusCode).toBe(200);
    return response.json<SharedWishlistPage>();
  }

  async function itemsOf(wishlistId: string): Promise<string[]> {
    const rows = await ctx.db
      .select({ wishId: wishlistItem.wishId })
      .from(wishlistItem)
      .where(eq(wishlistItem.wishlistId, wishlistId))
      .orderBy(asc(wishlistItem.position));
    return rows.map((row) => row.wishId);
  }

  async function setRole(user: TestUser, family: TestFamily, role: Who): Promise<void> {
    const updated = await ctx.db
      .update(member)
      .set({ role })
      .where(and(eq(member.userId, user.userId), eq(member.organizationId, family.id)))
      .returning({ id: member.id });
    expect(updated).toHaveLength(1);
  }

  describe.each(WHO)('получатель — %s (✅ Q-12)', (who) => {
    it(`F5 T031 permissions.md «Вишлисты» × «Получатель» × «Видеть вишлист» ✅, «Пул желаний» × «Видеть желание внутри открытого вишлиста» ✅ (${who}): SH-1 и SH-2 → 200`, async () => {
      const s = await setup(who);

      const list = await send({ method: 'GET', url: '/api/shared-wishlists' }, s.recipientCookie);
      expect(list.statusCode).toBe(200);
      expect(list.json<SharedWishlistsResponse>().wishlists.map((item) => item.id)).toEqual([
        s.wishlistId,
      ]);

      const page = await sharedPage(s);
      expect(page.wishlist.title).toBe('На день рождения');
      expect(page.wishes.map((wish) => wish.id)).toEqual(s.inList.map((wish) => wish.id));
    });

    it.each(OWNER_WISHLIST_ROUTES)(
      `F5 T031 AC-8, FR-014, ✅ Q-64, permissions.md $cell × «Получатель» (${who}): $id с вишлистом владельца → 404, dbSnapshot без изменений; тот же запрос владельца проходит`,
      async (route) => {
        const s = await setup(who);
        const request = route.request(s);

        const response = await expectDenied(request, s.recipientCookie);
        expect(response.body).not.toContain('На день рождения');
        expect(response.body).not.toContain(s.coRecipient.displayName);
        expect(await itemsOf(s.wishlistId)).toEqual(s.inList.map((wish) => wish.id));

        // Доступ получателя не изменился: SH-2 по-прежнему отдаёт вишлист.
        await sharedPage(s);

        // Контроль: роут есть, отказ вызван областью — запрос владельца проходит.
        const control = route.control?.(s) ?? request;
        expect((await send(control, s.ownerCookie)).statusCode).toBe(route.ok);
      },
    );

    it.each(OWNER_RESOURCE_ROUTES)(
      `F5 T031 S-1, D1, permissions.md $cell × «Получатель» (${who}): $id с id желания владельца из SH-2 и id события владельца → 404, dbSnapshot без изменений`,
      async (route) => {
        const s = await setup(who);
        const page = await sharedPage(s);
        const wishId = page.wishes[0]?.id;
        expect(wishId).toBe(s.inList[0].id);
        const request = route.request(wishId ?? '', s.ownerEvent.id);

        const response = await expectDenied(request, s.recipientCookie);
        expect(response.body).not.toContain('Наушники');
        expect(response.body).not.toContain('День рождения Анны');

        // Контроль: тот же запрос владельца проходит.
        expect((await send(request, s.ownerCookie)).statusCode).toBe(route.ok);
      },
    );

    it(`F5 T031 S-1, permissions.md «Пул желаний» × «Получатель» × «Видеть весь пул» ❌ (${who}): L-7 в свой вишлист с wishId желания владельца → 404, состав не изменился; своё желание → 204`, async () => {
      const s = await setup(who);
      const request: InjectOptions = {
        method: 'POST',
        url: `/api/wishlists/${s.ownWishlistId}/wishes`,
        payload: { wishIds: [s.inList[0].id] },
      };

      await expectDenied(request, s.recipientCookie);
      expect(await itemsOf(s.ownWishlistId)).toEqual([s.ownWish.id]);

      // Вместе со своим желанием — тоже 404, ни одно не добавлено (AC-12 F4).
      await expectDenied(
        { ...request, payload: { wishIds: [s.ownExtraWish.id, s.inList[0].id] } },
        s.recipientCookie,
      );
      expect(await itemsOf(s.ownWishlistId)).toEqual([s.ownWish.id]);

      const control = await send(
        { ...request, payload: { wishIds: [s.ownExtraWish.id] } },
        s.recipientCookie,
      );
      expect(control.statusCode).toBe(204);
      expect(await itemsOf(s.ownWishlistId)).toEqual([s.ownWish.id, s.ownExtraWish.id]);
    });

    // Строка состава с желанием владельца в вишлисте получателя продуктом не создаётся (L-7 → 404);
    // фабрика вставляет её напрямую, чтобы проверка области желания в L-8 была наблюдаемой.
    it(`F5 T031 S-1, permissions.md «Пул желаний» × «Получатель» × «Создать / изменить / удалить желание» ❌ (${who}): L-8 из своего вишлиста с wishId желания владельца → 404, состав не изменился`, async () => {
      const s = await setup(who);
      await addToWishlist(ctx, {
        wishlistId: s.ownWishlistId,
        wishId: s.inList[0].id,
        familyId: s.family.id,
      });
      const before = await itemsOf(s.ownWishlistId);
      expect(before).toEqual([s.ownWish.id, s.inList[0].id]);

      await expectDenied(
        { method: 'DELETE', url: `/api/wishlists/${s.ownWishlistId}/wishes/${s.inList[0].id}` },
        s.recipientCookie,
      );
      expect(await itemsOf(s.ownWishlistId)).toEqual(before);
      // Состав вишлиста владельца тоже прежний.
      expect(await itemsOf(s.wishlistId)).toEqual(s.inList.map((wish) => wish.id));

      // Контроль: своё желание из своего вишлиста удаляется.
      const control = await send(
        { method: 'DELETE', url: `/api/wishlists/${s.ownWishlistId}/wishes/${s.ownWish.id}` },
        s.recipientCookie,
      );
      expect(control.statusCode).toBe(204);
    });

    it(`F5 T031 permissions.md «Пул желаний» × «Видеть весь пул» ❌, «Вишлисты» × «Видеть вишлист», «События и напоминания» × «Видеть события» ❌ × «Получатель» (${who}): W-1, L-1, EV-1 получателя — только свои данные`, async () => {
      const s = await setup(who);

      const pool = await send({ method: 'GET', url: '/api/wishes' }, s.recipientCookie);
      expect(pool.statusCode).toBe(200);
      expect(
        pool
          .json<WishPoolResponse>()
          .wishes.map((wish) => wish.id)
          .sort(),
      ).toEqual([s.ownWish.id, s.ownExtraWish.id].sort());

      const lists = await send({ method: 'GET', url: '/api/wishlists' }, s.recipientCookie);
      expect(lists.statusCode).toBe(200);
      expect(lists.json<WishlistsResponse>().wishlists.map((item) => item.id)).toEqual([
        s.ownWishlistId,
      ]);

      const events = await send({ method: 'GET', url: '/api/events' }, s.recipientCookie);
      expect(events.statusCode).toBe(200);
      expect(events.json<EventsResponse>().events.map((item) => item.id)).toEqual([s.ownEvent.id]);

      for (const response of [pool, lists, events]) {
        expect(response.body).not.toContain(s.wishlistId);
        expect(response.body).not.toContain(s.ownerEvent.id);
        expect(response.body).not.toContain(s.poolOnly.id);
        for (const wish of s.inList) expect(response.body).not.toContain(wish.id);
      }
    });
  });

  describe.each(WHO)(
    'факт ссылки получателю не раскрывается — %s (US2 сценарий 5, T043)',
    (who) => {
      it(`F5 T043 US2 сценарий 5, FR-013, ✅ Q-64 (${who}): владелец выпускает и отзывает ссылку через L-14, L-15 — ответы SH-1, SH-2 получателю не меняются, L-11 получателю → 404`, async () => {
        const s = await setup(who);
        const read = async () => [
          (await send({ method: 'GET', url: '/api/shared-wishlists' }, s.recipientCookie)).body,
          (
            await send(
              { method: 'GET', url: `/api/shared-wishlists/${s.wishlistId}` },
              s.recipientCookie,
            )
          ).body,
        ];
        const before = await read();

        const issued = await send(
          { method: 'POST', url: `/api/wishlists/${s.wishlistId}/link` },
          s.ownerCookie,
        );
        expect(issued.statusCode).toBe(201);
        expect(await read()).toEqual(before);
        await expectDenied(
          { method: 'GET', url: `/api/wishlists/${s.wishlistId}/access` },
          s.recipientCookie,
        );

        const revoked = await send(
          { method: 'DELETE', url: `/api/wishlists/${s.wishlistId}/link` },
          s.ownerCookie,
        );
        expect(revoked.statusCode).toBe(204);
        expect(await read()).toEqual(before);
        for (const body of before) {
          expect(body).not.toMatch(/share|link|token|isOpen|recipient/i);
        }
      });
    },
  );

  describe('смена роли получателя (Edge Cases, ✅ Q-12)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F5 T031 Edge Cases, ✅ Q-12: роль получателя %s → %s фабрикой — SH-2 → 200, L-3, L-4, L-11 → 404, dbSnapshot без изменений',
      async (from, to) => {
        const s = await setup(from);
        await setRole(s.recipient, s.family, to);

        const page = await sharedPage(s);
        expect(page.wishes.map((wish) => wish.id)).toEqual(s.inList.map((wish) => wish.id));

        for (const id of ['L-3', 'L-4', 'L-11']) {
          const route = OWNER_WISHLIST_ROUTES.find((item) => item.id === id);
          expect(route).toBeDefined();
          if (route) await expectDenied(route.request(s), s.recipientCookie);
        }
      },
    );
  });
});
