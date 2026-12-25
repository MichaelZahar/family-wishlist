import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import { giftState, wishIdsOf } from '../../test/archive.js';
import { createChildIsolationFixture } from '../../test/child-isolation.js';
import {
  addToWishlist,
  createEvent,
  createReservation,
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestWish,
} from '../../test/factories.js';
import { get, send } from '../../test/family-requests.js';
import {
  addWishes,
  closeTo,
  deleteWishlist,
  excludeWish,
  openTo,
} from '../../test/feed-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F9 T021, изменения архивного вишлиста. Источник: specs/011-gift-history/tasks.md T021; spec.md
// FR-024, FR-028, FR-029, FR-044, US1.6, US1.7, US3.6; contracts/api.md, «Изменения действующих
// роутов», «Уточнения»; AC-9, AC-13; D-41, D-44; ✅ Q-112; N-PRV-01, N-SEC-02.

const ARCHIVED_BODY = { error: { code: 'WISHLIST_ARCHIVED', message: 'WISHLIST_ARCHIVED' } };
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const NEW_EVENT = { type: 'custom', title: 'Новое', date: '2099-12-31', yearly: false };

type Sender = { cookie: string; profileId?: string };

describe('F9 T021: архивный вишлист менять нельзя (R-HIS-07)', () => {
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

  // Вишлист архива с тремя желаниями: свободное, занятое, подаренное; те же три — вне вишлиста.
  async function archivedList(family: TestFamily, profileId: string, giverId: string) {
    const by = { family, profileId };
    const wishes = async (): Promise<Record<'free' | 'taken' | 'gifted', TestWish>> => {
      const result = {
        free: await createWish(ctx, by),
        taken: await createWish(ctx, by),
        gifted: await createWish(ctx, by),
      };
      const reserver = { profileId: giverId };
      await createReservation(ctx, { wish: result.taken, reserver });
      await createReservation(ctx, { wish: result.gifted, reserver, status: 'gifted' });
      return result;
    };
    const inside = await wishes();
    const outside = await wishes();
    const event = await createEvent(ctx, by);
    const list = await createWishlist(ctx, {
      ...by,
      archived: { eventTitle: 'Именины', eventDate: '2026-03-15' },
    });
    for (const wish of Object.values(inside)) {
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    }
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: giverId });

    return { list, inside, outside, event };
  }

  // Владелец — admin; во втором случае вишлист ребёнка, запрос — управляющего.
  async function setup(kind: 'owner' | 'manager') {
    const fixture = await createChildIsolationFixture(ctx);
    const { family, admin, child, member, recipient, cookies } = fixture;
    const profileId = kind === 'owner' ? admin.profileId : child.profileId;
    const data = await archivedList(family, profileId, recipient.profileId);
    const foreignWish = await createWish(ctx, { family, profileId: member.profileId });
    const as: Sender =
      kind === 'owner'
        ? { cookie: cookies.admin }
        : { cookie: cookies.manager, profileId: child.profileId };

    return { ...fixture, ...data, foreignWish, as, by: { family, profileId } };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  function putList(s: Sender, id: string, payload: object) {
    return send(ctx, 'PUT', `/api/wishlists/${id}`, payload, s);
  }

  function issueLink(s: Sender, id: string) {
    return send(ctx, 'POST', `/api/wishlists/${id}/link`, undefined, s);
  }

  function options({ profileId }: Sender) {
    return profileId === undefined ? {} : { profileId };
  }

  function expectArchived(response: TestResponse) {
    expectEnvelope(response, 409, 'WISHLIST_ARCHIVED');
    expect(response.json<unknown>()).toEqual(ARCHIVED_BODY);
  }

  function expectNotFound(response: TestResponse) {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  const SUBJECTS = [
    ['владелец', 'owner'],
    ['управляющий ребёнка', 'manager'],
  ] as const;

  const REFUSED: readonly (readonly [string, (s: Setup) => Promise<TestResponse>])[] = [
    ['L-4 — название', (s) => putList(s.as, s.list.id, { title: 'Новое' })],
    [
      'L-4 — событие',
      (s) => putList(s.as, s.list.id, { title: s.list.title, eventId: s.event.id }),
    ],
    [
      'L-4 — новое событие',
      (s) => putList(s.as, s.list.id, { title: s.list.title, newEvent: NEW_EVENT }),
    ],
    // Просроченная вкладка: сохранение без изменений тоже отклоняется.
    ['L-4 — прежние значения', (s) => putList(s.as, s.list.id, { title: s.list.title })],
    ['L-12', (s) => openTo(ctx, s.as.cookie, s.list.id, [s.member.profileId], options(s.as))],
    [
      'L-12 — уже открыт',
      (s) => openTo(ctx, s.as.cookie, s.list.id, [s.recipient.profileId], options(s.as)),
    ],
    ['L-14', (s) => issueLink(s.as, s.list.id)],
  ];

  for (const [subject, kind] of SUBJECTS) {
    it.each(REFUSED)(
      `F9 T021 US1.6, FR-028, AC-9, ✅ Q-112: ${subject}, %s → 409 WISHLIST_ARCHIVED, БД без изменений`,
      async (_route, run) => {
        const s = await setup(kind);
        const before = await dbSnapshot(ctx.db);

        expectArchived(await run(s));

        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it(`F9 T021 FR-024, FR-028, AC-7: ${subject}, L-7 — ответ одинаков для свободного, занятого, подаренного, чужого и неизвестного желания`, async () => {
      const s = await setup(kind);
      const before = await dbSnapshot(ctx.db);
      const targets = [
        ...Object.values(s.outside),
        ...Object.values(s.inside),
        s.foreignWish,
        { id: UNKNOWN_ID },
      ];

      for (const { id } of targets) {
        expectArchived(await addWishes(ctx, s.as.cookie, s.list.id, [id], options(s.as)));
      }

      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it(`F9 T021 FR-024, FR-028, AC-7: ${subject}, L-8 — ответ одинаков для свободного, занятого, подаренного, не входящего в вишлист, чужого и неизвестного желания`, async () => {
      const s = await setup(kind);
      const before = await dbSnapshot(ctx.db);
      const targets = [
        ...Object.values(s.inside),
        ...Object.values(s.outside),
        s.foreignWish,
        { id: UNKNOWN_ID },
      ];

      for (const { id } of targets) {
        expectArchived(await excludeWish(ctx, s.as.cookie, s.list.id, id, options(s.as)));
      }

      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it(`F9 T021 US1.7, FR-029, D-41, AC-9: ${subject} — L-15 → 204, L-13 → 204, L-5 → 204; брони, желания и отметки прежние`, async () => {
      const s = await setup(kind);
      const wishState = async () => {
        const { wish, reservation } = await dbSnapshot(ctx.db);
        expect(wish).toHaveLength(7);
        expect(reservation).toHaveLength(4);
        return { wish, reservation };
      };
      const before = await wishState();
      const url = `/api/wishlists/${s.list.id}`;

      const unlink = await send(ctx, 'DELETE', `${url}/link`, undefined, s.as);
      expect(unlink.statusCode, unlink.body).toBe(204);
      const closed = await closeTo(
        ctx,
        s.as.cookie,
        s.list.id,
        s.recipient.profileId,
        options(s.as),
      );
      expect(closed.statusCode, closed.body).toBe(204);
      expectNotFound(
        await get(ctx, `/api/shared-wishlists/${s.list.id}`, await sessionCookie(ctx, s.recipient)),
      );
      const deleted = await deleteWishlist(ctx, s.as.cookie, s.list.id, options(s.as));
      expect(deleted.statusCode, deleted.body).toBe(204);

      expect(await wishState()).toEqual(before);
      expect(await wishIdsOf(ctx, s.list.id)).toEqual([]);
      expect(await giftState(ctx, s.inside.gifted.id)).toBe('gifted');
      expect(await giftState(ctx, s.inside.taken.id)).toBe('active');
      // Отметка у владельца — по-прежнему в W-3.
      const wish = await send(ctx, 'GET', `/api/wishes/${s.inside.gifted.id}`, undefined, {
        ...s.as,
        origin: null,
      });
      expect(wish.json<unknown>()).toMatchObject({ gifted: true });
    });
  }

  it('F9 T021 FR-028: активный вишлист того же владельца теми же запросами меняется', async () => {
    const s = await setup('owner');
    const active = await createWishlist(ctx, s.by);

    expect((await putList(s.as, active.id, { title: 'Новое' })).statusCode).toBe(200);
    const { free } = s.outside;
    expect((await addWishes(ctx, s.as.cookie, active.id, [free.id])).statusCode).toBe(204);
    expect((await excludeWish(ctx, s.as.cookie, active.id, free.id)).statusCode).toBe(204);
    expect((await openTo(ctx, s.as.cookie, active.id, [s.member.profileId])).statusCode).toBe(204);
    expect((await issueLink(s.as, active.id)).statusCode).toBe(201);
  });

  // Все изменения архивного вишлиста: чужому — «не найдено», а не «в архиве».
  const CHANGES: readonly (readonly [string, (s: Setup, as: Sender) => Promise<TestResponse>])[] = [
    ['L-4', (s, as) => putList(as, s.list.id, { title: 'Чужое' })],
    ['L-5', (s, as) => deleteWishlist(ctx, as.cookie, s.list.id, options(as))],
    ['L-7', (s, as) => addWishes(ctx, as.cookie, s.list.id, [s.outside.free.id], options(as))],
    ['L-8', (s, as) => excludeWish(ctx, as.cookie, s.list.id, s.inside.free.id, options(as))],
    ['L-12', (s, as) => openTo(ctx, as.cookie, s.list.id, [s.member.profileId], options(as))],
    ['L-13', (s, as) => closeTo(ctx, as.cookie, s.list.id, s.recipient.profileId, options(as))],
    ['L-14', (s, as) => issueLink(as, s.list.id)],
    ['L-15', (s, as) => send(ctx, 'DELETE', `/api/wishlists/${s.list.id}/link`, undefined, as)],
  ];

  it.each(CHANGES)(
    'F9 T021 FR-044, AC-9, N-SEC-02: %s архивного вишлиста — получатель, член семьи, admin без управления (и с X-Profile-Id ребёнка) → 404, БД без изменений',
    async (_route, run) => {
      const s = await setup('manager');
      const actors: Sender[] = [
        { cookie: await sessionCookie(ctx, s.recipient) },
        { cookie: s.cookies.member },
        { cookie: s.cookies.admin },
        { cookie: s.cookies.admin, profileId: s.child.profileId },
        // Управляющий без выбранного профиля и с другим своим ребёнком.
        { cookie: s.cookies.manager },
        { cookie: s.cookies.manager, profileId: s.sibling.profileId },
      ];
      const before = await dbSnapshot(ctx.db);

      for (const as of actors) expectNotFound(await run(s, as));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );

  it('F9 T021 US3.6, AC-13, N-SEC-02: пользователь другой семьи читает, меняет и удаляет архивный вишлист → 404, БД без изменений', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const { list, inside, outside } = await archivedList(
      a.family,
      a.admin.profileId,
      a.member.profileId,
    );
    const cookie = await sessionCookie(ctx, b.admin);
    const url = `/api/wishlists/${list.id}`;
    const before = await dbSnapshot(ctx.db);

    for (const response of [
      await get(ctx, url, cookie),
      await get(ctx, `${url}/wishes`, cookie),
      await get(ctx, `${url}/pool`, cookie),
      await get(ctx, `${url}/access`, cookie),
      await putList({ cookie }, list.id, { title: 'Чужое' }),
      await addWishes(ctx, cookie, list.id, [outside.free.id]),
      await excludeWish(ctx, cookie, list.id, inside.free.id),
      await openTo(ctx, cookie, list.id, [b.member.profileId]),
      await issueLink({ cookie }, list.id),
      await closeTo(ctx, cookie, list.id, a.member.profileId),
      await deleteWishlist(ctx, cookie, list.id),
    ]) {
      expectNotFound(response);
    }

    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });
});
