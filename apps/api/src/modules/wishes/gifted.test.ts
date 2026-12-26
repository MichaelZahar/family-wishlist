import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { reservationKeys, withQueries } from '../../test/owner-privacy.js';

// F9 T008: поле `gifted` в ответах владельцу W-1…W-4, L-6, L-9 (specs/011-gift-history/spec.md,
// FR-016, FR-022, FR-023; contracts/api.md, «Типы»; research.md, R-8; data-model.md, I-5; C5, C13).
// Строки «подарено» — фабрика; переход в архив проверяет `modules/archive/gift.test.ts`. Вишлисты —
// без события: в архив не уходят. Данные вымышленные (C14).

const GUEST_NAME = 'Гость Зоя';

type Item = { id: string; gifted?: unknown };

type World = {
  family: TestFamily;
  cookie: string;
  // Выбранный профиль: детский или свой (`undefined`).
  profileId: string | undefined;
  giver: TestUser;
  list: TestWishlist;
  // В порядке пула — новые первыми; в вишлисте порядок обратный.
  wishes: {
    free: TestWish;
    byMember: TestWish;
    byGuest: TestWish;
    anonymous: TestWish;
    active: TestWish;
  };
};

describe('F9 T008 gifted в ответах владельцу', () => {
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

  // Пять желаний: свободное, подаренные участником, гостем и удалённым участником, забронированное.
  async function createWorld(owner: 'adult' | 'child' = 'adult'): Promise<World> {
    const { family, admin } = await createFamily(ctx);
    const giver = await addMember(ctx, family, { displayName: 'Борис-дарящий' });
    const child = owner === 'child' ? await createChildProfile(ctx, family, admin) : undefined;
    const profileId = child?.profileId ?? admin.profileId;
    const list = await createWishlist(ctx, { family, profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    const add = async (title: string, day: number) => {
      const wish = await createWish(ctx, {
        family,
        profileId,
        title,
        createdAt: new Date(Date.UTC(2026, 0, day)),
      });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      return wish;
    };
    const wishes = {
      active: await add('Активная бронь', 1),
      anonymous: await add('Подарок удалённого', 2),
      byGuest: await add('Подарок гостя', 3),
      byMember: await add('Подарок участника', 4),
      free: await add('Свободное', 5),
    };
    await createReservation(ctx, { wish: wishes.active, reserver: giver });
    await createReservation(ctx, { wish: wishes.anonymous, reserver: null, status: 'gifted' });
    await createGuestReservation(ctx, {
      wish: wishes.byGuest,
      link,
      guestName: GUEST_NAME,
      status: 'gifted',
    });
    await createReservation(ctx, { wish: wishes.byMember, reserver: giver, status: 'gifted' });

    return {
      family,
      cookie: await sessionCookie(ctx, admin),
      profileId: child?.profileId,
      giver,
      list,
      wishes,
    };
  }

  async function read(
    world: World,
    method: NonNullable<InjectOptions['method']>,
    url: string,
    payload?: object,
  ) {
    const response = await ctx.app.inject({
      method,
      url,
      headers: {
        origin: ctx.config.appUrl,
        cookie: world.cookie,
        ...(world.profileId === undefined ? {} : { [SELECTED_PROFILE_HEADER]: world.profileId }),
      },
      ...(payload === undefined ? {} : { payload }),
    });
    expect(response.statusCode, response.body).toBe(method === 'POST' ? 201 : 200);

    return response;
  }

  const LISTS = [
    ['W-1', () => '/api/wishes', 'pool'],
    ['L-6', (world: World) => `/api/wishlists/${world.list.id}/wishes`, 'wishlist'],
    ['L-9', (world: World) => `/api/wishlists/${world.list.id}/pool`, 'pool'],
  ] as const;

  describe.each(['adult', 'child'] as const)('владелец — %s', (owner) => {
    it.each(LISTS)(
      'F9 T008 FR-016, FR-022, FR-023 %s: gifted только у подаренных; активная бронь — false; порядок прежний',
      async (_route, url, order) => {
        const world = await createWorld(owner);
        const { free, byMember, byGuest, anonymous, active } = world.wishes;

        const response = await read(world, 'GET', url(world));

        const pool = [
          { id: free.id, gifted: false },
          { id: byMember.id, gifted: true },
          { id: byGuest.id, gifted: true },
          { id: anonymous.id, gifted: true },
          { id: active.id, gifted: false },
        ];
        const items = response.json<{ wishes: Item[] }>().wishes;
        expect(items.map(({ id, gifted }) => ({ id, gifted }))).toEqual(
          order === 'pool' ? pool : pool.reverse(),
        );
        // Имени, времени брони и ключей брони нет (FR-016, C13).
        expect(reservationKeys(response)).toEqual([]);
        for (const hidden of [world.giver.displayName, world.giver.profileId, GUEST_NAME]) {
          expect(response.body).not.toContain(hidden);
        }
      },
    );

    it.each([
      ['free', false],
      ['byMember', true],
      ['byGuest', true],
      ['anonymous', true],
      ['active', false],
    ] as const)('F9 T008 FR-016, FR-022 W-3, W-4: %s — gifted %s', async (name, gifted) => {
      const world = await createWorld(owner);
      const wish = world.wishes[name];
      const url = `/api/wishes/${wish.id}`;

      const got = await read(world, 'GET', url);
      const changed = await read(world, 'PUT', url, { title: 'Новое название' });

      expect(got.json<Item>()).toMatchObject({ id: wish.id, gifted });
      expect(changed.json<Item>()).toMatchObject({
        id: wish.id,
        title: 'Новое название',
        gifted,
      });
      for (const response of [got, changed]) expect(reservationKeys(response)).toEqual([]);
    });

    it('F9 T008 FR-016 W-2: новое желание — gifted false', async () => {
      const world = await createWorld(owner);

      const response = await read(world, 'POST', '/api/wishes', { title: 'Новое' });

      expect(response.json<Item>().gifted).toBe(false);
    });
  });

  it('F9 T008 D-01, C5, N-SEC-02: «подарено» другой семьи не влияет; в своей семье то же желание — true', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const owned = async (family: TestFamily, user: TestUser) =>
      createWish(ctx, { family, profileId: user.profileId, title: 'Одинаковое' });
    const wishA = await owned(a.family, a.admin);
    const wishB = await owned(b.family, b.admin);
    await createReservation(ctx, { wish: wishB, reserver: b.member, status: 'gifted' });
    const pool = async (user: TestUser) => {
      const response = await ctx.app.inject({
        method: 'GET',
        url: '/api/wishes',
        headers: { cookie: await sessionCookie(ctx, user) },
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ wishes: Item[] }>().wishes.map(({ id, gifted }) => ({ id, gifted }));
    };

    expect(await pool(a.admin)).toEqual([{ id: wishA.id, gifted: false }]);
    expect(await pool(b.admin)).toEqual([{ id: wishB.id, gifted: true }]);
  });

  // Столбцы — с именем таблицы: в подзапросе `"id"` без таблицы — чужая строка (F5 US1-1).
  it.each(LISTS)(
    'F9 T008 R-8, I-5, C5 %s: отметка — из gifted_wish по wish_id и family_id, таблица reservation не читается',
    async (_route, url) => {
      const world = await createWorld();

      const { queries } = await withQueries(() => read(world, 'GET', url(world)));

      const marked = queries.filter((query) => query.includes('"gifted_wish"'));
      expect(marked.length).toBeGreaterThan(0);
      for (const query of marked) {
        expect(query).toMatch(/"gifted_wish"\."wish_id" = "wish"\."id"/);
        expect(query).toContain('"gifted_wish"."family_id" =');
      }
      expect(queries.filter((query) => query.includes('"reservation"'))).toEqual([]);
    },
  );
});
