import {
  eventSchema,
  type ErrorEnvelope,
  type Event,
  type Wishlist,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { event } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { listRow, LONG_AGO, setDay } from '../../test/archive.js';
import {
  addMember,
  createEvent,
  createFamily,
  createTwoFamilies,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import {
  CHILD_ISOLATION_ACTORS,
  createChildIsolationFixture,
  expectChildIsolated,
  expectSiblingIsolated,
  injectAsManager,
} from '../../test/child-isolation.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import { MIXED_TITLE, MIXED_TITLE_CLEAN, ONLY_INVISIBLE } from '../../test/invisible.js';

// F4 T060, EV-4. Источник: specs/003-wishlists/tasks.md T060; spec.md US5 (сценарий 4), Edge Cases
// («разовое событие с прошедшей датой»), FR-028, FR-031…FR-033, FR-040…FR-042, FR-045;
// contracts/api.md EV-4, «Уточнения» («EV-4: дата разового события раньше “сегодня” отклоняется,
// только если дата изменилась или событие было ежегодным»), «Изоляция»; research.md R-1, R-2, R-8,
// R-16; D-16; N-SEC-02. Даты — подмена только `Date` (R-8).

const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const EVENT_KEYS = Object.keys(eventSchema.shape).sort();
const DAY_MS = 86_400_000;

const UPDATE = { type: 'anniversary', title: 'Годовщина', date: '2099-08-20', yearly: true };

type Owner = { family: TestFamily; profileId: string };
type SendOptions = { cookie?: string; origin?: string | null };

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// «Сейчас» — 05:00 UTC текущих суток: «сегодня» в UTC−12 — предыдущие сутки (R-8).
function freezeClock() {
  const real = new Date();
  const now = Date.UTC(real.getUTCFullYear(), real.getUTCMonth(), real.getUTCDate(), 5);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);

  return {
    today: isoDay(now - DAY_MS),
    yesterday: isoDay(now - 2 * DAY_MS),
    weekAgo: isoDay(now - 8 * DAY_MS),
    nextYear: isoDay(now + 365 * DAY_MS),
  };
}

describe('F4 T060 EV-4 PUT /api/events/:eventId', () => {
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

  function putEvent(eventId: string, payload: unknown, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'PUT',
      url: `/api/events/${eventId}`,
      headers,
      payload: payload as object,
    });
  }

  async function actor(): Promise<{ owner: Owner; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      cookie: await sessionCookie(ctx, admin),
    };
  }

  async function row(eventId: string) {
    const [found] = await ctx.db.select().from(event).where(eq(event.id, eventId));

    return found;
  }

  function expectUpdated(response: TestResponse): Event {
    expect(response.statusCode).toBe(200);
    const body = response.json<Event>();

    expect(Object.keys(body).sort()).toEqual(EVENT_KEYS);
    expect(eventSchema.safeParse(body).success).toBe(true);

    return body;
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  function expectFields(response: TestResponse, fields: { path: string; code: string }[]) {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual(fields);
  }

  describe('изменение (FR-028, сценарий 4)', () => {
    it('F4 T060 FR-028: все поля заменяются → 200 Event; id и createdAt прежние; Cache-Control: no-store', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, {
        ...owner,
        createdAt: new Date('2026-05-01T10:20:30.456Z'),
      });

      const response = await putEvent(
        created.id,
        { ...UPDATE, title: '  Годовщина  ' },
        { cookie },
      );

      expect(expectUpdated(response)).toEqual({
        id: created.id,
        ...UPDATE,
        createdAt: '2026-05-01T10:20:30.456Z',
      });
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await row(created.id)).toMatchObject({ ...UPDATE, familyId: owner.family.id });
    });

    it('F4 T060 US5-4: новое название и дата события видны в L-3 привязанного вишлиста', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);
      const list = await createWishlist(ctx, { ...owner, eventId: created.id });

      expectUpdated(await putEvent(created.id, UPDATE, { cookie }));

      const response = await ctx.app.inject({
        method: 'GET',
        url: `/api/wishlists/${list.id}`,
        headers: { cookie },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<Wishlist>().event).toMatchObject({ id: created.id, ...UPDATE });
    });

    it('F4 T060 I-1: familyId и profileId другой семьи в теле игнорируются', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const created = await createEvent(ctx, { family: a.family, profileId: a.admin.profileId });

      expectUpdated(
        await putEvent(
          created.id,
          { ...UPDATE, familyId: b.family.id, profileId: b.admin.profileId },
          { cookie: await sessionCookie(ctx, a.admin) },
        ),
      );

      expect(await row(created.id)).toMatchObject({
        familyId: a.family.id,
        profileId: a.admin.profileId,
      });
    });
  });

  // F9 T020. Источник: specs/011-gift-history/tasks.md T020; spec.md FR-003, FR-006, FR-009; US1.4,
  // US1.5, US1.8; data-model.md, «Кто меняет начало отсчёта»; contracts/api.md, EV-4; AC-3, AC-9.
  describe('F9 T020: начало отсчёта вишлистов события (FR-003)', () => {
    const TODAY = '2027-03-01';
    const BEFORE = { type: 'custom', title: 'Прежнее', date: '1990-03-15', yearly: true } as const;

    async function setup(event: Partial<typeof BEFORE | { date: string; yearly: boolean }> = {}) {
      setDay(TODAY);
      const { owner, cookie } = await actor();
      const own = await createEvent(ctx, { ...owner, ...BEFORE, ...event });
      const list = (countFrom: string) =>
        createWishlist(ctx, { ...owner, eventId: own.id, countFrom });

      return { owner, cookie, own, lists: [await list('2027-01-10'), await list('2027-02-20')] };
    }

    it.each([
      ['US1.4, AC-3: другая дата, ежегодное', { ...BEFORE, date: '2020-02-10' }, '2028-02-17'],
      [
        'US1.4, D-48: другая дата, разовое',
        { ...BEFORE, date: '2027-05-10', yearly: false },
        '2027-05-17',
      ],
      ['тот же день, другой год рождения', { ...BEFORE, date: '1991-03-15' }, '2027-03-22'],
    ])(
      'F9 T020 FR-003, %s — отсчёт заново у всех активных вишлистов события; archivesOn в L-3',
      async (_case, payload, archivesOn) => {
        const { cookie, own, lists } = await setup();

        expectUpdated(await putEvent(own.id, payload, { cookie }));

        for (const before of lists) {
          expect(await listRow(ctx, before.id)).toEqual({
            ...before,
            countFrom: TODAY,
            archiveOn: archivesOn,
          });
          const response = await ctx.app.inject({
            method: 'GET',
            url: `/api/wishlists/${before.id}`,
            headers: { cookie },
          });
          expect(response.json<Wishlist>()).toMatchObject({ archivesOn, archive: null });
        }
      },
    );

    it('F9 T020 FR-003: смена только «ежегодно» — отсчёт заново', async () => {
      const { cookie, own, lists } = await setup({ date: '2027-02-25', yearly: false });

      expectUpdated(
        await putEvent(own.id, { ...BEFORE, date: '2027-02-25', yearly: true }, { cookie }),
      );

      for (const { id } of lists) {
        expect(await listRow(ctx, id)).toMatchObject({
          countFrom: TODAY,
          archiveOn: '2028-03-03',
          status: 'active',
        });
      }
    });

    it.each([
      ['без изменений', {}],
      ['только название', { title: 'Новое' }],
      ['только тип', { type: 'anniversary' }],
    ])(
      'F9 T020 US1.5, FR-003: EV-4 %s — count_from и день архива вишлистов прежние',
      async (_case, changes) => {
        // Наступление позади, архив впереди: новый отсчёт дал бы 2028 год.
        const { cookie, own, lists } = await setup({ date: '1990-02-25' });

        expectUpdated(
          await putEvent(own.id, { ...BEFORE, date: '1990-02-25', ...changes }, { cookie }),
        );

        expect(lists.map(({ archiveOn }) => archiveOn)).toEqual(['2027-03-04', '2027-03-04']);
        for (const before of lists) expect(await listRow(ctx, before.id)).toEqual(before);
      },
    );

    it('F9 T020 FR-003: вишлисты другого события, без события и другого профиля не меняются', async () => {
      const { a } = await createTwoFamilies(ctx);
      setDay(TODAY);
      const owner = { family: a.family, profileId: a.admin.profileId };
      const other = { family: a.family, profileId: a.member.profileId };
      const own = await createEvent(ctx, { ...owner, ...BEFORE });
      const kept = [
        await createWishlist(ctx, {
          ...owner,
          eventId: (await createEvent(ctx, { ...owner, ...BEFORE })).id,
          countFrom: LONG_AGO,
        }),
        await createWishlist(ctx, { ...owner, countFrom: LONG_AGO }),
        await createWishlist(ctx, {
          ...other,
          eventId: (await createEvent(ctx, { ...other, ...BEFORE })).id,
          countFrom: LONG_AGO,
        }),
      ];

      expectUpdated(
        await putEvent(
          own.id,
          { ...BEFORE, date: '2020-02-10' },
          { cookie: await sessionCookie(ctx, a.admin) },
        ),
      );

      for (const before of kept) expect(await listRow(ctx, before.id)).toEqual(before);
    });

    it('F9 T020 US1.8, FR-009, D-44: архивный вишлист события — EV-4 меняет дату и название, строка архива прежняя; активный того же события — отсчёт заново', async () => {
      const { owner, cookie, own, lists } = await setup();
      const archived = await createWishlist(ctx, {
        ...owner,
        archived: { eventTitle: 'Прежнее', eventDate: '2026-03-15' },
      });

      expectUpdated(
        await putEvent(own.id, { ...BEFORE, title: 'Новое', date: '2020-02-10' }, { cookie }),
      );

      expect(await listRow(ctx, archived.id)).toEqual(archived);
      expect(await listRow(ctx, lists[0]!.id)).toMatchObject({ archiveOn: '2028-02-17' });
    });
  });

  describe('прошедшее разовое событие (Edge Cases, R-8, D-16)', () => {
    it('F4 T060 Edge Cases: разовое с прошедшей датой — смена названия без смены даты → 200', async () => {
      const { weekAgo } = freezeClock();
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, {
        ...owner,
        type: 'custom',
        date: weekAgo,
        yearly: false,
      });

      const body = expectUpdated(
        await putEvent(
          created.id,
          { type: 'custom', title: 'Новое название', date: weekAgo, yearly: false },
          { cookie },
        ),
      );

      expect(body).toMatchObject({ title: 'Новое название', date: weekAgo, yearly: false });
    });

    it('F4 T060 Edge Cases, D-16: разовое с прошедшей датой — смена даты на другую прошедшую → 400 { date, custom }, строка прежняя', async () => {
      const { weekAgo, yesterday } = freezeClock();
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, {
        ...owner,
        type: 'custom',
        date: weekAgo,
        yearly: false,
      });
      const before = await dbSnapshot(ctx.db);

      expectFields(
        await putEvent(
          created.id,
          { type: 'custom', title: 'Сдвиг', date: yesterday, yearly: false },
          { cookie },
        ),
        [{ path: 'date', code: 'custom' }],
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F4 T060 Edge Cases, D-16: ежегодное с прошедшей датой → разовое → 400 { date, custom }', async () => {
      const { weekAgo } = freezeClock();
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, {
        ...owner,
        type: 'birthday',
        date: weekAgo,
        yearly: true,
      });
      const before = await dbSnapshot(ctx.db);

      expectFields(
        await putEvent(
          created.id,
          { type: 'birthday', title: 'Разовое', date: weekAgo, yearly: false },
          { cookie },
        ),
        [{ path: 'date', code: 'custom' }],
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F4 T060 ✅ Q-45: дата «сегодня» в UTC−12 для разового → 200; будущая → 200', async () => {
      const { today, nextYear, weekAgo } = freezeClock();
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, { ...owner, date: weekAgo, yearly: true });

      expectUpdated(
        await putEvent(
          created.id,
          { type: 'custom', title: 'A', date: today, yearly: false },
          { cookie },
        ),
      );
      expectUpdated(
        await putEvent(
          created.id,
          { type: 'custom', title: 'A', date: nextYear, yearly: false },
          { cookie },
        ),
      );
    });
  });

  describe('ошибки валидации (FR-031)', () => {
    it.each([
      ['тип holiday', { ...UPDATE, type: 'holiday' }, [{ path: 'type', code: 'invalid_value' }]],
      [
        'дата не календарная',
        { ...UPDATE, date: '2027-02-29' },
        [{ path: 'date', code: 'invalid_format' }],
      ],
      [
        'без yearly',
        { type: 'custom', title: 'A', date: '2099-01-01' },
        [{ path: 'yearly', code: 'invalid_type' }],
      ],
      ['название из пробелов', { ...UPDATE, title: '   ' }, [{ path: 'title', code: 'too_small' }]],
    ])(
      'F4 T060 FR-031: %s → 400 с fields контракта; строка прежняя',
      async (_title, payload, fields) => {
        const { owner, cookie } = await actor();
        const created = await createEvent(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectFields(await putEvent(created.id, payload, { cookie }), fields);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });

  describe('изоляция (FR-040, FR-041, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T060 FR-040, ✅ Q-41: %s меняет событие %s своей семьи → 404, БД без изменений; владелец → 200',
      async (actorRole, ownerRole) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const users = { admin, member };
        const created = await createEvent(ctx, { family, profileId: users[ownerRole].profileId });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[actorRole]),
          request: {
            method: 'PUT',
            url: `/api/events/${created.id}`,
            headers: { origin: ctx.config.appUrl },
            payload: UPDATE,
          },
        });

        expectUpdated(
          await putEvent(created.id, UPDATE, {
            cookie: await sessionCookie(ctx, users[ownerRole]),
          }),
        );
      },
    );

    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T060 FR-041, N-SEC-02: %s семьи А меняет событие %s семьи Б → 404, БД без изменений; владелец → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const created = await createEvent(ctx, {
          family: b.family,
          profileId: b[ownerRole].profileId,
        });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: {
            method: 'PUT',
            url: `/api/events/${created.id}`,
            headers: { origin: ctx.config.appUrl },
            payload: UPDATE,
          },
        });

        expectUpdated(
          await putEvent(created.id, UPDATE, { cookie: await sessionCookie(ctx, b[ownerRole]) }),
        );
      },
    );
  });

  describe('единый 404 и порядок отказов (FR-042, FR-045, R-2, C19)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['не в формате UUID', 'not-a-uuid'],
    ])(
      'F4 T060 FR-042: eventId — %s → 404 NOT_FOUND, БД без изменений; своё → 200',
      async (_title, rawId) => {
        const { owner, cookie } = await actor();
        const created = await createEvent(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await putEvent(rawId, UPDATE, { cookie }));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectUpdated(await putEvent(created.id, UPDATE, { cookie }));
      },
    );

    it('F4 T060 FR-042: ответы на несуществующий и не-UUID eventId равны', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);

      const first = await putEvent(UNKNOWN_ID, UPDATE, { cookie });
      const second = await putEvent('not-a-uuid', UPDATE, { cookie });

      expectNotFound(first);
      expect(second.body).toBe(first.body);
      expectUpdated(await putEvent(created.id, UPDATE, { cookie }));
    });

    it('F4 T060 R-2: валидное тело без сессии → 401; невалидное без сессии → 400; строка прежняя', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await putEvent(created.id, UPDATE), 401, 'UNAUTHENTICATED');
      expectFields(await putEvent(created.id, { ...UPDATE, type: 'holiday' }), [
        { path: 'type', code: 'invalid_value' },
      ]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectUpdated(await putEvent(created.id, UPDATE, { cookie }));
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F4 T060 FR-045, R-16: %s → 403 ORIGIN_NOT_ALLOWED, строка прежняя; с Origin приложения → 200',
      async (_title, origin) => {
        const { owner, cookie } = await actor();
        const created = await createEvent(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectEnvelope(
          await putEvent(created.id, UPDATE, { cookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        // Контроль: отказ дан проверкой Origin, а не отсутствием роута.
        expectUpdated(await putEvent(created.id, UPDATE, { cookie }));
      },
    );
  });

  // F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md US6 (сценарии 3, 5),
  // FR-043…FR-045, AC-18; contracts/api.md, «Невидимые символы» (`title` события); research.md R-16.
  describe('F5 T059: невидимые символы в названии события (FR-043…FR-045, AC-18)', () => {
    it('F5 T059 AC-18, US6 сценарий 3, FR-043: EV-4 с названием "А U+202E Б U+200B В" → "АБВ"; в БД так же', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);

      const body = expectUpdated(
        await putEvent(created.id, { ...UPDATE, title: MIXED_TITLE }, { cookie }),
      );

      expect(body.title).toBe(MIXED_TITLE_CLEAN);
      expect((await row(created.id))?.title).toBe(MIXED_TITLE_CLEAN);
    });

    it.each(ONLY_INVISIBLE)(
      'F5 T059 FR-045: EV-4 с названием — %s → 400 [{ title, too_small }]; БД без изменений',
      async (_title, title) => {
        const { owner, cookie } = await actor();
        const created = await createEvent(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectFields(await putEvent(created.id, { ...UPDATE, title }, { cookie }), [
          { path: 'title', code: 'too_small' },
        ]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «События», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 EV-4 PUT /api/events/:eventId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «События» «%s» ❌: EV-4, событие ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 200',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createEvent(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Событие Р`,
      });
      const request = {
        method: 'PUT' as const,
        url: `/api/events/${data.id}`,
        headers: { origin: ctx.config.appUrl },
        payload: { type: 'birthday', title: 'Изменено', date: '2099-06-15', yearly: true },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(200);
    },
  );

  it('F8 T036 S-2, FR-033: EV-4, управляющий Р и Р2 — событие Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 200', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createEvent(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Событие Р2`,
    });
    const request = {
      method: 'PUT' as const,
      url: `/api/events/${data.id}`,
      headers: { origin: ctx.config.appUrl },
      payload: { type: 'birthday', title: 'Изменено', date: '2099-06-15', yearly: true },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(200);
  });
});
