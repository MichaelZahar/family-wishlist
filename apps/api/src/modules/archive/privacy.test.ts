import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  DAY_BEFORE,
  dayStart,
  giftState,
  LONG_AGO,
  setDay,
  statusOf,
  visitWith,
} from '../../test/archive.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createReservation,
  createWish,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import type { TestResponse } from '../../test/http.js';
import {
  comparable,
  type OwnerRequest,
  ownerSend,
  reservationKeys,
  type Reserver,
  RESERVERS,
  withQueries,
} from '../../test/owner-privacy.js';

// F9 T024, тайна брони после архива. Источник: specs/011-gift-history/tasks.md T024; spec.md FR-005,
// FR-016, FR-022…FR-024, US3.1, US3.2, US3.4; research.md R-8, «Побочные каналы»; AC-7, AC-8; C13,
// N-PRV-01, N-PRV-02; SC-002, SC-003. Одинаковые семьи, один сценарий: желание свободно; бронь есть, но
// не переведена; бронь подарена. Запросы к БД сравниваются после перехода: сам переход `reservation`
// читает (FR-005 — `settle.test.ts`). Время до архива — `reservations/owner-privacy.test.ts`.

const GIVER_NAME = 'Борис';
const GUEST_NAME = 'Тётя Зоя';
const TWIN = {
  title: 'Наушники',
  description: 'Чёрные',
  price: '1990.00',
  currency: 'RUB',
  url: 'https://shop.example.test/item',
  store: 'Магазин',
  parseStatus: 'success',
} as const;

// `kept` — бронь видна дарящему только через вишлист без события: остаётся активной (R-HIS-03).
// `gifted` — и через вишлист архива: переведена.
type Fate = 'none' | 'kept' | 'gifted';
type Viewpoint = { role: 'member' | 'admin'; child: boolean };

const VIEWPOINTS = [
  ['владелец-member', { role: 'member', child: false }],
  ['владелец-admin', { role: 'admin', child: false }],
  ['управляющий, вишлист ребёнка', { role: 'member', child: true }],
] as const satisfies readonly (readonly [string, Viewpoint])[];

const CASES = VIEWPOINTS.flatMap(([who, viewpoint]) =>
  RESERVERS.map(([by, reserver]) => [who, by, viewpoint, reserver] as const),
);

type Step = {
  title: string;
  method: OwnerRequest['method'];
  url: string;
  status: number;
  payload?: object;
  // Шаг повторён для первого и второго желания: ответы сравниваются между собой.
  twin?: 'first' | 'second';
  guestToken?: string;
};

