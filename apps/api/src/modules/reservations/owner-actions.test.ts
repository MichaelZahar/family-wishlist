import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createEvent,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import {
  comparable,
  type OwnerRequest,
  ownerSend,
  reservationBytes,
  reservationKeys,
  RESERVERS,
} from '../../test/owner-privacy.js';

// F6 T036, действия владельца с забронированным желанием. Источник: specs/010-reservations/tasks.md
// T036; spec.md US2 (сценарий 3), FR-014, SC-008, AC-6; N-PRV-02; D-09, D-14, D-22, D-41; FR-025 F2,
// FR-027 F4, FR-035 F5; research.md R-4 «Действия владельца». Одновременность с бронью — race.test.ts.
// Реализация уже есть: падение подтверждает временная поломка продукта, T040.

const OWNERS = [
  ['владелец', false],
  ['управляющий ребёнка', true],
] as const;

const CASES = OWNERS.flatMap(([who, child]) =>
  RESERVERS.map(([by, reserver]) => [who, by, child, reserver] as const),
);

type Bundle = Awaited<ReturnType<typeof createBundle>>;
type Action = {
  title: string;
  status: number;
  request: (b: Bundle) => Pick<OwnerRequest, 'method' | 'url' | 'payload'>;
};

// Порядок позволяет выполнить все действия подряд с одним набором.
const ACTIONS: readonly Action[] = [
  {
    title: 'W-4, цена (FR-025 F2)',
    status: 200,
    request: (b) => ({
      method: 'PUT',
      url: `/api/wishes/${b.wish.id}`,
      payload: { title: 'Наушники', price: '2490.00', currency: 'RUB' },
    }),
  },
  {
    title: 'L-4, название (FR-027 F4)',
    status: 200,
    request: (b) => ({
      method: 'PUT',
      url: `/api/wishlists/${b.list.id}`,
      payload: { title: 'К празднику', eventId: b.event.id },
    }),
  },
  {
    title: 'L-13, отзыв доступа дарящего (D-41, FR-035 F5)',
    status: 204,
    request: (b) => ({
      method: 'DELETE',
      url: `/api/wishlists/${b.list.id}/shares/${b.giver.profileId}`,
    }),
  },
  {
    title: 'L-14, новая ссылка (D-41, FR-035 F5)',
    status: 201,
    request: (b) => ({ method: 'POST', url: `/api/wishlists/${b.list.id}/link` }),
  },
  {
    title: 'L-15, отзыв ссылки (D-41, FR-035 F5)',
    status: 204,
    request: (b) => ({ method: 'DELETE', url: `/api/wishlists/${b.list.id}/link` }),
  },
  {
    title: 'EV-5, удаление события (D-14)',
    status: 204,
    request: (b) => ({ method: 'DELETE', url: `/api/events/${b.event.id}` }),
  },
  {
    title: 'L-8, исключение желания (D-41, FR-027 F4)',
    status: 204,
    request: (b) => ({
      method: 'DELETE',
      url: `/api/wishlists/${b.list.id}/wishes/${b.wish.id}`,
    }),
  },
  {
    title: 'L-5, удаление вишлиста (D-22, FR-027 F4)',
    status: 204,
    request: (b) => ({ method: 'DELETE', url: `/api/wishlists/${b.list.id}` }),
  },
  {
    title: 'W-5, удаление желания (D-09, FR-025 F2)',
    status: 204,
    request: (b) => ({ method: 'DELETE', url: `/api/wishes/${b.wish.id}` }),
  },
];

// Событие, вишлист с одним желанием, доступ дарящего и ссылка. Данные наборов одинаковы.
async function createBundle(
  ctx: TestApp,
  { family, profileId, giver }: { family: TestFamily; profileId: string; giver: TestUser },
) {
  const event = await createEvent(ctx, { family, profileId, title: 'День рождения' });
  const list = await createWishlist(ctx, {
    family,
    profileId,
    eventId: event.id,
    title: 'Подарки',
  });
  const wish = await createWish(ctx, {
    family,
    profileId,
    title: 'Наушники',
    price: '1990.00',
    currency: 'RUB',
  });
  await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
  await shareWishlist(ctx, { family, wishlistId: list.id, profileId: giver.profileId });
  const link = await createShareLink(ctx, { family, wishlistId: list.id });

  return { event, list, wish, link, giver };
}

describe('F6 T036: действия владельца и управляющего с забронированным желанием', () => {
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

  // Два одинаковых набора одного владельца: желание `reserved` занято, `free` — свободно.
  async function setup(child: boolean, reserver: 'member' | 'guest') {
    const { family } = await createFamily(ctx);
    const actor = await addMember(ctx, family, { displayName: 'Анна' });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const kid = await createChildProfile(ctx, family, actor, 'Ребёнок');
    const profileId = child ? kid.profileId : actor.profileId;
    const reserved = await createBundle(ctx, { family, profileId, giver });
    const free = await createBundle(ctx, { family, profileId, giver });

    if (reserver === 'member') {
      await createReservation(ctx, { wish: reserved.wish, reserver: giver });
    } else {
      await createGuestReservation(ctx, {
        wish: reserved.wish,
        link: reserved.link,
        guestName: 'Тётя Зоя',
      });
    }
    const bytes = await reservationBytes(ctx);
    expect(bytes).toHaveLength(1);

    return {
      reserved,
      free,
      bytes,
      cookie: await sessionCookie(ctx, actor),
      selected: child ? kid.profileId : undefined,
    };
  }

  // Действие с обоими наборами: ответы совпадают, строка брони побайтно прежняя.
  async function expectSameAction(s: Awaited<ReturnType<typeof setup>>, action: Action) {
    const perform = async (bundle: Bundle) => {
      const response = await ownerSend(ctx, {
        ...action.request(bundle),
        cookie: s.cookie,
        profileId: s.selected,
      });
      expect(response.statusCode, `${action.title}: ${response.body}`).toBe(action.status);
      expect(reservationKeys(response), action.title).toEqual([]);

      return comparable(response, {
        [bundle.event.id]: 'событие',
        [bundle.list.id]: 'вишлист',
        [bundle.wish.id]: 'желание',
      });
    };

    const withReservation = await perform(s.reserved);
    expect(await reservationBytes(ctx), action.title).toEqual(s.bytes);

    expect(withReservation, action.title).toEqual(await perform(s.free));
    expect(await reservationBytes(ctx), action.title).toEqual(s.bytes);
  }

  describe.each(ACTIONS)('$title', (action) => {
    it.each(CASES)(
      'F6 T036 US2.3, FR-014, AC-6, N-PRV-02, SC-008: %s, бронировал %s — ответ тот же, что без брони; строка reservation побайтно прежняя',
      async (_who, _by, child, reserver) => {
        await expectSameAction(await setup(child, reserver), action);
      },
    );
  });

  it.each(CASES)(
    'F6 T036 US2.3, FR-014, D-41, SC-008: %s, бронировал %s — все действия подряд: каждый ответ тот же, что без брони; бронь сохраняется после каждого',
    async (_who, _by, child, reserver) => {
      const s = await setup(child, reserver);

      for (const action of ACTIONS) await expectSameAction(s, action);
    },
  );
});
