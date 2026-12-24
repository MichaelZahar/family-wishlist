import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlistItem, wishlistShare } from '../../db/schema/index.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createFeedEntry,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { removeMember } from '../../test/family-requests.js';
import {
  addWishes,
  closeTo,
  deleteWish,
  deleteWishlist,
  excludeWish,
  feedRows,
  HOUR_MS,
  longAgo,
  openTo,
  updateWish,
} from '../../test/feed-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';

// F14 T024 · гонки записи ленты. Источник: specs/009-updates-feed/tasks.md T024; research.md R-3
// (таблицы «Гонки», «Где ждёт», «Порядок блокировок»; S-5…S-8, N-7, ✅ Q-101); data-model.md I-1, I-4.
//
// Первая операция останавливается перед COMMIT (`pauseTransaction`) или посреди каскада: отдельное
// соединение держит строку `share_link`, которую каскад удаляет после строк ленты и до доступов.
// Вторая запускается, пока первая стоит. Проверяются ответы, строки `feed_entry` и коды ошибок БД в
// журнале: `40P01` — взаимная блокировка, `23503` — нарушение FK. Данные вымышленные (C14).

const TIMEOUT_MS = 20_000;
const WAIT_LIMIT_MS = 3_000;

const UPDATE_WISH = /^update "wish"/i;
const DELETE_ITEM = /^delete from "wishlist_item"/i;
const INSERT_ITEM = /^insert into "wishlist_item"/i;
const INSERT_SHARE = /^insert into "wishlist_share"/i;
const DELETE_SHARE = /^delete from "wishlist_share"/i;

type Setup = {
  family: TestFamily;
  owner: TestUser;
  // Б1 и Б2 — получатели; удаления касаются Б1.
  r1: TestUser;
  r2: TestUser;
  adminCookie: string;
  ownerCookie: string;
  // Вишлист 1 открыт Б1 и Б2 давно, у него есть ссылка; вишлист 2 — без желаний и доступов.
  list: TestWishlist;
  list2: TestWishlist;
  // Давно в вишлисте 1.
  wish: TestWish;
};