describe('F9 T024: что видит владелец после архива (FR-022, AC-7)', () => {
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

  // Семья с одинаковыми данными при каждом вызове; переход в день архива уже выполнен.
  async function createWorld({ role, child }: Viewpoint, fate: Fate, reserver: Reserver) {
    await resetDb(ctx.db);
    setDay(LONG_AGO);
    const start = dayStart(LONG_AGO).getTime();
    const at = (second: number) => new Date(start + second * 1000);
    const { family, admin } = await createFamily(ctx, {
      familyName: 'Семья',
      admin: { displayName: 'Галина' },
    });
    const actor = await addMember(ctx, family, { displayName: 'Анна', role });
    const giver = await addMember(ctx, family, { displayName: GIVER_NAME });
    const spare = await addMember(ctx, family, { displayName: 'Вера' });
    const kid = await createChildProfile(ctx, family, actor, 'Ребёнок');
    const by = { family, profileId: child ? kid.profileId : actor.profileId };

    // Желание с бронью (`first`) — в середине списков: порядок по брони был бы виден.
    const last = await createWish(ctx, { ...by, title: 'Книга', createdAt: at(1) });
    const first = await createWish(ctx, { ...by, ...TWIN, createdAt: at(2) });
    const second = await createWish(ctx, { ...by, ...TWIN, createdAt: at(3) });
    const wishes = [last, first, second];
    // Вишлисты всех трёх семей одинаковы: доступы не зависят от брони. Дарящий-участник `kept` —
    // `spare`, ему открыт только «Просто»; гость `kept` бронирует по ссылке «Просто».
    const dated = await createDatedList(ctx, {
      ...by,
      title: 'День рождения',
      wishes,
      recipients: [admin],
      link: true,
      createdAt: at(1),
    });
    // Время доступов разное: при равном порядок получателей L-11 решает случайный id (P-49).
    await shareWishlist(ctx, {
      family,
      wishlistId: dated.list.id,
      profileId: giver.profileId,
      createdAt: at(6),
    });
    const earlier = await createDatedList(ctx, {
      ...by,
      title: 'Именины',
      eventDate: '2027-03-01',
      wishes: [second],
      createdAt: at(2),
    });
    const plain = await createDatedList(ctx, {
      ...by,
      title: 'Просто',
      eventDate: null,
      wishes,
      recipients: [spare],
      link: true,
      createdAt: at(3),
    });
    const empty = await createDatedList(ctx, {
      ...by,
      title: 'Пустой',
      eventDate: null,
      createdAt: at(4),
    });

    if (fate !== 'none' && reserver === 'member') {
      await createReservation(ctx, {
        wish: first,
        reserver: fate === 'gifted' ? giver : spare,
        createdAt: at(5),
      });
    }
    if (fate !== 'none' && reserver === 'guest') {
      await createGuestReservation(ctx, {
        wish: first,
        link: (fate === 'gifted' ? dated : plain).link!,
        guestName: GUEST_NAME,
      });
    }

    setDay(ARCHIVE_DAY);
    const cookie = await sessionCookie(ctx, actor);
    // Переход — отдельным запросом: ниже сравниваются и запросы к БД.
    const settled = await withQueries(() => visitWith(ctx, cookie));
    expect(settled.result.statusCode, settled.result.body).toBe(200);
    expect(await statusOf(ctx, dated.list.id)).toBe('archived');
    expect(await statusOf(ctx, earlier.list.id)).toBe('archived');
    expect(await giftState(ctx, first.id)).toBe(
      { none: 'none', kept: 'active', gifted: 'gifted' }[fate],
    );

    return {
      first,
      second,
      archived: dated.list.id,
      plain: plain.list.id,
      empty: empty.list.id,
      link: plain.link!,
      oldLink: dated.link!,
      admin,
      cookie,
      selected: child ? kid.profileId : undefined,
      settled: settled.result,
      names: {
        [actor.profileId]: 'актор',
        [admin.profileId]: 'admin',
        [giver.profileId]: 'дарящий',
        [spare.profileId]: 'третий',
        [kid.profileId]: 'ребёнок',
        [first.id]: 'желание 1',
        [second.id]: 'желание 2',
        [last.id]: 'желание 3',
        [dated.list.id]: 'архивный вишлист',
        [earlier.list.id]: 'архивный вишлист 2',
        [plain.list.id]: 'активный вишлист',
        [empty.list.id]: 'пустой вишлист',
        [dated.event!.id]: 'событие',
        [earlier.event!.id]: 'событие 2',
      } as Record<string, string>,
    };
  }

  type World = Awaited<ReturnType<typeof createWorld>>;

  const twins = (w: World, make: (wishId: string) => Step): Step[] =>
    (['first', 'second'] as const).map((twin) => ({ ...make(w[twin].id), twin }));

  // Чтения владельца: пул, желания, вишлисты, архив, события.
  function reads(w: World): Step[] {
    const get = (title: string, url: string): Step => ({ title, method: 'GET', url, status: 200 });

    return [
      get('W-1', '/api/wishes'),
      ...twins(w, (wishId) => get('W-3', `/api/wishes/${wishId}`)),
      ...twins(w, (wishId) => get('L-10', `/api/wishes/${wishId}/wishlists`)),
      get('L-1', '/api/wishlists'),
      get('L-17', '/api/wishlists/archive'),
      ...[w.archived, w.plain, w.empty].flatMap((id) => [
        get('L-3', `/api/wishlists/${id}`),
        get('L-6', `/api/wishlists/${id}/wishes`),
        get('L-9', `/api/wishlists/${id}/pool`),
        get('L-11', `/api/wishlists/${id}/access`),
      ]),
      get('EV-1', '/api/events'),
      { ...get('G-1', '/api/public/wishlist'), guestToken: w.link.token },
      {
        ...get('G-1 архива', '/api/public/wishlist'),
        status: 404,
        guestToken: w.oldLink.token,
      },
    ];
  }

  // Изменения владельца: в архиве — отказы, вне архива — успехи.
  function changes(w: World): Step[] {
    const archived = `/api/wishlists/${w.archived}`;
    const refused = (
      title: string,
      method: Step['method'],
      url: string,
      payload?: object,
    ): Step => ({ title, method, url, status: 409, ...(payload ? { payload } : {}) });

    return [
      refused('L-4', 'PUT', archived, { title: 'Новое' }),
      ...twins(w, (id) => refused('L-7', 'POST', `${archived}/wishes`, { wishIds: [id] })),
      ...twins(w, (id) => refused('L-8', 'DELETE', `${archived}/wishes/${id}`)),
      refused('L-14', 'POST', `${archived}/link`),
      ...twins(w, (wishId) => ({
        title: 'L-7 нового',
        method: 'POST',
        url: `/api/wishlists/${w.empty}/wishes`,
        payload: { wishIds: [wishId] },
        status: 204,
      })),
      ...twins(w, (wishId) => ({
        title: 'W-4',
        method: 'PUT',
        url: `/api/wishes/${wishId}`,
        payload: { ...TWIN, price: '2490.00' },
        status: 200,
      })),
      ...reads(w),
      ...twins(w, (wishId) => ({
        title: 'L-8 активного',
        method: 'DELETE',
        url: `/api/wishlists/${w.plain}/wishes/${wishId}`,
        status: 204,
      })),
      { title: 'L-5 архива', method: 'DELETE', url: archived, status: 204 },
      ...twins(w, (wishId) => ({
        title: 'W-5',
        method: 'DELETE',
        url: `/api/wishes/${wishId}`,
        status: 204,
      })),
    ];
  }

  type Played = { step: Step; response: TestResponse; queries: string[] };

  async function play(w: World, steps: Step[]): Promise<Played[]> {
    const played: Played[] = [];
    for (const step of steps) {
      const { result: response, queries } = await withQueries(() =>
        ownerSend(ctx, {
          method: step.method,
          url: step.url,
          cookie: w.cookie,
          profileId: w.selected,
          ...(step.payload === undefined ? {} : { payload: step.payload }),
          ...(step.guestToken === undefined ? {} : { authorization: `Bearer ${step.guestToken}` }),
        }),
      );
      expect(response.statusCode, `${step.title}: ${response.body}`).toBe(step.status);
      // Порядок одновременных запросов не задан.
      played.push({ step, response, queries: queries.sort() });
    }
    return played;
  }

  // L-10: порядок `wishlistIds` контракт не задаёт.
  function seenOf({ step, response }: Played, names: Record<string, string>) {
    const seen = comparable(response, names);
    if (step.title !== 'L-10') return seen;
    return { ...seen, body: seen.body.match(/<[^>]+>/g)?.sort() };
  }

  it.each(CASES)(
    'F9 T024 US3.1, US3.2, FR-005, FR-022, FR-023, FR-024, AC-7, SC-002, SC-003: %s, бронировал %s — вишлист в архиве, бронь не переведена: ответы, коды, порядок и запросы к БД те же, что без брони; reservation не читается',
    async (_who, _by, viewpoint, reserver) => {
      const run = async (fate: Fate) => {
        const world = await createWorld(viewpoint, fate, reserver);
        return { world, played: await play(world, [...reads(world), ...changes(world)]) };
      };
      const free = await run('none');
      const kept = await run('kept');

      // Ответ запроса, который выполнил переход.
      expect(comparable(kept.world.settled, kept.world.names)).toEqual(
        comparable(free.world.settled, free.world.names),
      );
      expect(kept.played).toHaveLength(free.played.length);
      for (const [index, step] of kept.played.entries()) {
        const { title } = step.step;
        expect(seenOf(step, kept.world.names), title).toEqual(
          seenOf(free.played[index]!, free.world.names),
        );
        expect(step.queries.length, title).toBeGreaterThan(0);
        expect(step.queries, title).toEqual(free.played[index]!.queries);
        expect(
          step.queries.filter((text) => text.includes('"reservation"')),
          title,
        ).toEqual([]);
        expect(reservationKeys(step.response), title).toEqual([]);
        expect(step.response.body, title).not.toContain('"gifted":true');
        expect(step.response.body, title).not.toContain(GUEST_NAME);
      }

      // Занятое и свободное желание одной семьи.
      const twinNames = {
        ...kept.world.names,
        [kept.world.first.id]: 'желание',
        [kept.world.second.id]: 'желание',
      };
      const pairs = kept.played.flatMap((taken, index) =>
        taken.step.twin === 'first' ? [[taken, kept.played[index + 1]!] as const] : [],
      );
      expect(pairs.length).toBeGreaterThan(8);
      for (const [taken, vacant] of pairs) {
        expect(vacant.step.twin).toBe('second');
        expect(seenOf(taken, twinNames), taken.step.title).toEqual(seenOf(vacant, twinNames));
      }
    },
  );

  it.each(CASES)(
    'F9 T024 US3.4, FR-016, FR-023, FR-024, AC-8, N-PRV-01: %s, подарил %s — после перевода чтения отличаются от свободного желания ровно полем gifted; место в списках прежнее; имени и времени нет',
    async (_who, _by, viewpoint, reserver) => {
      const run = async (fate: Fate) => {
        const world = await createWorld(viewpoint, fate, reserver);
        return { world, played: await play(world, reads(world)) };
      };
      const free = await run('none');
      const gifted = await run('gifted');
      const marked: string[] = [];

      expect(gifted.played).toHaveLength(free.played.length);
      for (const [index, item] of gifted.played.entries()) {
        const { step, response, queries } = item;
        const before = free.played[index]!;
        const seen = (played: Played, names: Record<string, string>) => {
          const { headers, ...rest } = seenOf(played, names);
          // Длина тела отличается на букву: `true` и `false`.
          return { ...rest, headers: { ...headers, 'content-length': null } };
        };
        const marks = [...response.body.matchAll(/"gifted":true/g)].length;
        const unmarked = {
          ...response,
          body: response.body.replaceAll('"gifted":true', '"gifted":false'),
        } as TestResponse;

        expect(seen({ ...item, response: unmarked }, gifted.world.names), step.title).toEqual(
          seen(before, free.world.names),
        );
        expect(before.response.body, step.title).not.toContain('"gifted":true');
        expect(queries, step.title).toEqual(before.queries);
        expect(
          queries.filter((text) => text.includes('"reservation"')),
          step.title,
        ).toEqual([]);
        expect(reservationKeys(response), step.title).toEqual([]);
        expect(response.body, step.title).not.toContain(GUEST_NAME);
        if (step.title !== 'L-11') expect(response.body, step.title).not.toContain(GIVER_NAME);

        if (marks > 0) {
          expect(marks, step.title).toBe(1);
          const body = response.json<{ id?: string; gifted?: boolean; wishes?: object[] }>();
          const rows = (body.wishes ?? [body]) as { id: string; gifted: boolean }[];
          expect(rows.filter((row) => row.gifted).map(({ id }) => id)).toEqual([
            gifted.world.first.id,
          ]);
          marked.push(step.url);
        }
      }

      // «Подарено» — в пуле, на странице желания, во всех вишлистах с ним и в пуле добавления.
      const { world } = gifted;
      expect(marked).toEqual([
        '/api/wishes',
        `/api/wishes/${world.first.id}`,
        ...[world.archived, world.plain].flatMap((id) => [
          `/api/wishlists/${id}/wishes`,
          `/api/wishlists/${id}/pool`,
        ]),
        `/api/wishlists/${world.empty}/pool`,
      ]);
    },
  );

  it.each(CASES)(
    'F9 T024 US3.5, FR-024, FR-029: %s, подарил %s — отказы архивного вишлиста и ответы L-5, W-5 те же, что у свободного желания; отличается только L-7 в активный вишлист',
    async (_who, _by, viewpoint, reserver) => {
      const run = async (fate: Fate) => {
        const world = await createWorld(viewpoint, fate, reserver);
        const steps = changes(world)
          .filter(({ method }) => method !== 'GET')
          .map((step) =>
            fate === 'gifted' && step.title === 'L-7 нового' && step.twin === 'first'
              ? { ...step, status: 409 }
              : step,
          );
        return { world, played: await play(world, steps) };
      };
      const free = await run('none');
      const gifted = await run('gifted');

      const different = gifted.played.flatMap((item, index) => {
        const same =
          JSON.stringify(seenOf(item, gifted.world.names)) ===
          JSON.stringify(seenOf(free.played[index]!, free.world.names));
        return same ? [] : [`${item.step.title} ${item.step.twin ?? ''}`];
      });
      // W-4 отвечает желанием: в нём отметка.
      expect(different).toEqual(['L-7 нового first', 'W-4 first']);
    },
  );

  it('F9 T024 US3.4, FR-016, AC-8: admin-владелец своего имени дарящего не узнаёт — L-16 и SH-3 своего архивного вишлиста → 404', async () => {
    const world = await createWorld({ role: 'admin', child: false }, 'gifted', 'member');

    for (const url of [
      `/api/wishlists/${world.archived}/reservations`,
      `/api/shared-wishlists/${world.archived}/reservations`,
    ]) {
      const response = await ownerSend(ctx, { method: 'GET', url, cookie: world.cookie });
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain(GIVER_NAME);
    }
    // Контроль: второму admin, которому вишлист открыт, имя видно.
    const shown = await ownerSend(ctx, {
      method: 'GET',
      url: `/api/shared-wishlists/${world.archived}/reservations`,
      cookie: await sessionCookie(ctx, world.admin),
    });
    expect(shown.statusCode).toBe(200);
    expect(shown.body).toContain(GIVER_NAME);
  });

  it('F9 T024 FR-005, FR-022: накануне архива у забронированного желания отметки ещё нет', async () => {
    setDay(LONG_AGO);
    const { family, admin } = await createFamily(ctx);
    const giver = await addMember(ctx, family);
    const by = { family, profileId: admin.profileId };
    const wish = await createWish(ctx, by);
    await createDatedList(ctx, { ...by, wishes: [wish], recipients: [giver] });
    await createReservation(ctx, { wish, reserver: giver });
    const gifted = async (day: string) => {
      setDay(day);
      const response = await ownerSend(ctx, {
        method: 'GET',
        url: `/api/wishes/${wish.id}`,
        cookie: await sessionCookie(ctx, admin),
      });
      return response.json<{ gifted: boolean }>().gifted;
    };

    expect(await gifted(DAY_BEFORE)).toBe(false);
    expect(await gifted(ARCHIVE_DAY)).toBe(true);
  });
});
