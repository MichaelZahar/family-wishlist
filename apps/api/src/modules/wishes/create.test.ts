import { wishSchema, type ErrorEnvelope, type Wish } from '@family-wishlist/shared';
import { count, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { wish } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createFamily,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import {
  ALL_INVISIBLE,
  BOM,
  DESCRIPTION_WITH_INVISIBLE,
  KEPT_TITLE,
  MIXED_TITLE,
  MIXED_TITLE_CLEAN,
  ONLY_INVISIBLE,
  RLO,
  ZWSP,
} from '../../test/invisible.js';

// F2 T016. Источник: specs/002-wish-pool/tasks.md T016; spec.md US1 (сценарии 1–6), Edge Cases,
// FR-001…FR-012, FR-030, FR-031, FR-033, SC-004, SC-005; contracts/api.md W-2, «Общие правила»,
// «Типы», «Примеры ошибок валидации»; research.md R-2, R-5, R-8, R-9, R-12, R-13;
// data-model.md I-1.
// F3 T012. Источник: specs/004-link-parsing/tasks.md T012; spec.md FR-009…FR-015, FR-020;
// contracts/api.md W-2, «Типы», «Уточнения», «Примеры ошибок валидации»; research.md R-17, R-18;
// data-model.md I-5…I-8. FR-010, I-7 (обращение по `url` и `imageUrl`) проверяют статические
// тесты `no-outbound.test.ts` F2 и T022: `safe-fetch` работает на `node:http`, заглушка
// `globalThis.fetch` его не видит.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// contracts/api.md, `Wish`: ISO 8601, UTC, с миллисекундами и `Z`.
const ISO_MS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const WISH_KEYS = Object.keys(wishSchema.shape).sort();
const URL_PREFIX = 'https://example.test/';
// contracts/api.md F3, `Wish`.
const F3_WISH_KEYS = [
  'id',
  'title',
  'description',
  'url',
  'price',
  'currency',
  'imageUrl',
  'store',
  'parseStatus',
  'createdAt',
  // F9 T008, FR-016.
  'gifted',
].sort();
const SHOP_URL = 'https://shop.test/1';
const IMAGE_URL = 'HTTPS://Img.test/A.png';

type SendOptions = {
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
};

describe('F2 T016 W-2 POST /api/wishes', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function postWish(payload: unknown, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'POST',
      url: '/api/wishes',
      headers,
      payload: payload as object,
    });
  }

  async function wishCount(): Promise<number> {
    const [row] = await ctx.db.select({ value: count() }).from(wish);

    return row?.value ?? -1;
  }

  async function actor(): Promise<{ family: TestFamily; admin: TestUser; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return { family, admin, cookie: await sessionCookie(ctx, admin) };
  }

  function expectCreated(response: TestResponse): Wish {
    expect(response.statusCode).toBe(201);
    const body = response.json<Wish>();

    // Ключи ровно как в `wishSchema`: полей брони, familyId, ownerProfileId, deletedAt нет (C13, R-13).
    expect(Object.keys(body).sort()).toEqual(WISH_KEYS);
    expect(wishSchema.safeParse(body).success).toBe(true);

    return body;
  }

  function expectFields(response: TestResponse, fields: { path: string; code: string }[]) {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual(fields);
  }

  describe('создание (AC-1, AC-2)', () => {
    it('F2 T016 AC-1, US1 сценарий 1, FR-001: абстрактное желание → 201 Wish; price "1500.5" → "1500.50"; createdAt ISO с мс и Z', async () => {
      const { cookie } = await actor();

      const response = await postWish(
        { title: 'Наушники', description: 'Беспроводные', price: '1500.5', currency: 'RUB' },
        { cookie },
      );

      const body = expectCreated(response);
      expect(body).toEqual({
        id: expect.stringMatching(UUID_PATTERN) as unknown,
        title: 'Наушники',
        description: 'Беспроводные',
        url: null,
        price: '1500.50',
        currency: 'RUB',
        imageUrl: null,
        store: null,
        parseStatus: 'not_parsed',
        createdAt: expect.stringMatching(ISO_MS_PATTERN) as unknown,
        gifted: false,
      });
    });

    it('F2 T016 FR-005, I-1: строка в wish с family_id и owner_profile_id актора', async () => {
      const { family, admin, cookie } = await actor();

      const body = expectCreated(await postWish({ title: 'Книга' }, { cookie }));

      const rows = await ctx.db.select().from(wish).where(eq(wish.id, body.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        familyId: family.id,
        ownerProfileId: admin.profileId,
        title: 'Книга',
        deletedAt: null,
      });
      expect(rows[0]?.createdAt.toISOString()).toBe(body.createdAt);
    });

    it('F2 T016 AC-2, US1 сценарий 2, FR-002: url сохранён и возвращён посимвольно', async () => {
      const { cookie } = await actor();
      const url = 'https://Example.test/A%20b/?q=1#x';

      const body = expectCreated(await postWish({ title: 'Лампа', url }, { cookie }));

      expect(body.url).toBe(url);
      const [row] = await ctx.db.select({ url: wish.url }).from(wish).where(eq(wish.id, body.id));
      expect(row?.url).toBe(url);
    });

    it('F2 T016 FR-003, SC-004: при создании со ссылкой globalThis.fetch вызван 0 раз', async () => {
      const { cookie } = await actor();
      const fetchStub = vi.fn(() => Promise.reject(new Error('исходящий запрос запрещён')));
      vi.stubGlobal('fetch', fetchStub);

      const response = await postWish(
        { title: 'Рюкзак', url: 'https://shop.example.test/item/42' },
        { cookie },
      );

      expectCreated(response);
      expect(fetchStub).not.toHaveBeenCalled();
    });

    it('F2 T016 R-9: "" в description, url, price, currency → null в ответе', async () => {
      const { cookie } = await actor();

      const body = expectCreated(
        await postWish(
          { title: 'Пустые поля', description: '', url: '', price: '', currency: '' },
          { cookie },
        ),
      );

      expect(body).toMatchObject({ description: null, url: null, price: null, currency: null });
    });

    it('F2 T016 контракт «Общие правила», I-1: familyId и ownerProfileId другой семьи в теле игнорируются', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const cookie = await sessionCookie(ctx, a.member);

      const body = expectCreated(
        await postWish(
          { title: 'Чужие поля', familyId: b.family.id, ownerProfileId: b.admin.profileId },
          { cookie },
        ),
      );

      const [row] = await ctx.db.select().from(wish).where(eq(wish.id, body.id));
      expect(row).toMatchObject({ familyId: a.family.id, ownerProfileId: a.member.profileId });
    });

    it('F2 T016 «Общие правила» F1: ответ 201 с Cache-Control: no-store', async () => {
      const { cookie } = await actor();

      const response = await postWish({ title: 'Кэш' }, { cookie });

      expect(response.statusCode).toBe(201);
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  describe('AC-6, FR-012, SC-005: примеры ошибок валидации контракта', () => {
    it.each([
      [{ title: '   ' }, [{ path: 'title', code: 'too_small' }]],
      [{ title: 'A', url: 'ftp://example.test' }, [{ path: 'url', code: 'invalid_format' }]],
      [{ title: 'A', price: '10' }, [{ path: 'currency', code: 'custom' }]],
      [{ title: 'A', price: '10', currency: 'usd' }, [{ path: 'currency', code: 'invalid_value' }]],
      [
        { title: 'A', price: '1.005', currency: 'USD' },
        [{ path: 'price', code: 'invalid_format' }],
      ],
      [{ title: 'A', price: '1000000000', currency: 'USD' }, [{ path: 'price', code: 'too_big' }]],
    ])(
      'F2 T016 AC-6: тело %j → 400 VALIDATION_ERROR, fields %j; строк в wish не добавлено',
      async (payload, fields) => {
        const { cookie } = await actor();

        const response = await postWish(payload, { cookie });

        expectFields(response, fields);
        expect(await wishCount()).toBe(0);
      },
    );
  });

  describe('границы полей (Edge Cases, FR-006…FR-010)', () => {
    it.each([
      ['название из 200 символов', { title: 'a'.repeat(200) }],
      ['описание из 2000 символов', { title: 'A', description: 'd'.repeat(2000) }],
      [
        'ссылка из 2048 символов',
        { title: 'A', url: URL_PREFIX + 'u'.repeat(2048 - URL_PREFIX.length) },
      ],
    ])('F2 T016 Edge Cases: %s → 201, значение сохранено', async (_title, payload) => {
      const { cookie } = await actor();

      const body = expectCreated(await postWish(payload, { cookie }));

      expect(body).toMatchObject(payload);
    });

    it.each([
      ['"0"', '0', '0.00'],
      ['"999999999"', '999999999', '999999999.00'],
    ])('F2 T016 Edge Cases, FR-009: цена %s принимается → %s', async (_title, price, expected) => {
      const { cookie } = await actor();

      const body = expectCreated(
        await postWish({ title: 'A', price, currency: 'USD' }, { cookie }),
      );

      expect(body.price).toBe(expected);
      expect(body.currency).toBe('USD');
    });

    it.each([
      ['название из 201 символа', { title: 'a'.repeat(201) }, [{ path: 'title', code: 'too_big' }]],
      [
        'описание из 2001 символа',
        { title: 'A', description: 'd'.repeat(2001) },
        [{ path: 'description', code: 'too_big' }],
      ],
      [
        'ссылка из 2049 символов',
        { title: 'A', url: URL_PREFIX + 'u'.repeat(2049 - URL_PREFIX.length) },
        [{ path: 'url', code: 'too_big' }],
      ],
      [
        'цена "1000000000"',
        { title: 'A', price: '1000000000', currency: 'USD' },
        [{ path: 'price', code: 'too_big' }],
      ],
      [
        'цена "-1"',
        { title: 'A', price: '-1', currency: 'USD' },
        [{ path: 'price', code: 'invalid_format' }],
      ],
      [
        'цена "1.005"',
        { title: 'A', price: '1.005', currency: 'USD' },
        [{ path: 'price', code: 'invalid_format' }],
      ],
      [
        'валюта без цены (FR-010)',
        { title: 'A', currency: 'USD' },
        [{ path: 'price', code: 'custom' }],
      ],
      [
        'ссылка с пробелом в начале (R-8)',
        { title: 'A', url: ' https://example.test/a' },
        [{ path: 'url', code: 'invalid_format' }],
      ],
      [
        'ссылка с пробелом в конце (R-8)',
        { title: 'A', url: 'https://example.test/a ' },
        [{ path: 'url', code: 'invalid_format' }],
      ],
    ])(
      'F2 T016 Edge Cases: %s → 400 VALIDATION_ERROR; строк в wish не добавлено',
      async (_title, payload, fields) => {
        const { cookie } = await actor();

        const response = await postWish(payload, { cookie });

        expectFields(response, fields);
        expect(await wishCount()).toBe(0);
      },
    );
  });

  // Находка ревью безопасности S-1 (research.md R-20): Postgres отклоняет U+0000 в `text`
  // (22021); без проверки схемы W-2 отвечал 500.
  describe('S-1, R-20: U+0000 в текстовых полях', () => {
    it.each([
      ['title', { title: 'A\u0000' }],
      ['description', { title: 'A', description: 'B\u0000' }],
    ])(
      'F2 S-1, R-20, FR-012: U+0000 в %s → 400 VALIDATION_ERROR с ошибкой поля; строк в wish не добавлено',
      async (path, payload) => {
        const { cookie } = await actor();

        const response = await postWish(payload, { cookie });

        expectFields(response, [{ path, code: 'invalid_format' }]);
        expect(await wishCount()).toBe(0);
      },
    );
  });

  describe('порядок отказов (R-2, R-12)', () => {
    it('F2 T016 FR-030: валидное тело без сессии → 401 UNAUTHENTICATED; строк не добавлено', async () => {
      await actor();

      const response = await postWish({ title: 'Без сессии' });

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await wishCount()).toBe(0);
    });

    it('F2 T016 R-2: невалидное тело без сессии → 400 VALIDATION_ERROR, не 401', async () => {
      const response = await postWish({ title: '   ' });

      expectFields(response, [{ path: 'title', code: 'too_small' }]);
      expect(await wishCount()).toBe(0);
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F2 T016 FR-033, N-SEC-13, R-12: %s → 403 ORIGIN_NOT_ALLOWED, строк не добавлено; тот же запрос с Origin приложения → 201',
      async (_title, origin) => {
        const { cookie } = await actor();
        const payload = { title: 'Origin' };

        const response = await postWish(payload, { cookie, origin });

        expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await wishCount()).toBe(0);

        // Контроль: отказ дан проверкой Origin, а не отсутствием роута.
        expectCreated(await postWish(payload, { cookie }));
        expect(await wishCount()).toBe(1);
      },
    );
  });
  describe('F3 T012: imageUrl, store, parseStatus (R-17, R-18, FR-009…FR-015)', () => {
    it('F3 T012 C13, I-8: ключи Wish ровно id, title, description, url, price, currency, imageUrl, store, parseStatus, createdAt, gifted', async () => {
      const { cookie } = await actor();

      const body = expectCreated(await postWish({ title: 'Ключи' }, { cookie }));

      expect(Object.keys(body).sort()).toEqual(F3_WISH_KEYS);
    });

    it('F3 T012 FR-009, FR-011, FR-012, R-17: imageUrl, store, parseStatus "success" → 201; значения сохранены и возвращены как пришли', async () => {
      const { family, admin, cookie } = await actor();
      const url = 'https://Shop.test/Item%201?q=1';

      const body = expectCreated(
        await postWish(
          { title: 'Лампа', url, imageUrl: IMAGE_URL, store: 'Shop', parseStatus: 'success' },
          { cookie },
        ),
      );

      expect(body).toMatchObject({
        url,
        imageUrl: IMAGE_URL,
        store: 'Shop',
        parseStatus: 'success',
      });
      const [row] = await ctx.db.select().from(wish).where(eq(wish.id, body.id));
      expect(row).toMatchObject({
        familyId: family.id,
        ownerProfileId: admin.profileId,
        url,
        imageUrl: IMAGE_URL,
        store: 'Shop',
        parseStatus: 'success',
      });
    });

    it.each(['partial', 'failed'] as const)(
      'F3 T012 R-5, R-18: parseStatus "%s" со ссылкой и магазином без картинки → 201, значение сохранено',
      async (parseStatus) => {
        const { cookie } = await actor();

        const body = expectCreated(
          await postWish({ title: 'A', url: SHOP_URL, store: 'Shop', parseStatus }, { cookie }),
        );

        expect(body).toMatchObject({ imageUrl: null, store: 'Shop', parseStatus });
        const [row] = await ctx.db.select().from(wish).where(eq(wish.id, body.id));
        expect(row).toMatchObject({ imageUrl: null, store: 'Shop', parseStatus });
      },
    );

    it('F3 T012 R-16, R-18: store обрезается по краям → сохранено без пробелов', async () => {
      const { cookie } = await actor();

      const body = expectCreated(
        await postWish({ title: 'A', url: SHOP_URL, store: '  Shop  ' }, { cookie }),
      );

      expect(body.store).toBe('Shop');
    });

    it.each([
      ['""', { url: SHOP_URL, imageUrl: '', store: '' }],
      ['null', { url: SHOP_URL, imageUrl: null, store: null, parseStatus: null }],
      ['нет поля', { url: SHOP_URL }],
      ['store из пробелов', { url: SHOP_URL, store: '   ' }],
    ])(
      'F3 T012 R-18, F2 R-9: %s → imageUrl: null, store: null, parseStatus: "not_parsed"; в БД так же',
      async (_title, fields) => {
        const { cookie } = await actor();

        const body = expectCreated(await postWish({ title: 'A', ...fields }, { cookie }));

        expect(body).toMatchObject({ imageUrl: null, store: null, parseStatus: 'not_parsed' });
        const [row] = await ctx.db.select().from(wish).where(eq(wish.id, body.id));
        expect(row).toMatchObject({ imageUrl: null, store: null, parseStatus: 'not_parsed' });
      },
    );

    it('F3 T012 FR-020: без ссылки и полей F3 → imageUrl: null, store: null, parseStatus: "not_parsed"', async () => {
      const { cookie } = await actor();

      const body = expectCreated(await postWish({ title: 'Без ссылки' }, { cookie }));

      expect(body).toMatchObject({
        url: null,
        imageUrl: null,
        store: null,
        parseStatus: 'not_parsed',
      });
    });

    it('F3 T079 EC-2, FR-008 F2: ссылка с явным портом :8080 → 201; url сохранён и возвращён как есть', async () => {
      const { cookie } = await actor();
      const url = 'https://shop.test:8080/item';

      const body = expectCreated(await postWish({ title: 'Порт', url }, { cookie }));

      expect(body.url).toBe(url);
      const [row] = await ctx.db.select({ url: wish.url }).from(wish).where(eq(wish.id, body.id));
      expect(row?.url).toBe(url);
    });

    it.each([
      // contracts/api.md, «Примеры ошибок валидации», строки W-2.
      [
        { title: 'A', url: SHOP_URL, imageUrl: 'http://img.test/a.png', parseStatus: 'success' },
        [{ path: 'imageUrl', code: 'invalid_format' }],
      ],
      // M-3: адрес IP и имена с завершающей точкой.
      [
        { title: 'A', url: SHOP_URL, imageUrl: 'https://10.0.0.1/a.png', parseStatus: 'success' },
        [{ path: 'imageUrl', code: 'invalid_format' }],
      ],
      [
        { title: 'A', url: SHOP_URL, imageUrl: 'https://0x7f000001/a.png', parseStatus: 'success' },
        [{ path: 'imageUrl', code: 'invalid_format' }],
      ],
      [
        { title: 'A', url: SHOP_URL, imageUrl: 'https://localhost./a.png', parseStatus: 'success' },
        [{ path: 'imageUrl', code: 'invalid_format' }],
      ],
      [
        {
          title: 'A',
          url: SHOP_URL,
          imageUrl: 'https://router.local./a.png',
          parseStatus: 'success',
        },
        [{ path: 'imageUrl', code: 'invalid_format' }],
      ],
      [
        { title: 'A', imageUrl: 'https://img.test/a.png', parseStatus: 'success' },
        [
          { path: 'imageUrl', code: 'custom' },
          { path: 'parseStatus', code: 'custom' },
        ],
      ],
      [{ title: 'A', store: 'Shop' }, [{ path: 'store', code: 'custom' }]],
      [
        { title: 'A', url: SHOP_URL, imageUrl: 'https://img.test/a.png' },
        [{ path: 'parseStatus', code: 'custom' }],
      ],
      [
        { title: 'A', url: SHOP_URL, parseStatus: 'ok' },
        [{ path: 'parseStatus', code: 'invalid_value' }],
      ],
      [{ title: 'A', url: SHOP_URL, store: 's'.repeat(101) }, [{ path: 'store', code: 'too_big' }]],
      // contracts/api.md, «Уточнения»: префикс `https://` обязателен.
      [
        { title: 'A', url: SHOP_URL, imageUrl: 'https:img.test/a', parseStatus: 'success' },
        [{ path: 'imageUrl', code: 'invalid_format' }],
      ],
      [
        { title: 'A', url: SHOP_URL, imageUrl: 'https:\\img.test/a', parseStatus: 'success' },
        [{ path: 'imageUrl', code: 'invalid_format' }],
      ],
    ])(
      'F3 T012 M-3, R-17, R-18, I-5, I-6: тело %j → 400 VALIDATION_ERROR, fields %j; строк в wish не добавлено',
      async (payload, fields) => {
        const { cookie } = await actor();

        const response = await postWish(payload, { cookie });

        expectFields(response, fields);
        expect(await wishCount()).toBe(0);
      },
    );
  });

  // F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md US6 (сценарии 1, 2, 5, 6),
  // Edge Cases, FR-043…FR-045, AC-18, ✅ Q-63; contracts/api.md, «Невидимые символы», «Примеры
  // ошибок валидации»; research.md R-16.
  describe('F5 T059: невидимые символы в названии и магазине (FR-043…FR-045, AC-18)', () => {
    async function storedRow(id: string) {
      const [row] = await ctx.db.select().from(wish).where(eq(wish.id, id));

      return row;
    }

    it('F5 T059 AC-18, US6 сценарий 1, FR-043: название "А U+202E Б U+200B В" → "АБВ", магазин без U+FEFF; в БД так же', async () => {
      const { cookie } = await actor();

      const body = expectCreated(
        await postWish(
          { title: MIXED_TITLE, url: SHOP_URL, store: `${BOM}Sh${BOM}op${ZWSP}` },
          { cookie },
        ),
      );

      expect(body.title).toBe(MIXED_TITLE_CLEAN);
      expect(body.store).toBe('Shop');
      expect(await storedRow(body.id)).toMatchObject({ title: MIXED_TITLE_CLEAN, store: 'Shop' });
    });

    it('F5 T059 FR-043: каждый символ набора и границы диапазонов удаляются из названия и магазина', async () => {
      const { cookie } = await actor();

      const body = expectCreated(
        await postWish(
          { title: `A${ALL_INVISIBLE}B`, url: SHOP_URL, store: `S${ALL_INVISIBLE}T` },
          { cookie },
        ),
      );

      expect(body.title).toBe('AB');
      expect(body.store).toBe('ST');
    });

    it('F5 T059 AC-18, US6 сценарий 2, FR-044: эмодзи «семья» (U+200D внутри), U+200C, U+00AD сохраняются без изменений; в БД так же', async () => {
      const { cookie } = await actor();

      const body = expectCreated(
        await postWish({ title: KEPT_TITLE, url: SHOP_URL, store: KEPT_TITLE }, { cookie }),
      );

      expect(body.title).toBe(KEPT_TITLE);
      expect(body.store).toBe(KEPT_TITLE);
      expect(await storedRow(body.id)).toMatchObject({ title: KEPT_TITLE, store: KEPT_TITLE });
    });

    it('F5 T059 FR-045: длина — после удаления: 200 видимых символов с U+200B внутри → 201; 201 видимый → too_big', async () => {
      const { cookie } = await actor();
      const title = `${'я'.repeat(100)}${ZWSP}${'я'.repeat(100)}`;

      const body = expectCreated(await postWish({ title }, { cookie }));

      expect(body.title).toBe('я'.repeat(200));
      expectFields(await postWish({ title: `${title}я` }, { cookie }), [
        { path: 'title', code: 'too_big' },
      ]);
      expect(await wishCount()).toBe(1);
    });

    it.each(ONLY_INVISIBLE)(
      'F5 T059 US6 сценарий 5, FR-045: название — %s → 400 [{ title, too_small }]; строк в wish не добавлено',
      async (_title, title) => {
        const { cookie } = await actor();

        const response = await postWish({ title }, { cookie });

        expectFields(response, [{ path: 'title', code: 'too_small' }]);
        expect(await wishCount()).toBe(0);
      },
    );

    it('F5 T059 FR-045, contracts «Невидимые символы»: магазин из одних символов FR-043 → store: null', async () => {
      const { cookie } = await actor();

      const body = expectCreated(
        await postWish({ title: 'A', url: SHOP_URL, store: `${ZWSP}${RLO} ${BOM}` }, { cookie }),
      );

      expect(body.store).toBeNull();
      expect((await storedRow(body.id))?.store).toBeNull();
    });

    it('F5 T059 US6 сценарий 6, ✅ Q-63: описание с символами FR-043 сохранено и возвращено без изменений', async () => {
      const { cookie } = await actor();

      const body = expectCreated(
        await postWish({ title: 'A', description: DESCRIPTION_WITH_INVISIBLE }, { cookie }),
      );

      expect(body.description).toBe(DESCRIPTION_WITH_INVISIBLE);
      expect((await storedRow(body.id))?.description).toBe(DESCRIPTION_WITH_INVISIBLE);
    });

    it('F5 T059 Edge Cases, F2 R-20: U+0000 в названии с символами FR-043 — по-прежнему invalid_format; строк нет', async () => {
      const { cookie } = await actor();

      const response = await postWish({ title: `${ZWSP}A\u0000` }, { cookie });

      expectFields(response, [{ path: 'title', code: 'invalid_format' }]);
      expect(await wishCount()).toBe(0);
    });
  });
});