describe('F14 T024: гонки записи ленты (R-3)', () => {
  let ctx: TestApp;
  let gate: TxGate | undefined;
  let holder: pg.Client | undefined;
  let started: Promise<TestResponse>[] = [];
  const chunks: string[] = [];

  beforeAll(async () => {
    ctx = await createTestApp({
      logger: {
        ...buildLoggerOptions(),
        stream: {
          write(chunk: string) {
            chunks.push(chunk);
          },
        },
      },
    });
  });

  beforeEach(async () => {
    chunks.length = 0;
    await resetDb(ctx.db);
  });

  // Держатель отпускает строки и запросы завершаются и после упавшего теста: иначе TRUNCATE ждал бы их.
  afterEach(async () => {
    gate?.restore();
    gate = undefined;
    await releaseHolder();
    await Promise.allSettled(started);
    started = [];
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const r1 = await addMember(ctx, family);
    const r2 = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    const list2 = await createWishlist(ctx, { family, profileId: owner.profileId });
    const wish = await createWish(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Атлас мира',
      price: '10.00',
      currency: 'RUB',
    });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    for (const { profileId } of [r1, r2]) {
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId, createdAt: longAgo() });
    }
    await createShareLink(ctx, { family, wishlistId: list.id });

    return {
      family,
      owner,
      r1,
      r2,
      adminCookie: await sessionCookie(ctx, admin),
      ownerCookie: await sessionCookie(ctx, owner),
      list,
      list2,
      wish,
    };
  }

  // Запись «изменена цена» двухчасовой давности у каждого получателя: правка её дополняет, каскад
  // удаляет.
  async function priorEntries(s: Setup): Promise<void> {
    for (const { profileId } of [s.r1, s.r2]) {
      await createFeedEntry(ctx, {
        family: s.family,
        wishlistId: s.list.id,
        wishId: s.wish.id,
        profileId,
        createdAt: new Date(Date.now() - 2 * HOUR_MS),
      });
    }
  }

  function start(pending: Promise<TestResponse>): Promise<TestResponse> {
    started.push(pending);
    return pending;
  }

  // Запускает операцию и останавливает её перед COMMIT.
  async function pausedAtCommit(
    match: RegExp,
    run: () => Promise<TestResponse>,
  ): Promise<{ pending: Promise<TestResponse>; client: pg.PoolClient }> {
    const paused = pauseTransaction(ctx.db, { at: 'commit', match });
    gate = paused;
    const pending = start(run());
    const first = await Promise.race([
      paused.paused.then(() => 'paused' as const),
      pending.then(() => 'finished' as const),
    ]);
    expect(first, 'операция не дошла до COMMIT своей транзакции').toBe('paused');

    return { pending, client: await paused.client };
  }

  // Отдельное соединение держит ссылки вишлиста: каскад от вишлиста останавливается на них.
  async function holdShareLink(wishlistId: string): Promise<pg.Client> {
    holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await holder.connect();
    await holder.query('BEGIN');
    const { rowCount } = await holder.query(
      'SELECT id FROM share_link WHERE wishlist_id = $1 FOR UPDATE',
      [wishlistId],
    );
    expect(rowCount, 'ссылка вишлиста для держателя').toBe(1);

    return holder;
  }

  async function releaseHolder(): Promise<void> {
    const held = holder;
    holder = undefined;
    if (!held) return;
    await held.query('ROLLBACK');
    await held.end();
  }

  // Ждёт, пока блокировку ждут `count` сеансов или пока завершится `pending`.
  async function waitersOrSettled(
    count: number,
    pending: Promise<unknown>,
  ): Promise<'waiting' | 'settled'> {
    let settled = false;
    void pending.finally(() => {
      settled = true;
    });
    const deadline = performance.now() + WAIT_LIMIT_MS;

    while (performance.now() < deadline) {
      if (settled) return 'settled';
      const { rows } = await ctx.db.$client.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if ((rows[0]?.waiting ?? 0) >= count) return 'waiting';
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Нет ${String(count)} ожидающих блокировку, и запрос не завершился`);
  }

  // Коды ошибок БД, попавших в журнал: `40P01`, `23503`, `57014`.
  function loggedErrorCodes(): unknown[] {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { err?: { code?: unknown; type?: unknown } })
      .filter(({ err }) => err !== undefined)
      .map(({ err }) => err?.code ?? err?.type);
  }

  // Сначала журнал: при падении виден код ошибки БД, а не только статус 500.
  function expectStatuses(responses: TestResponse[], statuses: number[]): void {
    expect(loggedErrorCodes(), 'ошибки в журнале').toEqual([]);
    expect(responses.map(({ statusCode }) => statusCode)).toEqual(statuses);
  }

  async function typesOf(profileId: string): Promise<string[]> {
    return (await feedRows(ctx, profileId)).map(({ type }) => type);
  }

  async function sharesOf(wishlistId: string): Promise<string[]> {
    const rows = await ctx.db
      .select({ profileId: wishlistShare.recipientProfileId })
      .from(wishlistShare)
      .where(eq(wishlistShare.wishlistId, wishlistId));

    return rows.map(({ profileId }) => profileId).sort();
  }

  const ids = (...users: TestUser[]) => users.map(({ profileId }) => profileId).sort();

  describe('таблица «Гонки»: изменения одного желания', () => {
    it(
      'F14 T024 R-3: W-4 (название) перед COMMIT, L-8 ждёт → 200 и 204; «изменено» и «больше нет» — с новым названием',
      async () => {
        const s = await setup();
        const { pending: update, client } = await pausedAtCommit(UPDATE_WISH, () =>
          updateWish(ctx, s.ownerCookie, s.wish, { title: 'Атлас звёзд' }),
        );

        const exclude = start(excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id));
        await waitUntilBlockedBy(ctx, client);
        gate?.release();

        expectStatuses(await Promise.all([update, exclude]), [200, 204]);
        for (const { profileId } of [s.r1, s.r2]) {
          expect(
            (await feedRows(ctx, profileId)).map(({ type, wishTitle, liveWishId }) => ({
              type,
              wishTitle,
              liveWishId,
            })),
          ).toEqual([
            { type: 'wish_removed', wishTitle: 'Атлас звёзд', liveWishId: null },
            { type: 'wish_updated', wishTitle: 'Атлас звёзд', liveWishId: null },
          ]);
        }
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T024 R-3: L-8 перед COMMIT, W-4 (название) ждёт → 204 и 200; «изменено» нет, «больше нет» — с прежним названием',
      async () => {
        const s = await setup();
        const { pending: exclude, client } = await pausedAtCommit(DELETE_ITEM, () =>
          excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id),
        );

        const update = start(updateWish(ctx, s.ownerCookie, s.wish, { title: 'Атлас звёзд' }));
        await waitUntilBlockedBy(ctx, client);
        gate?.release();

        expectStatuses(await Promise.all([exclude, update]), [204, 200]);
        for (const { profileId } of [s.r1, s.r2]) {
          expect(
            (await feedRows(ctx, profileId)).map(({ type, wishTitle }) => ({ type, wishTitle })),
          ).toEqual([{ type: 'wish_removed', wishTitle: 'Атлас мира' }]);
        }
      },
      TIMEOUT_MS,
    );

    async function wishOutside(s: Setup): Promise<TestWish> {
      return createWish(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        title: 'Новое желание',
      });
    }

    it(
      'F14 T024 R-3: W-5 перед COMMIT, L-7 того же желания ждёт → 204 и 404; строки состава и «добавлено» нет',
      async () => {
        const s = await setup();
        const wish = await wishOutside(s);
        const { pending: remove, client } = await pausedAtCommit(UPDATE_WISH, () =>
          deleteWish(ctx, s.ownerCookie, wish.id),
        );

        const add = start(addWishes(ctx, s.ownerCookie, s.list.id, [wish.id]));
        await waitUntilBlockedBy(ctx, client);
        gate?.release();

        const [removed, added] = await Promise.all([remove, add]);
        expectStatuses([removed, added], [204, 404]);
        expectEnvelope(added, 404, 'NOT_FOUND');
        expect(
          await ctx.db.select().from(wishlistItem).where(eq(wishlistItem.wishId, wish.id)),
        ).toEqual([]);
        expect(await feedRows(ctx)).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T024 R-3, FR-033: L-7 перед COMMIT, W-5 того же желания ждёт → 204 и 204; «добавлено» убрано, «больше нет» не создано',
      async () => {
        const s = await setup();
        const wish = await wishOutside(s);
        const { pending: add, client } = await pausedAtCommit(INSERT_ITEM, () =>
          addWishes(ctx, s.ownerCookie, s.list.id, [wish.id]),
        );

        const remove = start(deleteWish(ctx, s.ownerCookie, wish.id));
        await waitUntilBlockedBy(ctx, client);
        // «Добавлено» записано в этой же транзакции: убирать есть что.
        const { rows } = await client.query<{ type: string }>('SELECT type FROM feed_entry');
        expect(rows.map(({ type }) => type)).toEqual(['wish_added', 'wish_added']);
        gate?.release();

        expectStatuses(await Promise.all([add, remove]), [204, 204]);
        expect(await feedRows(ctx)).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T024 R-3, I-4, FR-031: две правки одного желания, вторая ждёт первую → 200 и 200; у получателя одна запись с полями обеих',
      async () => {
        const s = await setup();
        const { pending: first, client } = await pausedAtCommit(UPDATE_WISH, () =>
          updateWish(ctx, s.ownerCookie, s.wish, { price: '20' }),
        );

        const second = start(
          updateWish(ctx, s.ownerCookie, s.wish, { price: '20', title: 'Атлас звёзд' }),
        );
        await waitUntilBlockedBy(ctx, client);
        gate?.release();

        expectStatuses(await Promise.all([first, second]), [200, 200]);
        for (const { profileId } of [s.r1, s.r2]) {
          expect(
            (await feedRows(ctx, profileId)).map(({ type, changedFields }) => ({
              type,
              changedFields,
            })),
          ).toEqual([{ type: 'wish_updated', changedFields: ['title', 'price'] }]);
        }
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T024 R-3, R-6, FR-005: две одинаковые правки, вторая ждёт первую → поля сравниваются после ожидания: вторая запись не трогает',
      async () => {
        const s = await setup();
        const save = () => updateWish(ctx, s.ownerCookie, s.wish, { price: '20' });
        const { pending: first, client } = await pausedAtCommit(UPDATE_WISH, save);

        const second = start(save());
        await waitUntilBlockedBy(ctx, client);
        gate?.release();

        expectStatuses(await Promise.all([first, second]), [200, 200]);
        const rows = await feedRows(ctx);
        expect(rows).toHaveLength(2);
        for (const { createdAt, occurredAt } of rows) expect(occurredAt).toEqual(createdAt);
      },
      TIMEOUT_MS,
    );
  });

  type Change = {
    name: string;
    status: number;
    // Запрос транзакции изменения, после которого она останавливается перед COMMIT.
    match: RegExp;
    run: (s: Setup) => Promise<TestResponse>;
    // Записи оставшегося получателя после изменения.
    types: string[];
  };
  const CHANGES: Change[] = [
    {
      name: 'W-4',
      status: 200,
      match: UPDATE_WISH,
      run: (s) => updateWish(ctx, s.ownerCookie, s.wish, { price: '20' }),
      types: ['wish_updated'],
    },
    {
      name: 'W-5',
      status: 204,
      match: UPDATE_WISH,
      run: (s) => deleteWish(ctx, s.ownerCookie, s.wish.id),
      types: ['wish_removed', 'wish_updated'],
    },
    {
      name: 'L-8',
      status: 204,
      match: DELETE_ITEM,
      run: (s) => excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id),
      types: ['wish_removed', 'wish_updated'],
    },
  ];

  type RemovalName = 'L-5' | 'L-13' | 'E-12 получателя' | 'E-12 владельца';
  const REMOVALS: Record<RemovalName, (s: Setup) => Promise<TestResponse>> = {
    'L-5': (s) => deleteWishlist(ctx, s.ownerCookie, s.list.id),
    'L-13': (s) => closeTo(ctx, s.ownerCookie, s.list.id, s.r1.profileId),
    'E-12 получателя': (s) => removeMember(ctx, s.r1.profileId, { cookie: s.adminCookie }),
    'E-12 владельца': (s) => removeMember(ctx, s.owner.profileId, { cookie: s.adminCookie }),
  };
  const REMOVAL_NAMES = Object.keys(REMOVALS) as RemovalName[];
  // Б2 сохраняет доступ и записи.
  const KEEPS_R2: RemovalName[] = ['L-13', 'E-12 получателя'];

  async function expectRows(s: Setup, removal: RemovalName, types: string[]): Promise<void> {
    expect(await typesOf(s.r1.profileId), 'строки удалённого доступа').toEqual([]);
    expect(await typesOf(s.r2.profileId), 'строки второго получателя').toEqual(
      KEEPS_R2.includes(removal) ? types : [],
    );
    expect(await sharesOf(s.list.id)).toEqual(KEEPS_R2.includes(removal) ? ids(s.r2) : []);
  }

  const PAIRS = REMOVAL_NAMES.flatMap((removal) =>
    CHANGES.map((change) => ({ removal, change, name: change.name })),
  );

  describe('таблица «Где ждёт»: удаление ждёт незавершённое изменение', () => {
    it.each(PAIRS)(
      'F14 T024 R-3, I-1, D-28: $name перед COMMIT, $removal ждёт → оба успешны, без 23503 и 40P01, строк удалённого доступа нет',
      async ({ removal, change }) => {
        const s = await setup();
        await priorEntries(s);
        const { pending, client } = await pausedAtCommit(change.match, () => change.run(s));

        const removing = start(REMOVALS[removal](s));
        await waitUntilBlockedBy(ctx, client);
        gate?.release();

        expectStatuses(await Promise.all([pending, removing]), [change.status, 204]);
        await expectRows(s, removal, change.types);
      },
      TIMEOUT_MS,
    );
  });

  describe('таблица «Где ждёт»: изменение начато, пока удаление не завершено', () => {
    // Останавливает удаление, когда часть строк уже удалена, а COMMIT не выполнен. Возвращает запрос
    // и действие, которое его продолжает. L-13 — перед COMMIT, прочие — посреди каскада.
    async function stoppedRemoval(s: Setup, removal: RemovalName) {
      if (removal === 'L-13') {
        const { pending } = await pausedAtCommit(DELETE_SHARE, () => REMOVALS[removal](s));
        return { pending, waiting: 1, resume: () => Promise.resolve(gate?.release()) };
      }

      let held = s.list.id;
      if (removal === 'E-12 получателя') {
        // Каскад от профиля Б1 останавливается на ссылке его собственного вишлиста.
        const own = await createWishlist(ctx, { family: s.family, profileId: s.r1.profileId });
        await createShareLink(ctx, { family: s.family, wishlistId: own.id });
        held = own.id;
      }
      const client = await holdShareLink(held);
      const pending = start(REMOVALS[removal](s));
      await waitUntilBlockedBy(ctx, client);

      return { pending, waiting: 2, resume: releaseHolder };
    }

    it.each(PAIRS)(
      'F14 T024 R-3, I-1, D-28: $removal не завершено, $name идёт следом → без 500, 23503 и 40P01, строк удалённого доступа нет',
      async ({ removal, change }) => {
        const s = await setup();
        await priorEntries(s);
        const { pending: removing, waiting, resume } = await stoppedRemoval(s, removal);

        const pending = start(change.run(s));
        await waitersOrSettled(waiting, pending);
        await resume();

        // Владельца нет — `404`; вишлиста нет — L-8 не находит строку состава.
        const notFound =
          removal === 'E-12 владельца' || (removal === 'L-5' && change.name === 'L-8');
        expectStatuses(await Promise.all([removing, pending]), [
          204,
          notFound ? 404 : change.status,
        ]);
        await expectRows(s, removal, change.types);
      },
      TIMEOUT_MS,
    );
  });

  describe('N-7: запись о правке содержит вишлист, из которого желание уже исключено', () => {
    // Желание — в вишлисте 2; запись каждого получателя — о вишлистах 1 (зафиксирована) и 2.
    async function excludedFromFirst(): Promise<Setup> {
      const s = await setup();
      await ctx.db
        .delete(wishlistItem)
        .where(and(eq(wishlistItem.wishlistId, s.list.id), eq(wishlistItem.wishId, s.wish.id)));
      await addToWishlist(ctx, {
        wishlistId: s.list2.id,
        wishId: s.wish.id,
        familyId: s.family.id,
      });
      for (const { profileId } of [s.r1, s.r2]) {
        await shareWishlist(ctx, {
          family: s.family,
          wishlistId: s.list2.id,
          profileId,
          createdAt: longAgo(),
        });
        const common = {
          family: s.family,
          wishId: s.wish.id,
          profileId,
          createdAt: new Date(Date.now() - 2 * HOUR_MS),
        };
        const { entryId } = await createFeedEntry(ctx, { ...common, wishlistId: s.list2.id });
        await createFeedEntry(ctx, {
          ...common,
          entryId,
          wishlistId: s.list.id,
          wishTitle: s.wish.title,
        });
      }

      return s;
    }

    async function expectSecondOnly(s: Setup): Promise<void> {
      for (const { profileId } of [s.r1, s.r2]) {
        expect(
          (await feedRows(ctx, profileId)).map(({ wishlistId, changedFields }) => ({
            wishlistId,
            changedFields,
          })),
        ).toEqual([{ wishlistId: s.list2.id, changedFields: ['title', 'price'] }]);
      }
    }

    it(
      'F14 T024 N-7: L-5 вишлиста 1 посреди каскада, W-4 ждёт строку вишлиста 1 → 204 и 200; в записях остался вишлист 2',
      async () => {
        const s = await excludedFromFirst();
        const client = await holdShareLink(s.list.id);
        const removing = start(deleteWishlist(ctx, s.ownerCookie, s.list.id));
        await waitUntilBlockedBy(ctx, client);

        const update = start(updateWish(ctx, s.ownerCookie, s.wish, { title: 'Атлас звёзд' }));
        // Без блокировки вишлиста 1 W-4 дошла бы до его строк ленты в порядке, встречном каскаду.
        expect(await waitersOrSettled(2, update), 'W-4 ждёт L-5 вишлиста 1').toBe('waiting');
        await releaseHolder();

        expectStatuses(await Promise.all([removing, update]), [204, 200]);
        await expectSecondOnly(s);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T024 N-7: W-4 перед COMMIT, L-5 вишлиста 1 ждёт → 200 и 204; в записях остался вишлист 2',
      async () => {
        const s = await excludedFromFirst();
        const { pending: update, client } = await pausedAtCommit(UPDATE_WISH, () =>
          updateWish(ctx, s.ownerCookie, s.wish, { title: 'Атлас звёзд' }),
        );

        const removing = start(deleteWishlist(ctx, s.ownerCookie, s.list.id));
        await waitUntilBlockedBy(ctx, client);
        gate?.release();

        expectStatuses(await Promise.all([update, removing]), [200, 204]);
        await expectSecondOnly(s);
      },
      TIMEOUT_MS,
    );
  });

  describe('S-6, S-8: L-12', () => {
    async function onlyFirstRecipient(): Promise<Setup> {
      const s = await setup();
      await ctx.db
        .delete(wishlistShare)
        .where(eq(wishlistShare.recipientProfileId, s.r2.profileId));
      return s;
    }

    it(
      'F14 T024 S-8, D-28: L-12 для Б2 ждёт незавершённую W-4 → 200 и 204; этой правки у Б2 нет, доступ открыт позже её времени; следующая W-4 даёт Б2 запись',
      async () => {
        const s = await onlyFirstRecipient();
        const { pending: update, client } = await pausedAtCommit(UPDATE_WISH, () =>
          updateWish(ctx, s.ownerCookie, s.wish, { price: '20' }),
        );

        const opening = start(openTo(ctx, s.ownerCookie, s.list.id, [s.r2.profileId]));
        await waitUntilBlockedBy(ctx, client);
        gate?.release();

        expectStatuses(await Promise.all([update, opening]), [200, 204]);
        const [recorded] = await feedRows(ctx, s.r1.profileId);
        expect(recorded?.changedFields).toEqual(['price']);
        expect(await feedRows(ctx, s.r2.profileId)).toEqual([]);
        const [opened] = await ctx.db
          .select({ createdAt: wishlistShare.createdAt })
          .from(wishlistShare)
          .where(eq(wishlistShare.recipientProfileId, s.r2.profileId));
        expect(opened!.createdAt.getTime()).toBeGreaterThanOrEqual(recorded!.occurredAt.getTime());

        const next = await updateWish(ctx, s.ownerCookie, s.wish, { price: '20', title: 'Глобус' });

        expectStatuses([next], [200]);
        expect((await feedRows(ctx, s.r2.profileId)).map((row) => row.changedFields)).toEqual([
          ['title'],
        ]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T024 S-8: W-4 ждёт незавершённый L-12 для Б2 → 204 и 200; запись о правке есть у Б2',
      async () => {
        const s = await onlyFirstRecipient();
        const { pending: opening, client } = await pausedAtCommit(INSERT_SHARE, () =>
          openTo(ctx, s.ownerCookie, s.list.id, [s.r2.profileId]),
        );

        const update = start(updateWish(ctx, s.ownerCookie, s.wish, { price: '20' }));
        await waitUntilBlockedBy(ctx, client);
        gate?.release();

        expectStatuses(await Promise.all([opening, update]), [204, 200]);
        expect((await feedRows(ctx, s.r2.profileId)).map((row) => row.changedFields)).toEqual([
          ['price'],
        ]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T024 S-6: два L-12 одного вишлиста с получателями в обратном порядке, второй ждёт первый → оба 204, без 40P01; доступов два',
      async () => {
        const s = await setup();
        const pair = [s.r1.profileId, s.r2.profileId];
        const paused = pauseTransaction(ctx.db, { at: 'first-query', match: INSERT_SHARE });
        gate = paused;

        const first = start(openTo(ctx, s.ownerCookie, s.list2.id, pair));
        await paused.paused;
        const second = start(openTo(ctx, s.ownerCookie, s.list2.id, pair.toReversed()));
        await waitUntilBlockedBy(ctx, await paused.client);
        paused.release();

        expectStatuses(await Promise.all([first, second]), [204, 204]);
        expect(await sharesOf(s.list2.id)).toEqual(ids(s.r1, s.r2));
      },
      TIMEOUT_MS,
    );
  });

  describe('Q-101: L-13 против каскадов', () => {
    it(
      'F14 T024 Q-101, R-3: E-12 владельца удалила строки ленты и ждёт share_link, следом L-13 → E-12 204, L-13 404, без 40P01',
      async () => {
        const s = await setup();
        await priorEntries(s);
        const client = await holdShareLink(s.list.id);
        const removing = start(REMOVALS['E-12 владельца'](s));
        await waitUntilBlockedBy(ctx, client);

        const closing = start(REMOVALS['L-13'](s));
        // L-13 ждёт E-12: до T034 — строки ленты, удерживая доступ; после — строку владельца.
        expect(await waitersOrSettled(2, closing)).toBe('waiting');
        await releaseHolder();

        const [removed, closed] = await Promise.all([removing, closing]);
        expectStatuses([removed, closed], [204, 404]);
        expectEnvelope(closed, 404, 'NOT_FOUND');
        expect(await feedRows(ctx)).toEqual([]);
        expect(await sharesOf(s.list.id)).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T024 Q-101: L-5 ждёт share_link, L-13 того же вишлиста завершается → оба 204, строк доступа и ленты нет',
      async () => {
        const s = await setup();
        await priorEntries(s);
        const client = await holdShareLink(s.list.id);
        const removing = start(REMOVALS['L-5'](s));
        await waitUntilBlockedBy(ctx, client);

        const closing = start(REMOVALS['L-13'](s));
        expect(await waitersOrSettled(2, closing), 'L-13 не ждёт L-5').toBe('settled');
        await releaseHolder();

        expectStatuses(await Promise.all([removing, closing]), [204, 204]);
        expect(await feedRows(ctx)).toEqual([]);
        expect(await sharesOf(s.list.id)).toEqual([]);
      },
      TIMEOUT_MS,
    );
  });
});
