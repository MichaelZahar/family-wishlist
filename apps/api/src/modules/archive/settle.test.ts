import type { Wishlist, WishlistsResponse } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { wishlistItem, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  DAY_BEFORE,
  dayEnd,
  dayStart,
  EVENT_DAY,
  giftState,
  linksOf,
  listRow,
  LONG_AGO,
  setDay,
  setTime,
  statusOf,
  visit,
  visitWith,
} from '../../test/archive.js';
import {
  addMember,
  createChildProfile,
  createEvent,
  createFamily,
  createReservation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { get } from '../../test/family-requests.js';
import { dbSnapshot } from '../../test/isolation.js';
import { withQueries } from '../../test/owner-privacy.js';

// F9 T017, переход вишлистов в архив. Источник: specs/011-gift-history/tasks.md T017; spec.md US1.1…
// US1.3, FR-001, FR-004, FR-005, FR-007, FR-009, FR-010, FR-013; AC-1, AC-2; SC-001; research.md
// R-1…R-4, S-1, S-6, S-8; data-model.md I-3, I-4; D-44, D-48. Условия «подарено» — gift.test.ts,
// гонки — race.test.ts. Переход запускает запрос участника семьи: EV-1 вишлистов не читает.

describe('F9 T017: переход вишлистов в архив (R-4)', () => {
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

  async function people() {
    setDay(LONG_AGO);
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });

    return { family, admin, owner, giver, by: { family, profileId: owner.profileId } };
  }

  async function read<T>(user: TestUser, url: string): Promise<T> {
    const response = await get(ctx, url, await sessionCookie(ctx, user));
    expect(response.statusCode, response.body).toBe(200);
    return response.json<T>();
  }

  describe('день архива (FR-001, FR-002, SC-001)', () => {
    // `archive_on` пуст: день считает сам переход.
    it.each([
      ['US1.1, AC-1: разовое 2027-03-15', EVENT_DAY, false, LONG_AGO, ARCHIVE_DAY, EVENT_DAY],
      [
        'US1.2, AC-2: ежегодное 15 марта, отсчёт с 2027-04-01',
        '1990-03-15',
        true,
        '2027-04-01',
        '2028-03-22',
        '2028-03-15',
      ],
      [
        'US1.3, ✅ Q-82: ежегодное 29 февраля, отсчёт с 2027-01-10',
        '2020-02-29',
        true,
        '2027-01-10',
        '2027-03-07',
        '2027-02-28',
      ],
      [
        'US1.9, D-48: разовое прошло год назад, отсчёт с 2027-03-01',
        '2026-03-01',
        false,
        '2027-03-01',
        '2027-03-08',
        '2026-03-01',
      ],
    ])(
      'F9 T017 %s — последняя миллисекунда дня до архива: активен; первая миллисекунда дня архива: в архиве со снимком события',
      async (_case, eventDate, yearly, countFrom, archiveOn, occurrence) => {
        const { by, admin } = await people();
        const { list, event } = await createDatedList(ctx, { ...by, eventDate, yearly, countFrom });

        setTime(new Date(dayStart(archiveOn).getTime() - 1));
        await visit(ctx, admin);
        expect(await listRow(ctx, list.id)).toEqual({ ...list, archiveOn });

        setTime(dayStart(archiveOn));
        await visit(ctx, admin);
        expect(await listRow(ctx, list.id)).toEqual({
          ...list,
          status: 'archived',
          archiveOn,
          eventId: null,
          archivedEventTitle: event!.title,
          archivedEventDate: occurrence,
        });
      },
    );

    it('F9 T017 US1.1, FR-006, FR-009, FR-026: владелец — накануне вишлист в L-1 с archivesOn, в день архива в L-1 его нет, L-3 отдаёт снимок события', async () => {
      const { by, owner } = await people();
      const { list, event } = await createDatedList(ctx, { ...by, title: 'Подарки' });

      setDay(DAY_BEFORE);
      const before = await read<WishlistsResponse>(owner, '/api/wishlists');
      expect(before.wishlists).toHaveLength(1);
      expect(before.wishlists[0]).toMatchObject({
        id: list.id,
        archivesOn: ARCHIVE_DAY,
        archive: null,
        event: { id: event!.id },
      });

      setDay(ARCHIVE_DAY);
      expect((await read<WishlistsResponse>(owner, '/api/wishlists')).wishlists).toEqual([]);
      expect(await read<Wishlist>(owner, `/api/wishlists/${list.id}`)).toEqual({
        id: list.id,
        title: 'Подарки',
        event: null,
        createdAt: list.createdAt.toISOString(),
        isOpen: false,
        archivesOn: null,
        archive: { eventTitle: 'День рождения', eventDate: EVENT_DAY },
      });
    });

    it('F9 T017 FR-007: вишлист без события через год активен и не изменён', async () => {
      const { by, admin } = await people();
      const { list } = await createDatedList(ctx, { ...by, eventDate: null });

      setDay('2028-01-02');
      await visit(ctx, admin);

      expect(await listRow(ctx, list.id)).toEqual(list);
    });

    it('F9 T017 FR-001: вишлист ребёнка уходит в архив по запросу другого участника; вишлист другой семьи — только по запросу своей', async () => {
      const { family, owner, admin } = await people();
      const child = await createChildProfile(ctx, family, owner);
      const { list } = await createDatedList(ctx, { family, profileId: child.profileId });
      const other = await createFamily(ctx);
      const foreign = await createDatedList(ctx, {
        family: other.family,
        profileId: other.admin.profileId,
      });

      setDay(ARCHIVE_DAY);
      await visit(ctx, admin);
      expect(await statusOf(ctx, list.id)).toBe('archived');
      expect(await listRow(ctx, foreign.list.id)).toEqual(foreign.list);

      await visit(ctx, other.admin);
      expect(await statusOf(ctx, foreign.list.id)).toBe('archived');
    });
  });

  describe('что меняет переход (FR-009, FR-010, I-3, I-4)', () => {
    it('F9 T017 FR-010, FR-029, I-3, I-4: активная ссылка отозвана, прежде отозванная не изменена; доступы и состав остались', async () => {
      const { family, by, admin, giver } = await people();
      const wishes = [await createWish(ctx, by), await createWish(ctx, by)];
      const { list } = await createDatedList(ctx, { ...by, wishes, recipients: [giver, admin] });
      const old = await createShareLink(ctx, {
        family,
        wishlistId: list.id,
        createdAt: dayStart('2026-01-01'),
        revokedAt: dayStart('2026-01-02'),
      });
      const active = await createShareLink(ctx, {
        family,
        wishlistId: list.id,
        createdAt: dayStart('2026-01-03'),
      });
      const items = () =>
        ctx.db.select().from(wishlistItem).orderBy(wishlistItem.position, wishlistItem.wishId);
      const shares = () =>
        ctx.db.select().from(wishlistShare).orderBy(wishlistShare.recipientProfileId);
      const before = { items: await items(), shares: await shares() };
      expect(before.items).toHaveLength(2);
      expect(before.shares).toHaveLength(2);

      setDay(ARCHIVE_DAY);
      await visit(ctx, admin);

      expect(await statusOf(ctx, list.id)).toBe('archived');
      const links = await linksOf(ctx, list.id);
      expect(links).toHaveLength(2);
      expect(links.find(({ id }) => id === old.id)?.revokedAt).toEqual(dayStart('2026-01-02'));
      expect(links.find(({ id }) => id === active.id)?.revokedAt).toBeInstanceOf(Date);
      expect({ items: await items(), shares: await shares() }).toEqual(before);
    });

    it('F9 T017 S-8: created_at ссылки позже часов БД — переход успешен, revoked_at не раньше created_at', async () => {
      const createdAt = new Date(Date.now() + 86_400_000);
      const { family, by, admin } = await people();
      const { list } = await createDatedList(ctx, by);
      const link = await createShareLink(ctx, { family, wishlistId: list.id, createdAt });

      setDay(ARCHIVE_DAY);
      await visit(ctx, admin);

      expect(await statusOf(ctx, list.id)).toBe('archived');
      const [row] = await linksOf(ctx, list.id);
      expect(row?.id).toBe(link.id);
      expect(row?.revokedAt?.getTime()).toBeGreaterThanOrEqual(createdAt.getTime());
    });

    it('F9 T017 FR-004: повторные запросы в тот же день и через год ничего не меняют', async () => {
      const { by, admin, giver } = await people();
      const wish = await createWish(ctx, by);
      const { list } = await createDatedList(ctx, {
        ...by,
        wishes: [wish],
        recipients: [giver],
        link: true,
      });
      await createReservation(ctx, { wish, reserver: giver });
      const state = async () => {
        const tables = await dbSnapshot(ctx.db);
        return { ...tables, session: null };
      };

      setDay(ARCHIVE_DAY);
      await visit(ctx, admin);
      const settled = await state();
      expect(await statusOf(ctx, list.id)).toBe('archived');

      await visit(ctx, admin);
      expect(await state()).toEqual(settled);
      setDay('2028-03-30');
      await visit(ctx, admin);
      expect(await state()).toEqual(settled);
    });
  });

  describe('несколько дней архива (FR-004, FR-013, R-4)', () => {
    // Дни архива — 22, 25 и 30 марта. Желания:
    //   early — только 22-го; held — 22-го и 25-го: переводит второй; late — 22-го и 25-го, во второй
    //   добавлено за 5 дней: первый удерживает второй, второй не переводит; last — только 30-го.
    async function severalDays() {
      await resetDb(ctx.db);
      const { by, admin, giver } = await people();
      const wish = (title: string) => createWish(ctx, { ...by, title });
      const wishes = {
        early: await wish('early'),
        held: await wish('held'),
        late: await wish('late'),
        last: await wish('last'),
      };
      const dated = (eventDate: string, title: string, included: (typeof wishes.early)[]) =>
        createDatedList(ctx, {
          ...by,
          title,
          eventDate,
          wishes: included,
          recipients: [giver],
          link: true,
        });
      const first = await dated(EVENT_DAY, 'Первый', [wishes.early, wishes.held, wishes.late]);
      const second = await dated('2027-03-18', 'Второй', [wishes.held, wishes.late]);
      const third = await dated('2027-03-23', 'Третий', [wishes.last]);
      await ctx.db
        .update(wishlistItem)
        .set({ addedOn: '2027-03-20' })
        .where(eq(wishlistItem.wishId, wishes.late.id));
      for (const reserved of Object.values(wishes)) {
        await createReservation(ctx, { wish: reserved, reserver: giver });
      }

      return { admin, wishes, lists: [first.list, second.list, third.list] };
    }

    async function outcome({ wishes, lists }: Awaited<ReturnType<typeof severalDays>>) {
      const gifts = Object.entries(wishes).map(
        async ([name, { id }]) => [name, await giftState(ctx, id)] as const,
      );
      const rows = lists.map(async ({ id }) => {
        const row = await listRow(ctx, id);
        const [link] = await linksOf(ctx, id);
        return {
          status: row?.status,
          archiveOn: row?.archiveOn,
          date: row?.archivedEventDate,
          revoked: link?.revokedAt !== null,
        };
      });

      return {
        gifts: Object.fromEntries(await Promise.all(gifts)),
        lists: await Promise.all(rows),
      };
    }

    const EXPECTED = {
      gifts: { early: 'gifted', held: 'gifted', late: 'active', last: 'gifted' },
      lists: [
        ['2027-03-22', EVENT_DAY],
        ['2027-03-25', '2027-03-18'],
        ['2027-03-30', '2027-03-23'],
      ].map(([archiveOn, date]) => ({ status: 'archived', archiveOn, date, revoked: true })),
    };

    it('F9 T017 FR-004, R-4: семья не заходила месяц — один переход переводит по состоянию на каждый день архива', async () => {
      const world = await severalDays();

      setDay('2027-04-20');
      await visit(ctx, world.admin);

      expect(await outcome(world)).toEqual(EXPECTED);
    });

    it('F9 T017 FR-004, R-4: запрос в каждый день архива — итог тот же; 22-го held ещё активна, второй и третий вишлисты активны', async () => {
      const world = await severalDays();

      setDay(ARCHIVE_DAY);
      await visit(ctx, world.admin);
      const first = await outcome(world);
      expect(first.gifts).toEqual({
        early: 'gifted',
        held: 'active',
        late: 'active',
        last: 'active',
      });
      expect(first.lists.map(({ status }) => status)).toEqual(['archived', 'active', 'active']);

      for (const day of ['2027-03-25', '2027-03-30']) {
        setDay(day);
        await visit(ctx, world.admin);
      }

      expect(await outcome(world)).toEqual(EXPECTED);
    });
  });

  describe('пересчёт дня архива (S-6, R-2, R-4 шаг 4)', () => {
    it('F9 T017 S-6, R-2: пустой archive_on рассчитан первым запросом от count_from, а не от дня запроса', async () => {
      const { by, admin } = await people();
      const { list } = await createDatedList(ctx, {
        ...by,
        eventDate: '1990-03-15',
        yearly: true,
        countFrom: LONG_AGO,
      });

      // Наступление 2027 года прошло два дня назад: отсчёт от дня запроса дал бы 2028 год.
      setDay('2027-03-17');
      await visit(ctx, admin);

      expect(await listRow(ctx, list.id)).toEqual({ ...list, archiveOn: ARCHIVE_DAY });
    });

    it('F9 T017 S-6: archive_on раньше расчёта — исправлен, архива нет, count_from и событие прежние', async () => {
      const { by, admin } = await people();
      const { list } = await createDatedList(ctx, {
        ...by,
        eventDate: '2027-06-01',
        archiveOn: '2027-01-08',
        link: true,
      });

      setDay(ARCHIVE_DAY);
      await visit(ctx, admin);

      expect(await listRow(ctx, list.id)).toEqual({ ...list, archiveOn: '2027-06-08' });
      expect((await linksOf(ctx, list.id))[0]?.revokedAt).toBeNull();
    });

    it('F9 T017 S-6: archive_on позже расчёта у второго вишлиста того же владельца — исправлен и вступил в силу в той же транзакции', async () => {
      const { by, admin } = await people();
      const due = await createDatedList(ctx, by);
      const wrong = await createDatedList(ctx, {
        ...by,
        eventDate: '2027-03-10',
        archiveOn: '2027-12-31',
      });

      setDay(ARCHIVE_DAY);
      await visit(ctx, admin);

      expect(await statusOf(ctx, due.list.id)).toBe('archived');
      expect(await listRow(ctx, wrong.list.id)).toMatchObject({
        status: 'archived',
        archiveOn: '2027-03-17',
        archivedEventDate: '2027-03-10',
      });
    });

    it('F9 T017 S-1: событие вне области владельца — вишлист без события, активен; остальные вишлисты семьи ушли в архив', async () => {
      const { family, by, admin } = await people();
      const foreign = await createEvent(ctx, {
        family,
        profileId: admin.profileId,
        date: EVENT_DAY,
        yearly: false,
      });
      const broken = await createWishlist(ctx, {
        ...by,
        eventId: foreign.id,
        countFrom: LONG_AGO,
        archiveOn: ARCHIVE_DAY,
      });
      const due = await createDatedList(ctx, by);

      setDay(ARCHIVE_DAY);
      await visit(ctx, admin);

      expect(await listRow(ctx, broken.id)).toMatchObject({
        status: 'active',
        eventId: null,
        archivedEventTitle: null,
        archivedEventDate: null,
      });
      expect(await statusOf(ctx, due.list.id)).toBe('archived');
    });
  });

  it('F9 T017 FR-005, N-PRV-02, AC-7: вишлист с бронью, доступами и ссылкой и такой же без них — тот же день и тот же результат', async () => {
    const { by, admin, giver } = await people();
    const twin = async (reserved: boolean) => {
      const wish = await createWish(ctx, { ...by, title: 'Наушники' });
      if (reserved) await createReservation(ctx, { wish, reserver: giver });
      const { list } = await createDatedList(ctx, {
        ...by,
        title: 'Подарки',
        wishes: [wish],
        recipients: reserved ? [giver, admin] : [],
        link: reserved,
      });
      return { list, wish };
    };
    const busy = await twin(true);
    const plain = await twin(false);
    const rows = async () => {
      const seen = [await listRow(ctx, busy.list.id), await listRow(ctx, plain.list.id)];
      return seen.map((row) => ({ ...row, id: null, eventId: null, createdAt: null }));
    };

    setTime(dayEnd(DAY_BEFORE));
    await visit(ctx, admin);
    const [busyBefore, plainBefore] = await rows();
    expect(busyBefore).toMatchObject({ status: 'active', archiveOn: ARCHIVE_DAY });
    expect(busyBefore).toEqual(plainBefore);

    setTime(dayStart(ARCHIVE_DAY));
    await visit(ctx, admin);
    const [busyAfter, plainAfter] = await rows();
    expect(busyAfter).toMatchObject({ status: 'archived', archiveOn: ARCHIVE_DAY });
    expect(busyAfter).toEqual(plainAfter);
    // Контроль: бронь была и переведена.
    expect(await giftState(ctx, busy.wish.id)).toBe('gifted');
    expect(await giftState(ctx, plain.wish.id)).toBe('none');
  });

  it('F9 T017 R-3: просроченных и нерассчитанных нет — запрос БД не меняет', async () => {
    const { by, admin }: { by: { family: TestFamily; profileId: string }; admin: TestUser } =
      await people();
    await createDatedList(ctx, { ...by, archiveOn: ARCHIVE_DAY });
    setDay(DAY_BEFORE);
    const cookie = await sessionCookie(ctx, admin);
    const before = await dbSnapshot(ctx.db);

    expect((await get(ctx, '/api/events', cookie)).statusCode).toBe(200);

    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });

  it('F9 T017 FR-005, N-PRV-01, AC-7: две семьи — с бронью, доступами и ссылкой и без них: день архива, строка вишлиста и тексты запросов накануне и в день архива одинаковы', async () => {
    const play = async (busy: boolean) => {
      const { by, admin, giver } = await people();
      const wish = await createWish(ctx, { ...by, title: 'Наушники' });
      if (busy) await createReservation(ctx, { wish, reserver: giver });
      const { list } = await createDatedList(ctx, {
        ...by,
        title: 'Подарки',
        wishes: [wish],
        recipients: busy ? [giver, admin] : [],
        link: busy,
      });
      const seen = [];
      for (const time of [dayEnd(DAY_BEFORE), dayStart(ARCHIVE_DAY)]) {
        setTime(time);
        const cookie = await sessionCookie(ctx, admin);
        const { result, queries } = await withQueries(() => visitWith(ctx, cookie));
        expect(result.statusCode, result.body).toBe(200);
        const row = await listRow(ctx, list.id);
        seen.push({
          queries,
          row: {
            ...row,
            id: null,
            familyId: null,
            ownerProfileId: null,
            eventId: row?.eventId === null ? null : 'событие',
            createdAt: null,
          },
        });
      }

      return { seen, gift: await giftState(ctx, wish.id) };
    };

    const busy = await play(true);
    const plain = await play(false);

    expect(busy.seen).toEqual(plain.seen);
    // Контроль: переход был только в день архива; бронь переведена.
    expect(busy.seen.map(({ row }) => row.status)).toEqual(['active', 'archived']);
    expect(busy.seen[1]!.queries.some((text) => /^update "reservation"/i.test(text))).toBe(true);
    expect([busy.gift, plain.gift]).toEqual(['gifted', 'none']);
  });
});
