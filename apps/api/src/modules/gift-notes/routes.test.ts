import {
  GIFT_NOTE_LIMIT,
  GIFT_NOTE_NAMES_MAX,
  type GiftNote,
  type GiftNoteRecipientsResponse,
  type GiftNotesResponse,
} from '@family-wishlist/shared';
import { count, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { giftNote, giftNoteName, giftNoteRecipient } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addMembership,
  createChildProfile,
  createTwoFamilies,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { get, removeMember, send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';

// F16 T003, T004: specs/016-gift-notes/spec.md US1…US4, contracts/api.md GN-1…GN-7; D-63…D-65.

const UNKNOWN_ID = '00000000-0000-4000-8000-00000000dead';
const RECIPIENTS_ERROR = [{ path: 'recipients', code: 'custom' }];

describe('F16 идеи подарков', () => {
  let ctx: TestApp;
  let family: TestFamily;
  let admin: TestUser;
  let author: TestUser;
  let target: TestUser;
  let cookie: string;
  let otherFamily: Awaited<ReturnType<typeof createTwoFamilies>>['b'];

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    const { a, b } = await createTwoFamilies(ctx);
    family = a.family;
    admin = a.admin;
    author = a.member;
    otherFamily = b;
    target = await addMember(ctx, family, { displayName: 'Миша' });
    cookie = await sessionCookie(ctx, author);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  const create = (payload: unknown, as = cookie) =>
    send(ctx, 'POST', '/api/gift-notes', payload, { cookie: as });
  const update = (id: string, payload: unknown, as = cookie) =>
    send(ctx, 'PUT', `/api/gift-notes/${id}`, payload, { cookie: as });
  const remove = (id: string, as = cookie) =>
    send(ctx, 'DELETE', `/api/gift-notes/${id}`, undefined, { cookie: as });
  const forget = (id: string, as = cookie) =>
    send(ctx, 'DELETE', `/api/gift-notes/names/${id}`, undefined, { cookie: as });

  async function created(payload: unknown, as = cookie): Promise<GiftNote> {
    const response = await create(payload, as);
    expect(response.statusCode, response.body).toBe(201);
    return response.json<GiftNote>();
  }
  async function notes(as = cookie): Promise<GiftNote[]> {
    const response = await get(ctx, '/api/gift-notes', as);
    expect(response.statusCode).toBe(200);
    return response.json<GiftNotesResponse>().notes;
  }
  async function suggestions(as = cookie): Promise<GiftNoteRecipientsResponse> {
    const response = await get(ctx, '/api/gift-notes/recipients', as);
    expect(response.statusCode).toBe(200);
    return response.json<GiftNoteRecipientsResponse>();
  }
  const names = async (as = cookie) => (await suggestions(as)).names.map(({ name }) => name);
  const forWishlist = (id: string, as = cookie): Promise<TestResponse> =>
    get(ctx, `/api/gift-notes/for-wishlist/${id}`, as);
  async function titlesFor(id: string, as = cookie): Promise<string[]> {
    const response = await forWishlist(id, as);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<GiftNotesResponse>().notes.map(({ title }) => title);
  }
  async function openedList(owner: TestUser, recipient = author) {
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
    return list;
  }

  describe('US1: запись, изменение, удаление', () => {
    it('US1.3, AC-2, R-IDEA-01: два получателя в порядке ввода; новая идея первая; строка — у автора', async () => {
      const first = await created({ title: 'Книга', recipients: [{ name: 'Оля' }] });
      const second = await created({
        title: 'Лыжи',
        description: 'Беговые',
        url: 'https://shop.example.test/ski',
        imageUrl: 'https://cdn.example.test/ski.jpg',
        recipients: [{ name: 'Тётя Зоя' }, { profileId: target.profileId }],
        authorProfileId: target.profileId,
        familyId: otherFamily.family.id,
      });

      expect(second).toEqual({
        id: second.id,
        title: 'Лыжи',
        description: 'Беговые',
        url: 'https://shop.example.test/ski',
        imageUrl: 'https://cdn.example.test/ski.jpg',
        recipients: [
          { profileId: null, name: 'Тётя Зоя' },
          { profileId: target.profileId, name: 'Миша' },
        ],
        createdAt: second.createdAt,
      });
      expect(await notes()).toEqual([second, first]);
      const rows = await ctx.db.select().from(giftNote).where(eq(giftNote.id, second.id));
      expect(rows[0]).toMatchObject({ familyId: family.id, authorProfileId: author.profileId });
    });

    it('US1.6, AC-9: картинка заменяется и убирается; без ссылки и не https — 400, строки нет', async () => {
      const input = {
        title: 'Лыжи',
        url: 'https://shop.example.test/ski',
        imageUrl: 'https://cdn.example.test/ski.jpg',
        recipients: [{ name: 'Оля' }],
      };
      const note = await created(input);
      expect(note.imageUrl).toBe(input.imageUrl);
      const other = 'https://cdn.example.test/other.jpg';
      expect((await update(note.id, { ...input, imageUrl: other })).json<GiftNote>().imageUrl).toBe(
        other,
      );
      expect((await notes())[0]?.imageUrl).toBe(other);

      for (const [refused, code] of [
        [{ ...input, url: null }, 'custom'],
        [{ ...input, imageUrl: 'http://cdn.example.test/ski.jpg' }, 'invalid_format'],
        [{ ...input, imageUrl: 'https://127.0.0.1/ski.jpg' }, 'invalid_format'],
      ] as const) {
        const response = await create(refused);
        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json()).toMatchObject({ error: { fields: [{ path: 'imageUrl', code }] } });
      }
      expect(await notes()).toHaveLength(1);
      await expect(
        ctx.db
          .update(giftNote)
          .set({ imageUrl: 'http://cdn.example.test/ski.jpg' })
          .where(eq(giftNote.id, note.id)),
      ).rejects.toMatchObject({ cause: { constraint: 'gift_note_image_url_check' } });

      const withoutImage = { title: input.title, url: input.url, recipients: input.recipients };
      expect((await update(note.id, withoutImage)).json<GiftNote>().imageUrl).toBeNull();
    });

    it('US1.5: правка заменяет все поля, id и createdAt прежние; удаление убирает идею; повтор — 404', async () => {
      const note = await created({
        title: 'Лыжи',
        description: 'Беговые',
        recipients: [{ profileId: target.profileId }, { name: 'Оля' }],
      });
      const response = await update(note.id, {
        title: 'Санки',
        recipients: [{ profileId: admin.profileId }],
      });
      expect(response.statusCode).toBe(200);
      const changed = {
        ...note,
        title: 'Санки',
        description: null,
        recipients: [{ profileId: admin.profileId, name: admin.displayName }],
      };
      expect(response.json()).toEqual(changed);
      expect(await notes()).toEqual([changed]);

      expect((await remove(note.id)).statusCode).toBe(204);
      expect(await notes()).toEqual([]);
      expectEnvelope(await remove(note.id), 404, 'NOT_FOUND');
      expectEnvelope(
        await update(note.id, { title: 'Санки', recipients: [{ name: 'Оля' }] }),
        404,
        'NOT_FOUND',
      );
    });

    it('Edge Cases, D-64: повтор профиля и имени в другом регистре хранится один раз', async () => {
      const note = await created({
        title: 'Лыжи',
        recipients: [
          { profileId: target.profileId },
          { name: 'Оля' },
          { profileId: target.profileId.toUpperCase() },
          { name: 'ОЛЯ' },
        ],
      });
      expect(note.recipients).toEqual([
        { profileId: target.profileId, name: 'Миша' },
        { profileId: null, name: 'Оля' },
      ]);
    });

    it('Q-152, D-64: сам автор, чужая семья, неизвестный профиль → 400 на поле recipients, БД без изменений', async () => {
      const note = await created({ title: 'Лыжи', recipients: [{ name: 'Оля' }] });
      const before = await dbSnapshot(ctx.db);

      for (const profileId of [author.profileId, otherFamily.member.profileId, UNKNOWN_ID]) {
        const payload = { title: 'Санки', recipients: [{ name: 'Петя' }, { profileId }] };
        for (const response of [await create(payload), await update(note.id, payload)]) {
          expectEnvelope(response, 400, 'VALIDATION_ERROR');
          expect(response.json<{ error: { fields: unknown } }>().error.fields).toEqual(
            RECIPIENTS_ERROR,
          );
        }
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('Q-154, D-64: одновременные запросы не превышают предел 200 идей', async () => {
      await ctx.db.insert(giftNote).values(
        Array.from({ length: GIFT_NOTE_LIMIT - 1 }, (_, index) => ({
          familyId: family.id,
          authorProfileId: author.profileId,
          title: `Идея ${index}`,
        })),
      );
      const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
      await holder.connect();
      let refused: TestResponse;
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT id FROM profile WHERE id = $1 FOR NO KEY UPDATE', [
          author.profileId,
        ]);
        await holder.query(
          'INSERT INTO gift_note (family_id, author_profile_id, title) VALUES ($1, $2, $3)',
          [family.id, author.profileId, 'Двухсотая'],
        );
        const pending = create({ title: 'Лишняя', recipients: [{ name: 'Оля' }] });
        await waitUntilBlockedBy(ctx, holder);
        await holder.query('COMMIT');
        refused = await pending;
      } finally {
        await holder.end();
      }
      expectEnvelope(refused, 409, 'GIFT_NOTE_LIMIT_REACHED');
      const [total] = await ctx.db.select({ value: count() }).from(giftNote);
      expect(total?.value).toBe(GIFT_NOTE_LIMIT);
    });

    it('без сессии → 401; чужой Origin → 403', async () => {
      const body = { title: 'Лыжи', recipients: [{ name: 'Оля' }] };
      for (const response of [
        await get(ctx, '/api/gift-notes', ''),
        await get(ctx, '/api/gift-notes/recipients', ''),
        await forWishlist(UNKNOWN_ID, ''),
        await send(ctx, 'POST', '/api/gift-notes', body),
        await send(ctx, 'PUT', `/api/gift-notes/${UNKNOWN_ID}`, body),
        await send(ctx, 'DELETE', `/api/gift-notes/${UNKNOWN_ID}`),
        await send(ctx, 'DELETE', `/api/gift-notes/names/${UNKNOWN_ID}`),
      ]) {
        expectEnvelope(response, 401, 'UNAUTHENTICATED');
      }
      expectEnvelope(
        await send(ctx, 'POST', '/api/gift-notes', body, {
          cookie,
          origin: 'https://evil.example.test',
        }),
        403,
        'ORIGIN_NOT_ALLOWED',
      );
    });
  });

  describe('US2: подсказки', () => {
    it('US2.1, R-IDEA-03: участники и детские профили без автора, взрослые первыми', async () => {
      const child = await createChildProfile(ctx, family, author, 'Лиза');
      const late = await addMember(ctx, family, { displayName: 'Новый' });

      expect(await suggestions()).toEqual({
        members: [admin, target, late, child].map(({ profileId, displayName }) => ({
          profileId,
          displayName,
        })),
        names: [],
      });
    });

    it('US2.6, AC-3, D-65: имя остаётся после удаления идеи; регистр повтор не создаёт; недавнее первым', async () => {
      const note = await created({ title: 'Лыжи', recipients: [{ name: 'Коллега Оля' }] });
      expect((await remove(note.id)).statusCode).toBe(204);
      await created({ title: 'Санки', recipients: [{ name: 'Петя' }] });
      expect(await names()).toEqual(['Петя', 'Коллега Оля']);

      await created({ title: 'Книга', recipients: [{ name: 'коллега оля' }] });
      expect(await names()).toEqual(['коллега оля', 'Петя']);
    });

    it('US2.7, AC-8, R-1: «Забыть» убирает подсказку, идея прежняя; её правка имя не возвращает', async () => {
      const note = await created({ title: 'Лыжи', recipients: [{ name: 'Оля' }] });
      const [saved] = (await suggestions()).names;
      expect((await forget(saved?.id ?? '')).statusCode).toBe(204);
      expect(await names()).toEqual([]);
      expect(await notes()).toEqual([note]);

      await update(note.id, { title: 'Санки', recipients: [{ name: 'Оля' }, { name: 'Петя' }] });
      expect(await names()).toEqual(['Петя']);
      expectEnvelope(await forget(saved?.id ?? ''), 404, 'NOT_FOUND');
    });

    it('Q-154: сверх 200 имён забывается давно не использованное', async () => {
      await ctx.db.insert(giftNoteName).values(
        Array.from({ length: GIFT_NOTE_NAMES_MAX }, (_, index) => ({
          familyId: family.id,
          authorProfileId: author.profileId,
          name: `Имя ${index}`,
          nameKey: `имя ${index}`,
          usedAt: new Date(Date.UTC(2026, 0, 1, 0, index)),
        })),
      );
      await created({ title: 'Лыжи', recipients: [{ name: 'Оля' }] });
      const saved = await names();
      expect(saved).toHaveLength(GIFT_NOTE_NAMES_MAX);
      expect(saved[0]).toBe('Оля');
      // GN-5 сам отдаёт не больше предела: удаление видно только в таблице.
      expect(await ctx.db.select().from(giftNoteName)).toHaveLength(GIFT_NOTE_NAMES_MAX);
      expect(saved).not.toContain('Имя 0');
      expect(saved).toContain('Имя 1');
    });
  });

  describe('US3: идеи для владельца вишлиста', () => {
    it('US3.1, US3.2, AC-4, AC-5: только идеи для владельца, новые первыми; нет идей — пусто', async () => {
      const list = await openedList(target);
      const adminList = await openedList(admin);
      await created({ title: 'Лыжи', recipients: [{ profileId: target.profileId }] });
      await created({ title: 'Книга', recipients: [{ name: 'Оля' }] });
      await created({
        title: 'Санки',
        recipients: [{ name: 'Оля' }, { profileId: target.profileId }],
      });

      expect(await titlesFor(list.id)).toEqual(['Санки', 'Лыжи']);
      expect(await titlesFor(adminList.id)).toEqual([]);
    });

    it('US3.1: архивный вишлист — тоже', async () => {
      const list = await createWishlist(ctx, {
        family,
        profileId: target.profileId,
        archiveOn: '2026-01-08',
        archived: { eventTitle: 'Праздник', eventDate: '2026-01-01' },
      });
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: author.profileId });
      await created({ title: 'Лыжи', recipients: [{ profileId: target.profileId }] });
      expect(await titlesFor(list.id)).toEqual(['Лыжи']);
    });

    it('US3.4, Q-151: введённое имя, равное имени владельца в любом регистре, — его идея', async () => {
      const list = await openedList(target);
      await created({ title: 'Лыжи', recipients: [{ name: 'миша' }] });
      await created({ title: 'Санки', recipients: [{ name: 'Миша К.' }] });
      expect(await titlesFor(list.id)).toEqual(['Лыжи']);
    });

    it('US3.3, AC-7: управляющий видит идеи для ребёнка в его вишлисте; другой взрослый — 404', async () => {
      const child = await createChildProfile(ctx, family, author, 'Лиза');
      const list = await createWishlist(ctx, { family, profileId: child.profileId });
      await created({ title: 'Кукла', recipients: [{ profileId: child.profileId }] });
      expect(await titlesFor(list.id)).toEqual(['Кукла']);
      for (const user of [admin, target]) {
        expectEnvelope(
          await forWishlist(list.id, await sessionCookie(ctx, user)),
          404,
          'NOT_FOUND',
        );
      }
    });

    it('US4.3: неоткрытый, открытый другому, свой, несуществующий вишлист, не UUID → 404', async () => {
      const closed = await createWishlist(ctx, { family, profileId: target.profileId });
      const own = await createWishlist(ctx, { family, profileId: author.profileId });
      const toAdmin = await openedList(target, admin);
      for (const id of [closed.id, toAdmin.id, own.id, UNKNOWN_ID, 'abc']) {
        expectEnvelope(await forWishlist(id), 404, 'NOT_FOUND');
      }
    });
  });

  describe('US4: тайна и изоляция', () => {
    it('US4.1, AC-6, R-IDEA-06, SC-002: получатель, admin и другой участник не видят идей и имён автора', async () => {
      const list = await openedList(target);
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: admin.profileId });
      await created({
        title: 'Секретные лыжи',
        recipients: [{ profileId: target.profileId }, { name: 'Коллега Оля' }],
      });

      for (const user of [target, admin]) {
        const as = await sessionCookie(ctx, user);
        expect(await notes(as)).toEqual([]);
        expect(await names(as)).toEqual([]);
      }
      expect(await titlesFor(list.id, await sessionCookie(ctx, admin))).toEqual([]);

      const own = await sessionCookie(ctx, target);
      for (const url of [
        '/api/feed',
        '/api/me',
        '/api/wishlists',
        `/api/wishlists/${list.id}`,
        `/api/wishlists/${list.id}/access`,
        '/api/reminders?today=2026-12-26',
      ]) {
        const response = await get(ctx, url, own);
        expect(response.statusCode, url).toBe(200);
        expect(response.body, url).not.toContain('Секретные');
      }
      expectEnvelope(await forWishlist(list.id, own), 404, 'NOT_FOUND');
    });

    it('US4.2: идею и имя участника своей семьи не меняет никто другой, в том числе admin', async () => {
      const note = await created({ title: 'Лыжи', recipients: [{ name: 'Оля' }] });
      const [saved] = (await suggestions()).names;
      for (const user of [admin, target]) {
        const as = await sessionCookie(ctx, user);
        const before = await dbSnapshot(ctx.db);
        for (const response of [
          await update(note.id, { title: 'Взлом', recipients: [{ name: 'Оля' }] }, as),
          await remove(note.id, as),
          await forget(saved?.id ?? '', as),
        ]) {
          expectEnvelope(response, 404, 'NOT_FOUND');
        }
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      }
    });

    it('FR-001, Q-150: X-Profile-Id своего ребёнка не действует — автор и ответы те же', async () => {
      const child = await createChildProfile(ctx, family, author, 'Лиза');
      const list = await openedList(target);
      const asChild = { cookie, profileId: child.profileId };
      const response = await send(
        ctx,
        'POST',
        '/api/gift-notes',
        { title: 'Лыжи', recipients: [{ profileId: target.profileId }] },
        asChild,
      );
      expect(response.statusCode, response.body).toBe(201);
      const rows = await ctx.db.select({ author: giftNote.authorProfileId }).from(giftNote);
      expect(rows).toEqual([{ author: author.profileId }]);

      for (const url of [
        '/api/gift-notes',
        '/api/gift-notes/recipients',
        `/api/gift-notes/for-wishlist/${list.id}`,
      ]) {
        const selected = await send(ctx, 'GET', url, undefined, asChild);
        expect(selected.statusCode, url).toBe(200);
        expect(selected.json(), url).toEqual((await get(ctx, url, cookie)).json());
      }
    });

    it('N-SEC-06: доступ отозван (L-13), управляющий сменился (CH-4) → GN-7 отвечает 404', async () => {
      const opened = await openedList(target);
      const child = await createChildProfile(ctx, family, author, 'Лиза');
      const childList = await createWishlist(ctx, { family, profileId: child.profileId });
      expect(await titlesFor(opened.id)).toEqual([]);
      expect(await titlesFor(childList.id)).toEqual([]);

      const revoked = await send(
        ctx,
        'DELETE',
        `/api/wishlists/${opened.id}/shares/${author.profileId}`,
        undefined,
        { cookie: await sessionCookie(ctx, target) },
      );
      expect(revoked.statusCode, revoked.body).toBe(204);
      const moved = await send(
        ctx,
        'PUT',
        `/api/family/children/${child.profileId}/manager`,
        { managerProfileId: target.profileId },
        { cookie: await sessionCookie(ctx, admin) },
      );
      expect(moved.statusCode, moved.body).toBe(200);
      for (const { id } of [opened, childList]) {
        expectEnvelope(await forWishlist(id), 404, 'NOT_FOUND');
      }
    });

    it('FR-006: идеи меняют только таблицы gift_note*: ни ленты, ни писем, ни напоминаний', async () => {
      await openedList(target);
      const others = async () =>
        Object.fromEntries(
          Object.entries(await dbSnapshot(ctx.db)).filter(([table]) => !/gift_?note/i.test(table)),
        );
      const before = await others();
      expect(Object.keys(before).length).toBeGreaterThan(10);
      const input = { title: 'Лыжи', recipients: [{ profileId: target.profileId }] };
      const note = await created(input);
      expect((await update(note.id, { ...input, title: 'Санки' })).statusCode).toBe(200);
      expect(await others()).toEqual(before);
      expect((await remove(note.id)).statusCode).toBe(204);
      expect(await others()).toEqual(before);
    });

    it('N-SEC-02: идея, имя и вишлист другой семьи → 404; автору доступны', async () => {
      const note = await created({ title: 'Лыжи', recipients: [{ name: 'Оля' }] });
      const [saved] = (await suggestions()).names;
      const list = await openedList(target);
      const actorCookie = await sessionCookie(ctx, otherFamily.admin);
      const headers = { origin: ctx.config.appUrl };
      const payload = { title: 'Санки', recipients: [{ name: 'Петя' }] };

      for (const request of [
        { method: 'PUT', url: `/api/gift-notes/${note.id}`, headers, payload },
        { method: 'DELETE', url: `/api/gift-notes/${note.id}`, headers },
        { method: 'DELETE', url: `/api/gift-notes/names/${saved?.id}`, headers },
        { method: 'GET', url: `/api/gift-notes/for-wishlist/${list.id}` },
      ] as const) {
        await expectIsolated({ app: ctx.app, db: ctx.db, actorCookie, request });
      }

      expect(await titlesFor(list.id)).toEqual([]);
      expect((await update(note.id, payload)).statusCode).toBe(200);
      expect((await forget(saved?.id ?? '')).statusCode).toBe(204);
      expect((await remove(note.id)).statusCode).toBe(204);
    });

    it('Edge Cases: аккаунт в двух семьях видит идеи и имена только открытой', async () => {
      await created({ title: 'Лыжи', recipients: [{ name: 'Оля' }] });
      await addMembership(ctx, otherFamily.family, author);
      const opened = await send(
        ctx,
        'PUT',
        '/api/families/open',
        { familyId: otherFamily.family.id },
        { cookie },
      );
      expect(opened.statusCode, opened.body).toBe(200);

      expect(await notes()).toEqual([]);
      const { members, names: saved } = await suggestions();
      expect(saved).toEqual([]);
      expect(members.map(({ profileId }) => profileId)).not.toContain(target.profileId);
    });

    it('Q-153, D-65, FR-005: получателя удалили — идея без него; автора удалили — стёрто всё его', async () => {
      const adminCookie = await sessionCookie(ctx, admin);
      const note = await created({
        title: 'Лыжи',
        recipients: [{ profileId: target.profileId }],
      });
      await created({ title: 'Книга', recipients: [{ name: 'Оля' }] });

      expect((await removeMember(ctx, target.profileId, { cookie: adminCookie })).statusCode).toBe(
        204,
      );
      expect((await notes()).find(({ id }) => id === note.id)?.recipients).toEqual([]);

      expect((await removeMember(ctx, author.profileId, { cookie: adminCookie })).statusCode).toBe(
        204,
      );
      for (const table of [giftNote, giftNoteRecipient, giftNoteName]) {
        expect(await ctx.db.select().from(table)).toEqual([]);
      }
    });

    it('R-5: получателя удаляют, пока идея ждёт его профиль → 400, идея прежняя, взаимной блокировки нет', async () => {
      const note = await created({ title: 'Лыжи', recipients: [{ profileId: target.profileId }] });

      const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
      await holder.connect();
      let response: TestResponse;
      try {
        await holder.query('BEGIN');
        await holder.query('DELETE FROM profile WHERE id = $1', [target.profileId]);
        const pending = update(note.id, {
          title: 'Санки',
          recipients: [{ profileId: target.profileId }],
        });
        await waitUntilBlockedBy(ctx, holder);
        await holder.query('COMMIT');
        response = await pending;
      } finally {
        await holder.end();
      }

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(await notes()).toEqual([{ ...note, recipients: [] }]);
    });
  });
});
