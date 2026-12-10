import { EVENT_LIMIT, eventSchema, type ErrorEnvelope, type Event } from '@family-wishlist/shared';
import { count, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { event } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createEvent,
  createFamily,
  createTwoFamilies,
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
} from '../../test/invisible.js';

// F4 T059, EV-2. Источник: specs/003-wishlists/tasks.md T059; spec.md US5, Edge Cases, FR-028,
// FR-029, FR-031…FR-033, FR-045, FR-049; contracts/api.md EV-2, «Общие правила», «Примеры ошибок
// валидации»; research.md R-1, R-2, R-7, R-8, R-9; data-model.md I-1; AC-10, AC-17; D-16, D-17;
// SC-005; ✅ Q-33, ✅ Q-43, ✅ Q-45, ✅ Q-46. Даты — подмена только `Date` (R-8).

const FOREIGN_ORIGIN = 'https://evil.example.com';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_MS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const EVENT_KEYS = Object.keys(eventSchema.shape).sort();
const DAY_MS = 86_400_000;

const BIRTHDAY = {
  type: 'birthday',
  title: 'День рождения мамы',
  date: '1990-06-15',
  yearly: true,
};

type SendOptions = { cookie?: string; origin?: string | null };

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// «Сейчас» — 05:00 UTC текущих суток: в UTC−12 ещё предыдущие сутки (R-8, ✅ Q-45).
function freezeClock() {
  const real = new Date();
  const now = Date.UTC(real.getUTCFullYear(), real.getUTCMonth(), real.getUTCDate(), 5);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);

  return {
    utcToday: isoDay(now),
    // «Сегодня» в UTC−12.
    today: isoDay(now - DAY_MS),
    yesterday: isoDay(now - 2 * DAY_MS),
  };
}

