import {
  WISHLIST_LIMIT,
  wishlistSchema,
  type ErrorEnvelope,
  type Wishlist,
} from '@family-wishlist/shared';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { event, wishlist } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createFamily,
  createTwoFamilies,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import {
  KEPT_TITLE,
  MIXED_TITLE,
  MIXED_TITLE_CLEAN,
  ONLY_INVISIBLE,
  ZWSP,
} from '../../test/invisible.js';

// F4 T023, L-2 без события. Источник: specs/003-wishlists/tasks.md T023; spec.md US1, Edge Cases,
// FR-001, FR-004…FR-006, FR-045; contracts/api.md L-2, «Общие правила», «Примеры ошибок
// валидации»; research.md R-1, R-2, R-3, R-7; data-model.md I-1, I-5; AC-1, AC-15, AC-16; D-15, SC-005.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_MS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const WISHLIST_KEYS = Object.keys(wishlistSchema.shape).sort();

type SendOptions = {
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
};

describe('F4 T023 L-2 POST /api/wishlists без события', () => {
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

  function postWishlist(payload: unknown, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'POST',
      url: '/api/wishlists',
      headers,
      payload: payload as object,
    });
  }

  async function wishlistCount(): Promise<number> {
    const [row] = await ctx.db.select({ value: count() }).from(wishlist);

    return row?.value ?? -1;
  }

  async function actor(): Promise<{ family: TestFamily; admin: TestUser; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return { family, admin, cookie: await sessionCookie(ctx, admin) };
  }

  function expectCreated(response: TestResponse): Wishlist {
    expect(response.statusCode).toBe(201);
    const body = response.json<Wishlist>();

    // Ключи ровно как в `wishlistSchema`: familyId, ownerProfileId, status, брони — нет (C13, R-17).
    expect(Object.keys(body).sort()).toEqual(WISHLIST_KEYS);
    expect(wishlistSchema.safeParse(body).success).toBe(true);

    return body;
  }

  function expectFields(response: TestResponse, fields: { path: string; code: string }[]) {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual(fields);
  }

  async function fillToLimit(family: TestFamily, profileId: string, total: number) {
    const created = [];
    for (let index = 0; index < total; index += 1) {
      created.push(await createWishlist(ctx, { family, profileId }));
    }
    return created;
  }

  describe('создание (AC-1)', () => {
    it('F4 T023 AC-1, FR-001: { title } → 201 Wishlist, event: null, createdAt ISO с мс и Z', async () => {
      const { cookie } = await actor();

      const body = expectCreated(await postWishlist({ title: 'На день рождения' }, { cookie }));

      expect(body).toEqual({
        id: expect.stringMatching(UUID_PATTERN) as unknown,
        title: 'На день рождения',
        event: null,
        createdAt: expect.stringMatching(ISO_MS_PATTERN) as unknown,
        // F5 T015, R-10: новый вишлист никому не открыт.
        isOpen: false,
        // F9 T008, FR-006, FR-009: без события дня архива нет, вишлист активен.
        archivesOn: null,
        archive: null,
      });
    });

    it('F4 T023 FR-005: название обрезается по краям', async () => {
      const { cookie } = await actor();

      const body = expectCreated(await postWishlist({ title: '  Новый год  ' }, { cookie }));

      expect(body.title).toBe('Новый год');
    });

    it.each([
      ['eventId: null', { title: 'Без события', eventId: null }],
      ['без eventId', { title: 'Без события' }],
    ])('F4 T023 contracts/api.md WishlistInput: %s → event: null', async (_title, payload) => {
      const { cookie } = await actor();

      expect(expectCreated(await postWishlist(payload, { cookie })).event).toBeNull();
    });

    it('F4 T023 I-1, R-1: строка с family_id и owner_profile_id актора, event_id = null', async () => {
      const { family, admin, cookie } = await actor();

      const body = expectCreated(await postWishlist({ title: 'Книги' }, { cookie }));

      const rows = await ctx.db.select().from(wishlist).where(eq(wishlist.id, body.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        familyId: family.id,
        ownerProfileId: admin.profileId,
        title: 'Книги',
        eventId: null,
      });
      expect(rows[0]?.createdAt.toISOString()).toBe(body.createdAt);
    });

    it('F4 T023 I-1, «Общие правила»: familyId, ownerProfileId и position другой семьи в теле игнорируются', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const cookie = await sessionCookie(ctx, a.member);

      const body = expectCreated(
        await postWishlist(
          {
            title: 'Чужие поля',
            familyId: b.family.id,
            ownerProfileId: b.admin.profileId,
            profileId: b.admin.profileId,
            position: 5,
          },
          { cookie },
        ),
      );

      const [row] = await ctx.db.select().from(wishlist).where(eq(wishlist.id, body.id));
      expect(row).toMatchObject({ familyId: a.family.id, ownerProfileId: a.member.profileId });
    });

    it('F4 T023 «Общие правила» F1: ответ 201 с Cache-Control: no-store', async () => {
      const { cookie } = await actor();

      const response = await postWishlist({ title: 'Кэш' }, { cookie });

      expectCreated(response);
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  // spec.md Edge Cases, EC-4: названия вишлистов не обязаны быть уникальными.
  describe('одинаковые названия (EC-4)', () => {
    it('F4 EC-4: два L-2 с одинаковым названием → оба 201, в БД две строки с разными id', async () => {
      const { cookie } = await actor();

      const first = expectCreated(await postWishlist({ title: 'На день рождения' }, { cookie }));
      const second = expectCreated(await postWishlist({ title: 'На день рождения' }, { cookie }));

      expect(second.id).not.toBe(first.id);
      const rows = await ctx.db
        .select({ id: wishlist.id })
        .from(wishlist)
        .where(eq(wishlist.title, 'На день рождения'));
      expect(rows.map((row) => row.id).sort()).toEqual([first.id, second.id].sort());
    });

    it('F4 EC-4: L-4 — переименование в название другого вишлиста → 200, у обоих одно название', async () => {
      const { family, admin, cookie } = await actor();
      const owner = { family, profileId: admin.profileId };
      const other = await createWishlist(ctx, { ...owner, title: 'На Новый год' });
      const renamed = await createWishlist(ctx, { ...owner, title: 'Прежнее' });

      const response = await ctx.app.inject({
        method: 'PUT',
        url: `/api/wishlists/${renamed.id}`,
        headers: { cookie, origin: ctx.config.appUrl },
        payload: { title: 'На Новый год' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json<Wishlist>().title).toBe('На Новый год');
      const rows = await ctx.db
        .select({ id: wishlist.id })
        .from(wishlist)
        .where(eq(wishlist.title, 'На Новый год'));
      expect(rows.map((row) => row.id).sort()).toEqual([other.id, renamed.id].sort());
    });
  });

  describe('ошибки валидации (AC-15, FR-005)', () => {
    it.each([
      ['название из пробелов', { title: '   ' }, [{ path: 'title', code: 'too_small' }]],
      ['название из 201 символа', { title: 'a'.repeat(201) }, [{ path: 'title', code: 'too_big' }]],
      ['U+0000 в названии', { title: 'A\u0000' }, [{ path: 'title', code: 'invalid_format' }]],
    ])(
      'F4 T023 AC-15: %s → 400 VALIDATION_ERROR с fields контракта; строк в wishlist нет',
      async (_title, payload, fields) => {
        const { cookie } = await actor();

        expectFields(await postWishlist(payload, { cookie }), fields);
        expect(await wishlistCount()).toBe(0);
      },
    );

    it('F4 T023 FR-005: название из 200 символов → 201', async () => {
      const { cookie } = await actor();

      const body = expectCreated(await postWishlist({ title: 'a'.repeat(200) }, { cookie }));

      expect(body.title).toBe('a'.repeat(200));
    });
  });

  describe('лимит 50 (AC-16, D-15, FR-004, R-7)', () => {
    it('F4 T023 AC-16, FR-004: при 50 вишлистах → 409 WISHLIST_LIMIT_REACHED; строк 50', async () => {
      const { family, admin, cookie } = await actor();
      await fillToLimit(family, admin.profileId, WISHLIST_LIMIT);

      expectEnvelope(
        await postWishlist({ title: 'Пятьдесят первый' }, { cookie }),
        409,
        'WISHLIST_LIMIT_REACHED',
      );
      expect(await wishlistCount()).toBe(WISHLIST_LIMIT);
    });

    it('F4 T023 D-15: лимит считается по профилю — 50 вишлистов другого участника семьи не мешают', async () => {
      const { a } = await createTwoFamilies(ctx);
      await fillToLimit(a.family, a.admin.profileId, WISHLIST_LIMIT);

      expectCreated(
        await postWishlist({ title: 'Свой' }, { cookie: await sessionCookie(ctx, a.member) }),
      );
    });

    it('F4 T023 D-15, SC-005, R-7: 49 вишлистов и 10 одновременных L-2 → одно 201, девять 409; строк 50', async () => {
      const { family, admin, cookie } = await actor();
      await fillToLimit(family, admin.profileId, WISHLIST_LIMIT - 1);

      const responses = await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          postWishlist({ title: `Параллельный ${index}` }, { cookie }),
        ),
      );

      const statuses = responses.map((response) => response.statusCode).sort();
      expect(statuses).toEqual([201, 409, 409, 409, 409, 409, 409, 409, 409, 409]);
      for (const response of responses.filter((item) => item.statusCode === 409)) {
        expectEnvelope(response, 409, 'WISHLIST_LIMIT_REACHED');
      }
      expect(await wishlistCount()).toBe(WISHLIST_LIMIT);
    });

    // F9 T020, FR-011, I-6: в пределе — только активные.
    it('F9 T020 FR-011, D-15: 49 активных и 5 архивных → L-2 создаёт пятидесятый; при 50 активных и 5 архивных → 409', async () => {
      const { family, admin, cookie } = await actor();
      await fillToLimit(family, admin.profileId, WISHLIST_LIMIT - 1);
      for (let index = 0; index < 5; index += 1) {
        await createWishlist(ctx, {
          family,
          profileId: admin.profileId,
          archived: { eventTitle: 'Прошлый год', eventDate: '2026-03-15' },
        });
      }

      expectCreated(await postWishlist({ title: 'Пятидесятый' }, { cookie }));
      expectEnvelope(
        await postWishlist({ title: 'Пятьдесят первый' }, { cookie }),
        409,
        'WISHLIST_LIMIT_REACHED',
      );
      expect(await wishlistCount()).toBe(WISHLIST_LIMIT + 5);
    });

    it('F4 T023 Edge Cases: после удаления одного из 50 вишлистов создание проходит', async () => {
      const { family, admin, cookie } = await actor();
      const [first] = await fillToLimit(family, admin.profileId, WISHLIST_LIMIT);

      await ctx.db.delete(wishlist).where(eq(wishlist.id, first!.id));

      expectCreated(await postWishlist({ title: 'На освободившееся место' }, { cookie }));
      expect(await wishlistCount()).toBe(WISHLIST_LIMIT);
    });
  });

  describe('порядок отказов (R-2, FR-045)', () => {
    it('F4 T023 R-2: валидное тело без сессии → 401 UNAUTHENTICATED; строк нет', async () => {
      await actor();

      expectEnvelope(await postWishlist({ title: 'Без сессии' }), 401, 'UNAUTHENTICATED');
      expect(await wishlistCount()).toBe(0);
    });

    it('F4 T023 R-2: невалидное тело без сессии → 400 VALIDATION_ERROR, не 401', async () => {
      expectFields(await postWishlist({ title: '   ' }), [{ path: 'title', code: 'too_small' }]);
      expect(await wishlistCount()).toBe(0);
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F4 T023 FR-045, R-16: %s → 403 ORIGIN_NOT_ALLOWED, строк нет; тот же запрос с Origin приложения → 201',
      async (_title, origin) => {
        const { cookie } = await actor();
        const payload = { title: 'Origin' };

        expectEnvelope(await postWishlist(payload, { cookie, origin }), 403, 'ORIGIN_NOT_ALLOWED');
        expect(await wishlistCount()).toBe(0);

        // Контроль: отказ дан проверкой Origin, а не отсутствием роута.
        expectCreated(await postWishlist(payload, { cookie }));
        expect(await wishlistCount()).toBe(1);
      },
    );
  });

  // F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md US6 (сценарии 3, 5),
  // FR-043…FR-045, AC-18; contracts/api.md, «Невидимые символы» (`title` вишлиста, `title` события
  // в `newEvent`); research.md R-16.
  describe('F5 T059: невидимые символы в названии вишлиста и newEvent (FR-043…FR-045, AC-18)', () => {
    const NEW_EVENT = { type: 'birthday', date: '1990-06-15', yearly: true };

    async function eventCount(): Promise<number> {
      const [row] = await ctx.db.select({ value: count() }).from(event);

      return row?.value ?? -1;
    }

    it('F5 T059 AC-18, US6 сценарий 3, FR-043: L-2 с названием "А U+202E Б U+200B В" → "АБВ"; в БД так же', async () => {
      const { cookie } = await actor();

      const body = expectCreated(await postWishlist({ title: MIXED_TITLE }, { cookie }));

      expect(body.title).toBe(MIXED_TITLE_CLEAN);
      const [row] = await ctx.db.select().from(wishlist).where(eq(wishlist.id, body.id));
      expect(row?.title).toBe(MIXED_TITLE_CLEAN);
    });

    it('F5 T059 FR-044: L-2 — эмодзи «семья» (U+200D внутри), U+200C, U+00AD в названии сохраняются без изменений', async () => {
      const { cookie } = await actor();

      const body = expectCreated(await postWishlist({ title: KEPT_TITLE }, { cookie }));

      expect(body.title).toBe(KEPT_TITLE);
    });

    it.each(ONLY_INVISIBLE)(
      'F5 T059 FR-045: L-2 с названием — %s → 400 [{ title, too_small }]; строк нет',
      async (_title, title) => {
        const { cookie } = await actor();

        expectFields(await postWishlist({ title }, { cookie }), [
          { path: 'title', code: 'too_small' },
        ]);
        expect(await wishlistCount()).toBe(0);
      },
    );

    it('F5 T059 AC-18, US6 сценарий 3: L-2 с newEvent.title "А U+202E Б U+200B В" → событие "АБВ" в ответе и в БД', async () => {
      const { cookie } = await actor();

      const body = expectCreated(
        await postWishlist(
          { title: `${ZWSP}Праздник`, newEvent: { ...NEW_EVENT, title: MIXED_TITLE } },
          { cookie },
        ),
      );

      expect(body.title).toBe('Праздник');
      expect(body.event?.title).toBe(MIXED_TITLE_CLEAN);
      const [row] = await ctx.db.select().from(event);
      expect(row?.title).toBe(MIXED_TITLE_CLEAN);
    });

    it.each(ONLY_INVISIBLE)(
      'F5 T059 FR-045: L-2 с newEvent.title — %s → 400 [{ newEvent.title, too_small }]; ни вишлиста, ни события',
      async (_title, title) => {
        const { cookie } = await actor();

        expectFields(
          await postWishlist({ title: 'Праздник', newEvent: { ...NEW_EVENT, title } }, { cookie }),
          [{ path: 'newEvent.title', code: 'too_small' }],
        );
        expect(await wishlistCount()).toBe(0);
        expect(await eventCount()).toBe(0);
      },
    );
  });
});
