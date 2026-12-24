import { CHILD_PROFILES_MAX, childProfileSchema, type ChildProfile } from '@family-wishlist/shared';
import { and, count, eq, isNull } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { member, profile } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { get, listMembers, send, type SendOptions } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';

// F8 T021 · CH-2 `POST /api/family/children`. Источник: specs/007-child-profiles/contracts/api.md,
// «Общие правила», CH-2, «Порядок отказов», «Уточнения», «Примеры ошибок валидации», «Изоляция»;
// research.md R-4…R-6, R-12; FR-001…FR-006, FR-036, FR-037; бриф AC-1…AC-3, AC-18, AC-20; D-06,
// D-11, D-23, I-3. Порядок CH-2: `403 ORIGIN_NOT_ALLOWED` → `400` по телу → `401` → `403 FORBIDDEN` →
// блокировка семьи → актор перечитан (`401`/`403`) → управляющий (`404`) → лимит (`409`).
// Исходные детские профили — фабрика `createChildProfile`. Данные вымышленные (C14).

const CHILDREN_URL = '/api/family/children';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const FOREIGN_ORIGIN = 'https://evil.example.com';

type Setup = {
  family: TestFamily;
  admin: TestUser;
  manager: TestUser;
  adminCookie: string;
};

async function setup(ctx: TestApp): Promise<Setup> {
  const { family, admin } = await createFamily(ctx);
  const manager = await addMember(ctx, family, { displayName: 'Борис' });

  return { family, admin, manager, adminCookie: await sessionCookie(ctx, admin) };
}

function create(ctx: TestApp, payload: unknown, options: SendOptions = {}): Promise<TestResponse> {
  return send(ctx, 'POST', CHILDREN_URL, payload, options);
}

// Детские профили семьи — строки `profile` без аккаунта.
function childRows(ctx: TestApp, family: TestFamily) {
  return ctx.db
    .select()
    .from(profile)
    .where(and(eq(profile.familyId, family.id), isNull(profile.userId)));
}

async function childCount(ctx: TestApp, family: TestFamily): Promise<number> {
  const [row] = await ctx.db
    .select({ value: count() })
    .from(profile)
    .where(and(eq(profile.familyId, family.id), isNull(profile.userId)));

  return row?.value ?? -1;
}

async function fillChildren(ctx: TestApp, s: Setup, total: number): Promise<void> {
  for (let index = 0; index < total; index += 1) {
    await createChildProfile(ctx, s.family, s.manager, `Ребёнок ${String(index + 1)}`);
  }
}

// Недопустимые управляющие (FR-004, AC-3, D-23): детский профиль семьи, взрослый другой семьи,
// несуществующий UUID.
const INVALID_MANAGERS: {
  name: string;
  id: (ctx: TestApp, s: Setup) => Promise<string>;
}[] = [
  {
    name: 'детский профиль своей семьи',
    id: async (ctx, s) =>
      (await createChildProfile(ctx, s.family, s.manager, 'Уже ребёнок')).profileId,
  },
  {
    name: 'взрослый участник другой семьи',
    id: async (ctx) => (await createFamily(ctx)).admin.profileId,
  },
  { name: 'несуществующий UUID', id: () => Promise.resolve(UNKNOWN_ID) },
];