describe('F4 T059 EV-2 POST /api/events', () => {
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

  function postEvent(payload: unknown, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'POST',
      url: '/api/events',
      headers,
      payload: payload as object,
    });
  }

  async function actor(): Promise<{ family: TestFamily; admin: TestUser; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return { family, admin, cookie: await sessionCookie(ctx, admin) };
  }

  async function eventCount(): Promise<number> {
    const [row] = await ctx.db.select({ value: count() }).from(event);

    return row?.value ?? -1;
  }

  function expectCreated(response: TestResponse): Event {
    expect(response.statusCode).toBe(201);
    const body = response.json<Event>();

    // Ключи ровно как в `eventSchema`: familyId, profileId — нет (C13).
    expect(Object.keys(body).sort()).toEqual(EVENT_KEYS);
    expect(eventSchema.safeParse(body).success).toBe(true);

    return body;
  }

  function expectFields(response: TestResponse, fields: { path: string; code: string }[]) {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual(fields);
  }

  async function fillToLimit(family: TestFamily, profileId: string, total: number) {
    const created = [];
    for (let index = 0; index < total; index += 1) {
      created.push(await createEvent(ctx, { family, profileId }));
    }
    return created;
  }

  describe('создание (AC-10, FR-028, FR-031)', () => {
    it('F4 T059 AC-10: событие → 201 Event, ключи eventSchema, createdAt ISO с мс и Z; Cache-Control: no-store', async () => {
      const { cookie } = await actor();

      const response = await postEvent(BIRTHDAY, { cookie });

      expect(expectCreated(response)).toEqual({
        id: expect.stringMatching(UUID_PATTERN) as unknown,
        type: 'birthday',
        title: 'День рождения мамы',
        date: '1990-06-15',
        yearly: true,
        createdAt: expect.stringMatching(ISO_MS_PATTERN) as unknown,
      });
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('F4 T059 FR-031: название обрезается по краям', async () => {
      const { cookie } = await actor();

      const body = expectCreated(await postEvent({ ...BIRTHDAY, title: '  Юбилей  ' }, { cookie }));

      expect(body.title).toBe('Юбилей');
    });

    it('F4 T059 I-1, R-1: строка с family_id и profile_id актора', async () => {
      const { family, admin, cookie } = await actor();

      const body = expectCreated(await postEvent(BIRTHDAY, { cookie }));

      const [row] = await ctx.db.select().from(event).where(eq(event.id, body.id));
      expect(row).toMatchObject({
        familyId: family.id,
        profileId: admin.profileId,
        type: 'birthday',
        title: 'День рождения мамы',
        date: '1990-06-15',
        yearly: true,
      });
      expect(row?.createdAt.toISOString()).toBe(body.createdAt);
    });

    it('F4 T059 I-1, «Общие правила»: familyId, profileId другой семьи в теле игнорируются', async () => {
      const { a, b } = await createTwoFamilies(ctx);

      const body = expectCreated(
        await postEvent(
          { ...BIRTHDAY, familyId: b.family.id, profileId: b.admin.profileId, id: b.family.id },
          { cookie: await sessionCookie(ctx, a.member) },
        ),
      );

      expect(body.id).not.toBe(b.family.id);
      const [row] = await ctx.db.select().from(event).where(eq(event.id, body.id));
      expect(row).toMatchObject({ familyId: a.family.id, profileId: a.member.profileId });
    });

    it.each([
      ['birthday', false],
      ['anniversary', false],
      ['custom', true],
    ] as const)(
      'F4 T059 ✅ Q-46, FR-049: тип %s с yearly: %s — сохраняется как прислан, сервер не выводит его из типа',
      async (type, yearly) => {
        const { cookie } = await actor();
        const date = '2099-03-01';

        const body = expectCreated(
          await postEvent({ type, title: 'Событие', date, yearly }, { cookie }),
        );

        expect(body.yearly).toBe(yearly);
        const [row] = await ctx.db.select().from(event).where(eq(event.id, body.id));
        expect(row?.yearly).toBe(yearly);
      },
    );
  });

  describe('дата и «сегодня» в UTC−12 (AC-17, D-16, R-8)', () => {
    it('F4 T059 ✅ Q-45, D-16: разовое с датой «сегодня» в UTC−12 (в UTC уже завтра) → 201', async () => {
      const { today, utcToday } = freezeClock();
      expect(today < utcToday).toBe(true);
      const { cookie } = await actor();

      const body = expectCreated(
        await postEvent(
          { type: 'custom', title: 'Сегодня', date: today, yearly: false },
          { cookie },
        ),
      );

      expect(body.date).toBe(today);
    });

    it('F4 T059 AC-17, D-16: разовое с датой накануне «сегодня» в UTC−12 → 400 { date, custom }, строк нет', async () => {
      const { yesterday } = freezeClock();
      const { cookie } = await actor();

      expectFields(
        await postEvent(
          { type: 'custom', title: 'Вчера', date: yesterday, yearly: false },
          { cookie },
        ),
        [{ path: 'date', code: 'custom' }],
      );
      expect(await eventCount()).toBe(0);
    });

    it('F4 T059 ✅ Q-33: ежегодное с прошедшей датой → 201', async () => {
      const { yesterday } = freezeClock();
      const { cookie } = await actor();

      const body = expectCreated(
        await postEvent(
          { type: 'custom', title: 'Ежегодно', date: yesterday, yearly: true },
          { cookie },
        ),
      );

      expect(body).toMatchObject({ date: yesterday, yearly: true });
    });
  });

  describe('ошибки валидации (AC-17, «Примеры ошибок валидации», SC-004)', () => {
    it.each([
      [
        'тип holiday',
        { type: 'holiday', title: 'A', date: '2027-01-01', yearly: false },
        [{ path: 'type', code: 'invalid_value' }],
      ],
      [
        '29 февраля невисокосного года',
        { type: 'custom', title: 'A', date: '2027-02-29', yearly: false },
        [{ path: 'date', code: 'invalid_format' }],
      ],
      [
        'без yearly',
        { type: 'custom', title: 'A', date: '2027-01-01' },
        [{ path: 'yearly', code: 'invalid_type' }],
      ],
      [
        'название из пробелов',
        { ...BIRTHDAY, title: '   ' },
        [{ path: 'title', code: 'too_small' }],
      ],
      [
        'название из 201 символа',
        { ...BIRTHDAY, title: 'a'.repeat(201) },
        [{ path: 'title', code: 'too_big' }],
      ],
      [
        'дата до 1900-01-01',
        { ...BIRTHDAY, date: '1899-12-31' },
        [{ path: 'date', code: 'too_small' }],
      ],
      [
        'дата после 2100-12-31',
        { ...BIRTHDAY, date: '2101-01-01' },
        [{ path: 'date', code: 'too_big' }],
      ],
    ])(
      'F4 T059 AC-17: %s → 400 VALIDATION_ERROR с fields контракта; строк нет',
      async (_title, payload, fields) => {
        const { cookie } = await actor();

        expectFields(await postEvent(payload, { cookie }), fields);
        expect(await eventCount()).toBe(0);
      },
    );
  });

  describe('лимит 50 (✅ Q-43, D-17, FR-029, R-7)', () => {
    it('F4 T059 ✅ Q-43, D-17: при 50 событиях → 409 EVENT_LIMIT_REACHED; строк 50', async () => {
      const { family, admin, cookie } = await actor();
      await fillToLimit(family, admin.profileId, EVENT_LIMIT);

      expectEnvelope(await postEvent(BIRTHDAY, { cookie }), 409, 'EVENT_LIMIT_REACHED');
      expect(await eventCount()).toBe(EVENT_LIMIT);
    });

    it('F4 T059 D-17: лимит считается по профилю — 50 событий другого участника семьи не мешают', async () => {
      const { a } = await createTwoFamilies(ctx);
      await fillToLimit(a.family, a.admin.profileId, EVENT_LIMIT);

      expectCreated(await postEvent(BIRTHDAY, { cookie: await sessionCookie(ctx, a.member) }));
    });

    it('F4 T059 D-17, SC-005, R-7: 49 событий и 10 одновременных EV-2 → одно 201, девять 409; строк 50', async () => {
      const { family, admin, cookie } = await actor();
      await fillToLimit(family, admin.profileId, EVENT_LIMIT - 1);

      const responses = await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          postEvent({ ...BIRTHDAY, title: `Параллельное ${index}` }, { cookie }),
        ),
      );

      const statuses = responses.map((response) => response.statusCode).sort();
      expect(statuses).toEqual([201, 409, 409, 409, 409, 409, 409, 409, 409, 409]);
      for (const response of responses.filter((item) => item.statusCode === 409)) {
        expectEnvelope(response, 409, 'EVENT_LIMIT_REACHED');
      }
      expect(await eventCount()).toBe(EVENT_LIMIT);
    });

    it('F4 T059 Edge Cases, ✅ Q-43: после удаления одного из 50 событий (EV-5) создание проходит', async () => {
      const { family, admin, cookie } = await actor();
      const [first] = await fillToLimit(family, admin.profileId, EVENT_LIMIT);

      const removed = await ctx.app.inject({
        method: 'DELETE',
        url: `/api/events/${first!.id}`,
        headers: { cookie, origin: ctx.config.appUrl },
      });
      expect(removed.statusCode).toBe(204);

      expectCreated(await postEvent(BIRTHDAY, { cookie }));
      expect(await eventCount()).toBe(EVENT_LIMIT);
    });
  });

  describe('порядок отказов (R-2, FR-045)', () => {
    it('F4 T059 R-2: валидное тело без сессии → 401 UNAUTHENTICATED; строк нет', async () => {
      await actor();

      expectEnvelope(await postEvent(BIRTHDAY), 401, 'UNAUTHENTICATED');
      expect(await eventCount()).toBe(0);
    });

    it('F4 T059 R-2: невалидное тело без сессии → 400 VALIDATION_ERROR, не 401', async () => {
      expectFields(await postEvent({ ...BIRTHDAY, type: 'holiday' }), [
        { path: 'type', code: 'invalid_value' },
      ]);
      expect(await eventCount()).toBe(0);
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F4 T059 FR-045, R-16: %s → 403 ORIGIN_NOT_ALLOWED, строк нет; с Origin приложения → 201',
      async (_title, origin) => {
        const { cookie } = await actor();

        expectEnvelope(await postEvent(BIRTHDAY, { cookie, origin }), 403, 'ORIGIN_NOT_ALLOWED');
        expect(await eventCount()).toBe(0);

        // Контроль: отказ дан проверкой Origin, а не отсутствием роута.
        expectCreated(await postEvent(BIRTHDAY, { cookie }));
        expect(await eventCount()).toBe(1);
      },
    );
  });

  // F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md US6 (сценарии 3, 5),
  // FR-043…FR-045, AC-18; contracts/api.md, «Невидимые символы» (`title` события); research.md R-16.
  describe('F5 T059: невидимые символы в названии события (FR-043…FR-045, AC-18)', () => {
    it('F5 T059 AC-18, US6 сценарий 3, FR-043: EV-2 с названием "А U+202E Б U+200B В" → "АБВ"; в БД так же', async () => {
      const { cookie } = await actor();

      const body = expectCreated(await postEvent({ ...BIRTHDAY, title: MIXED_TITLE }, { cookie }));

      expect(body.title).toBe(MIXED_TITLE_CLEAN);
      const [row] = await ctx.db.select().from(event).where(eq(event.id, body.id));
      expect(row?.title).toBe(MIXED_TITLE_CLEAN);
    });

    it('F5 T059 FR-044: EV-2 — эмодзи «семья» (U+200D внутри), U+200C, U+00AD в названии сохраняются без изменений', async () => {
      const { cookie } = await actor();

      const body = expectCreated(await postEvent({ ...BIRTHDAY, title: KEPT_TITLE }, { cookie }));

      expect(body.title).toBe(KEPT_TITLE);
    });

    it.each(ONLY_INVISIBLE)(
      'F5 T059 FR-045: EV-2 с названием — %s → 400 [{ title, too_small }]; строк нет',
      async (_title, title) => {
        const { cookie } = await actor();

        expectFields(await postEvent({ ...BIRTHDAY, title }, { cookie }), [
          { path: 'title', code: 'too_small' },
        ]);
        expect(await eventCount()).toBe(0);
      },
    );
  });
});