describe('F8 T021 CH-2 POST /api/family/children', () => {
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

  describe('создание (FR-001, FR-002, AC-1)', () => {
    it('T021 FR-001, AC-1: admin с управляющим member Б → 201 ChildProfile; ключи ровно id, displayName, manager', async () => {
      const s = await setup(ctx);

      const response = await create(
        ctx,
        { displayName: 'Маша', managerProfileId: s.manager.profileId },
        { cookie: s.adminCookie },
      );

      expect(response.statusCode).toBe(201);
      const body = response.json<ChildProfile>();
      expect(childProfileSchema.safeParse(body).success).toBe(true);
      expect(Object.keys(body).sort()).toEqual(['displayName', 'id', 'manager']);
      expect(body).toEqual({
        id: expect.any(String) as string,
        displayName: 'Маша',
        manager: { profileId: s.manager.profileId, displayName: 'Борис' },
      });
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('T021 FR-002, D-06, D-11: строка profile — user_id, language, avatar_url NULL; managed_by_profile_id — Б; family_id — семья актора', async () => {
      const s = await setup(ctx);

      const response = await create(
        ctx,
        { displayName: 'Маша', managerProfileId: s.manager.profileId },
        { cookie: s.adminCookie },
      );

      expect(response.statusCode).toBe(201);
      const { id } = response.json<ChildProfile>();
      const [row] = await ctx.db.select().from(profile).where(eq(profile.id, id));
      expect(row).toMatchObject({
        id,
        familyId: s.family.id,
        userId: null,
        managedByProfileId: s.manager.profileId,
        displayName: 'Маша',
        language: null,
        avatarUrl: null,
      });
      expect(await childCount(ctx, s.family)).toBe(1);
    });

    it('T021 AC-1, AC-15, FR-002: E-4 детский профиль не содержит; CH-1 содержит его с manager.profileId = Б', async () => {
      const s = await setup(ctx);

      const response = await create(
        ctx,
        { displayName: 'Маша', managerProfileId: s.manager.profileId },
        { cookie: s.adminCookie },
      );
      expect(response.statusCode).toBe(201);
      const { id } = response.json<ChildProfile>();

      const members = await listMembers(ctx, s.adminCookie);
      expect(members.statusCode).toBe(200);
      expect(members.body).not.toContain(id);
      expect(members.body).not.toContain('Маша');
      expect(members.json<{ members: unknown[] }>().members).toHaveLength(2);

      const list = await get(ctx, CHILDREN_URL, await sessionCookie(ctx, s.manager));
      expect(list.statusCode).toBe(200);
      expect(list.json<{ children: ChildProfile[] }>().children).toEqual([
        {
          id,
          displayName: 'Маша',
          manager: { profileId: s.manager.profileId, displayName: 'Борис' },
        },
      ]);
    });

    it('T021 FR-001, US1 сценарий 2: управляющий — сам admin → 201, managed_by_profile_id — admin', async () => {
      const s = await setup(ctx);

      const response = await create(
        ctx,
        { displayName: 'Петя', managerProfileId: s.admin.profileId },
        { cookie: s.adminCookie },
      );

      expect(response.statusCode).toBe(201);
      const body = response.json<ChildProfile>();
      expect(body.manager).toEqual({
        profileId: s.admin.profileId,
        displayName: s.admin.displayName,
      });
      const [row] = await ctx.db.select().from(profile).where(eq(profile.id, body.id));
      expect(row?.managedByProfileId).toBe(s.admin.profileId);
    });

    it('T021 FR-002: familyId, userId, language, avatarUrl в теле игнорируются — семья актора, поля NULL', async () => {
      const s = await setup(ctx);
      const foreign = await createFamily(ctx);

      const response = await create(
        ctx,
        {
          displayName: 'Маша',
          managerProfileId: s.manager.profileId,
          familyId: foreign.family.id,
          userId: foreign.admin.userId,
          language: 'en',
          avatarUrl: 'https://img.example.test/a.png',
        },
        { cookie: s.adminCookie },
      );

      expect(response.statusCode).toBe(201);
      const { id } = response.json<ChildProfile>();
      const [row] = await ctx.db.select().from(profile).where(eq(profile.id, id));
      expect(row).toMatchObject({
        familyId: s.family.id,
        userId: null,
        language: null,
        avatarUrl: null,
      });
      expect(await childCount(ctx, foreign.family)).toBe(0);
    });

    it('T021 Edge Cases: два детских профиля с одинаковым именем — оба 201, разные id', async () => {
      const s = await setup(ctx);
      const payload = { displayName: 'Маша', managerProfileId: s.manager.profileId };

      const first = await create(ctx, payload, { cookie: s.adminCookie });
      const second = await create(ctx, payload, { cookie: s.adminCookie });

      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);
      expect(first.json<ChildProfile>().id).not.toBe(second.json<ChildProfile>().id);
      expect(await childCount(ctx, s.family)).toBe(2);
    });

    it('T021 AC-18, FR-006: "Ма\\u202Eша" → 201, имя "Маша" в ответе и в БД', async () => {
      const s = await setup(ctx);

      const response = await create(
        ctx,
        { displayName: 'Ма\u202Eша', managerProfileId: s.manager.profileId },
        { cookie: s.adminCookie },
      );

      expect(response.statusCode).toBe(201);
      const body = response.json<ChildProfile>();
      expect(body.displayName).toBe('Маша');
      const [row] = await ctx.db.select().from(profile).where(eq(profile.id, body.id));
      expect(row?.displayName).toBe('Маша');
    });
  });

  describe('управляющий (FR-004, AC-3, D-23)', () => {
    it.each(INVALID_MANAGERS)(
      'T021 FR-004, AC-3: managerProfileId — $name → 404 NOT_FOUND, профиль не создан, БД без изменений',
      async ({ id }) => {
        const s = await setup(ctx);
        const managerProfileId = await id(ctx, s);
        const before = await dbSnapshot(ctx.db);

        const response = await create(
          ctx,
          { displayName: 'Маша', managerProfileId },
          { cookie: s.adminCookie },
        );

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'NOT_FOUND', message: 'NOT_FOUND' },
        });
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        // Контроль: роут есть, `404` — из-за управляющего, а не из-за адреса.
        const control = await create(
          ctx,
          { displayName: 'Маша', managerProfileId: s.manager.profileId },
          { cookie: s.adminCookie },
        );
        expect(control.statusCode).toBe(201);
      },
    );

    it('T021 R-6 шаг 1, D-23: профиль с user_id без строки member семьи (строка удалена напрямую) → 404, профиль не создан', async () => {
      const s = await setup(ctx);
      await ctx.db.delete(member).where(eq(member.userId, s.manager.userId));
      const before = await dbSnapshot(ctx.db);

      const response = await create(
        ctx,
        { displayName: 'Маша', managerProfileId: s.manager.profileId },
        { cookie: s.adminCookie },
      );

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await childRows(ctx, s.family)).toEqual([]);
      // Контроль: управляющий со строкой member — 201.
      const control = await create(
        ctx,
        { displayName: 'Маша', managerProfileId: s.admin.profileId },
        { cookie: s.adminCookie },
      );
      expect(control.statusCode).toBe(201);
    });
  });

  describe('валидация тела (FR-006, «Примеры ошибок валидации»)', () => {
    const MANAGER = '<manager>';
    const CASES: { name: string; body: Record<string, unknown>; fields: unknown[] }[] = [
      {
        name: '{ displayName: "  ", managerProfileId: <uuid> }',
        body: { displayName: '  ', managerProfileId: MANAGER },
        fields: [{ path: 'displayName', code: 'too_small' }],
      },
      {
        name: '{ displayName: <81 символ>, managerProfileId: <uuid> }',
        body: { displayName: 'Я'.repeat(81), managerProfileId: MANAGER },
        fields: [{ path: 'displayName', code: 'too_big' }],
      },
      {
        name: '{ displayName: "\\u200B\\u202E", managerProfileId: <uuid> }',
        body: { displayName: '\u200B\u202E', managerProfileId: MANAGER },
        fields: [{ path: 'displayName', code: 'too_small' }],
      },
      {
        name: '{ displayName: "Маша" }',
        body: { displayName: 'Маша' },
        fields: [{ path: 'managerProfileId', code: 'invalid_type' }],
      },
      {
        name: '{ displayName: "Маша", managerProfileId: "x" }',
        body: { displayName: 'Маша', managerProfileId: 'x' },
        fields: [{ path: 'managerProfileId', code: 'invalid_format' }],
      },
    ];

    it.each(CASES)(
      'T021 «Примеры ошибок валидации»: $name → 400 VALIDATION_ERROR ровно с указанными fields, строк нет',
      async ({ body, fields }) => {
        const s = await setup(ctx);
        const payload = Object.fromEntries(
          Object.entries(body).map(([key, value]) => [
            key,
            value === MANAGER ? s.manager.profileId : value,
          ]),
        );
        const before = await dbSnapshot(ctx.db);

        const response = await create(ctx, payload, { cookie: s.adminCookie });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<{ error: { fields?: unknown } }>().error.fields).toEqual(fields);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });

  describe('лимит 20 детских профилей (FR-005, AC-20, R-CHD-07)', () => {
    it(`T021 FR-005, AC-20: при ${String(CHILD_PROFILES_MAX)} детских профилях 21-й → 409 CHILD_PROFILE_LIMIT_REACHED, строк нет`, async () => {
      const s = await setup(ctx);
      await fillChildren(ctx, s, CHILD_PROFILES_MAX);
      const before = await dbSnapshot(ctx.db);

      const response = await create(
        ctx,
        { displayName: 'Двадцать первый', managerProfileId: s.manager.profileId },
        { cookie: s.adminCookie },
      );

      expectEnvelope(response, 409, 'CHILD_PROFILE_LIMIT_REACHED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await childCount(ctx, s.family)).toBe(CHILD_PROFILES_MAX);
    });

    it(`T021 FR-005: при ${String(CHILD_PROFILES_MAX - 1)} детских профилях 20-й → 201`, async () => {
      const s = await setup(ctx);
      await fillChildren(ctx, s, CHILD_PROFILES_MAX - 1);

      const response = await create(
        ctx,
        { displayName: 'Двадцатый', managerProfileId: s.manager.profileId },
        { cookie: s.adminCookie },
      );

      expect(response.statusCode).toBe(201);
      expect(await childCount(ctx, s.family)).toBe(CHILD_PROFILES_MAX);
    });

    it('T021 FR-005, «Уточнения» CH-2: лимит — на семью; 20 детских профилей другой семьи не мешают', async () => {
      const s = await setup(ctx);
      const other = await createFamily(ctx);
      for (let index = 0; index < CHILD_PROFILES_MAX; index += 1) {
        await createChildProfile(ctx, other.family, other.admin);
      }

      const response = await create(
        ctx,
        { displayName: 'Маша', managerProfileId: s.manager.profileId },
        { cookie: s.adminCookie },
      );

      expect(response.statusCode).toBe(201);
    });

    it.each(INVALID_MANAGERS)(
      'T021 «Порядок отказов» CH-2 (/speckit-analyze, U1): при 20 детских профилях и управляющем «$name» → 404, не 409',
      async ({ id }) => {
        const s = await setup(ctx);
        const managerProfileId = await id(ctx, s);
        const existing = await childCount(ctx, s.family);
        await fillChildren(ctx, s, CHILD_PROFILES_MAX - existing);
        const before = await dbSnapshot(ctx.db);

        const response = await create(
          ctx,
          { displayName: 'Маша', managerProfileId },
          { cookie: s.adminCookie },
        );

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        // Контроль: тот же запрос с допустимым управляющим упирается в лимит.
        const control = await create(
          ctx,
          { displayName: 'Маша', managerProfileId: s.manager.profileId },
          { cookie: s.adminCookie },
        );
        expectEnvelope(control, 409, 'CHILD_PROFILE_LIMIT_REACHED');
      },
    );
  });

  describe('порядок отказов до блокировки (FR-003, FR-036, FR-037, AC-2)', () => {
    it('T021 «Порядок отказов» CH-2: невалидное тело без сессии → 400, не 401', async () => {
      const before = await dbSnapshot(ctx.db);

      const response = await create(ctx, { displayName: '  ' });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T021 FR-037: валидное тело без сессии → 401 UNAUTHENTICATED, строк нет', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await create(ctx, {
        displayName: 'Маша',
        managerProfileId: s.manager.profileId,
      });

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it.each([
      ['себя', (s: Setup) => s.manager.profileId],
      ['admin', (s: Setup) => s.admin.profileId],
      ['несуществующий UUID', () => UNKNOWN_ID],
    ])(
      'T021 FR-003, AC-2, docs/permissions.md «Семья» (member × создать детский профиль ❌): member с управляющим «%s» → 403 FORBIDDEN, строк нет',
      async (_name, managerOf) => {
        const s = await setup(ctx);
        const memberCookie = await sessionCookie(ctx, s.manager);
        const before = await dbSnapshot(ctx.db);

        const response = await create(
          ctx,
          { displayName: 'Маша', managerProfileId: managerOf(s) },
          { cookie: memberCookie },
        );

        expectEnvelope(response, 403, 'FORBIDDEN');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
        });
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('T021 FR-036, N-SEC-13: без Origin и с чужим Origin → 403 ORIGIN_NOT_ALLOWED, строк нет; с Origin приложения → 201', async () => {
      const s = await setup(ctx);
      const payload = { displayName: 'Маша', managerProfileId: s.manager.profileId };
      const before = await dbSnapshot(ctx.db);

      for (const origin of [null, FOREIGN_ORIGIN]) {
        const response = await create(ctx, payload, { cookie: s.adminCookie, origin });

        expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await dbSnapshot(ctx.db), String(origin)).toEqual(before);
      }

      const allowed = await create(ctx, payload, { cookie: s.adminCookie });
      expect(allowed.statusCode).toBe(201);
    });
  });

  describe('одновременные запросы (FR-005, I-3, R-6)', () => {
    let gate: TxGate | undefined;

    afterEach(() => {
      gate?.restore();
      gate = undefined;
    });

    it('T021 FR-005, AC-20, I-3: два CH-2 при 19 детских профилях — первый держит блокировку семьи до COMMIT, второй ждёт; один 201, один 409, в семье 20', async () => {
      const s = await setup(ctx);
      await fillChildren(ctx, s, CHILD_PROFILES_MAX - 1);
      // Перед COMMIT первого CH-2: строка вставлена, блокировка семьи держится.
      gate = pauseTransaction(ctx.db, { at: 'commit', match: /^insert into "profile"/i });

      const first = create(
        ctx,
        { displayName: 'Первый', managerProfileId: s.manager.profileId },
        { cookie: s.adminCookie },
      );
      let second: Promise<TestResponse> | undefined;

      try {
        const reached = await Promise.race([
          gate.paused.then(() => 'paused' as const),
          first.then(() => 'finished' as const),
        ]);
        expect(reached, 'первый CH-2 не дошёл до COMMIT вставки').toBe('paused');

        second = create(
          ctx,
          { displayName: 'Второй', managerProfileId: s.manager.profileId },
          { cookie: s.adminCookie },
        );
        await waitUntilBlockedBy(ctx, await gate.client);
        gate.release();

        const [firstResponse, secondResponse] = await Promise.all([first, second]);

        expect(firstResponse.statusCode).toBe(201);
        expectEnvelope(secondResponse, 409, 'CHILD_PROFILE_LIMIT_REACHED');
        expect(await childCount(ctx, s.family)).toBe(CHILD_PROFILES_MAX);
        const names = (await childRows(ctx, s.family)).map((row) => row.displayName);
        expect(names).toContain('Первый');
        expect(names).not.toContain('Второй');
      } finally {
        gate.release();
        await Promise.allSettled([first, second]);
      }
    }, 15_000);
  });

  // R-6, F7 R-4 шаг 1: admin, снятый с роли или удалённый, пока CH-2 ждёт блокировку семьи, —
  // `403` или `401`, ничего не изменено. Второе соединение — отдельный клиент `pg` вне пула
  // приложения — держит `FOR NO KEY UPDATE` строки семьи, как T027 F7 (`last-admin.test.ts`).
  describe('актор перечитан под блокировкой семьи (R-6, reloadActor)', () => {
    const LOCK_CASES: {
      name: string;
      change: (holder: pg.Client, s: Setup) => Promise<unknown>;
      status: 401 | 403;
      code: 'UNAUTHENTICATED' | 'FORBIDDEN';
    }[] = [
      {
        name: 'удерживающая транзакция снимает роль admin с актора (E-11) → 403 FORBIDDEN',
        change: (holder, s) =>
          holder.query(
            `UPDATE member SET role = 'member' WHERE user_id = $1 AND organization_id = $2`,
            [s.admin.userId, s.family.id],
          ),
        status: 403,
        code: 'FORBIDDEN',
      },
      {
        name: 'удерживающая транзакция удаляет актора (E-12) → 401 UNAUTHENTICATED',
        change: (holder, s) => holder.query('DELETE FROM "user" WHERE id = $1', [s.admin.userId]),
        status: 401,
        code: 'UNAUTHENTICATED',
      },
    ];

    it.each(LOCK_CASES)(
      'T021 R-6, FR-003: CH-2 admin ждёт блокировку семьи, $name; строк нет, БД равна снимку после COMMIT',
      async ({ change, status, code }) => {
        const s = await setup(ctx);
        // Второй admin: семья не остаётся без admin после изменения удерживающей транзакции.
        await addMember(ctx, s.family, { role: 'admin' });
        const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });

        await holder.connect();
        try {
          await holder.query('BEGIN');
          await holder.query('SELECT id FROM organization WHERE id = $1 FOR NO KEY UPDATE', [
            s.family.id,
          ]);

          // Без `await`: запрос ждёт блокировку, которую держит `holder`.
          const pending = create(
            ctx,
            { displayName: 'Маша', managerProfileId: s.manager.profileId },
            { cookie: s.adminCookie },
          );
          // Отказ до ожидания не должен остаться необработанным, пока идёт опрос.
          pending.catch(() => undefined);

          await waitUntilBlockedBy(ctx, holder);
          await change(holder, s);
          await holder.query('COMMIT');

          const committed = await dbSnapshot(ctx.db);
          const response = await pending;

          expectEnvelope(response, status, code);
          expect(await dbSnapshot(ctx.db)).toEqual(committed);
          expect(await childRows(ctx, s.family)).toEqual([]);
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined);
          await holder.end();
        }
      },
      15_000,
    );
  });
});
