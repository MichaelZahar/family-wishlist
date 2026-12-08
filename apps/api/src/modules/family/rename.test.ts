import { familySchema, type ErrorEnvelope, type Family, type Me } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { organization, user } from '../../db/schema/index.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createInvitation,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestFamily,
} from '../../test/factories.js';
import { getMe, lookupInvitation, send, type SendOptions } from '../../test/family-requests.js';
import { expectEnvelope, rowCounts, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { sessionSettings, withSettingsProbe } from '../../test/settings-probe.js';

// T046 · E-13 `PATCH /api/family` — переименование семьи. Источник: specs/005-admin-panel/spec.md
// US6 (сценарии 1, 2), US4 сценарий 4, FR-028…FR-030, FR-032, FR-038, Edge Cases;
// contracts/api.md, «Общие правила» (`lock_timeout`), E-13 «Уточнения», «Примеры ошибок
// валидации»; research.md R-7, R-17; бриф AC-16, AC-17, AC-19; ревью плана S-4, S-6; находка I-1
// ревью безопасности T035 (`statement_timeout` после блокировки). Данные вымышленные (C14).

const FOREIGN_ORIGIN = 'https://evil.example.com';
const FAMILY_KEYS = Object.keys(familySchema.shape).sort();
const LOCK_TIMEOUT_MS = 5000;
const LOCK_SLACK_MS = 2000;

function rename(ctx: TestApp, payload: unknown, options: SendOptions = {}): Promise<TestResponse> {
  return send(ctx, 'PATCH', '/api/family', payload, options);
}

async function familyRow(ctx: TestApp, family: TestFamily) {
  const [row] = await ctx.db
    .select({ id: organization.id, name: organization.name, slug: organization.slug })
    .from(organization)
    .where(eq(organization.id, family.id));

  expect(row, 'строка семьи').toBeDefined();
  return row!;
}

function expectFamily(response: TestResponse, family: TestFamily, name: string): Family {
  expect(response.statusCode, response.body).toBe(200);
  expect(familySchema.safeParse(response.json<unknown>()).success).toBe(true);

  const body = response.json<Family>();

  // Строго `{ id, name }`: `slug`, поля брони, идентификаторы участников не возвращаются.
  expect(Object.keys(body).sort()).toEqual(FAMILY_KEYS);
  expect(body).toEqual({ id: family.id, name });

  return body;
}

function fieldsOf(response: TestResponse) {
  return response.json<ErrorEnvelope>().error.fields;
}

describe('T046 E-13 PATCH /api/family — переименование семьи', () => {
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

  async function adminFamily(familyName = 'Семья Прежняя') {
    const created = await createFamily(ctx, { familyName });

    return { ...created, cookie: await sessionCookie(ctx, created.admin) };
  }

  describe('успех (AC-16, FR-028, FR-030)', () => {
    it('T046 AC-16, US6 сценарий 1, FR-028: admin — { name: "  Новая семья  " } → 200 Family { id, name: "Новая семья" }; slug не изменён', async () => {
      const { family, cookie } = await adminFamily();
      const before = await familyRow(ctx, family);

      expectFamily(
        await rename(ctx, { name: '  Новая семья  ' }, { cookie }),
        family,
        'Новая семья',
      );

      expect(await familyRow(ctx, family)).toEqual({ ...before, name: 'Новая семья' });
    });

    it('T046 AC-16, FR-030: со следующего запроса E-2 member семьи и E-9 по токену действующего приглашения возвращают новое название', async () => {
      const { family, admin, cookie } = await adminFamily();
      const member = await addMember(ctx, family);
      const memberCookie = await sessionCookie(ctx, member);
      const invitation = await createInvitation(ctx, family, admin);

      expect((await getMe(ctx, memberCookie)).json<Me>().family.name).toBe('Семья Прежняя');
      expectFamily(await rename(ctx, { name: 'Семья Новая' }, { cookie }), family, 'Семья Новая');

      const me = await getMe(ctx, memberCookie);
      const lookup = await lookupInvitation(ctx, invitation.token);

      expect(me.statusCode).toBe(200);
      expect(me.json<Me>().family).toEqual({ id: family.id, name: 'Семья Новая' });
      expect(lookup.statusCode).toBe(200);
      expect(lookup.json<{ familyName: string }>().familyName).toBe('Семья Новая');
    });

    it('T046 AC-17, FR-028, Edge Cases: название из 80 символов принимается; 80 символов с пробелами по краям — принимается после обрезки', async () => {
      const { family, cookie } = await adminFamily();
      const exact = 'Я'.repeat(80);
      const padded = `   ${'Ю'.repeat(80)}   `;

      expectFamily(await rename(ctx, { name: exact }, { cookie }), family, exact);
      expectFamily(await rename(ctx, { name: padded }, { cookie }), family, 'Ю'.repeat(80));
      expect((await familyRow(ctx, family)).name).toBe('Ю'.repeat(80));
    });

    it('T046 Edge Cases, R-7: тот же name → 200, название прежнее', async () => {
      const { family, cookie } = await adminFamily();

      expectFamily(
        await rename(ctx, { name: 'Семья Прежняя' }, { cookie }),
        family,
        'Семья Прежняя',
      );
      expect((await familyRow(ctx, family)).name).toBe('Семья Прежняя');
    });

    it('T046 AC-19, Q-F7-1, US4 сценарий 4, I-6: { name, familyId: <семья Б> } от admin семьи А → 200, переименована только семья А, строка семьи Б без изменений', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const cookie = await sessionCookie(ctx, a.admin);
      const rowB = await familyRow(ctx, b.family);

      const response = await rename(
        ctx,
        { name: 'А2', familyId: b.family.id, id: b.family.id, organizationId: b.family.id },
        { cookie },
      );

      expectFamily(response, a.family, 'А2');
      expect((await familyRow(ctx, a.family)).name).toBe('А2');
      expect(await familyRow(ctx, b.family)).toEqual(rowB);
    });

    it('T046 FR-038 F1, contracts/api.md F1 «Общие правила»: ответ E-13 с Cache-Control: no-store', async () => {
      const { family, cookie } = await adminFamily();

      const response = await rename(ctx, { name: 'Семья Новая' }, { cookie });

      expectFamily(response, family, 'Семья Новая');
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  describe('валидация (AC-17, FR-029, R-17)', () => {
    it.each([
      ['81 символ после обрезки', 'too_big', { name: `  ${'Я'.repeat(81)}  ` }],
      ['пустая строка', 'too_small', { name: '' }],
      ['только пробелы', 'too_small', { name: '   ' }],
      ['без name', 'invalid_type', {}],
      ['управляющий символ U+0000', 'invalid_format', { name: 'a\u0000b' }],
      ['табуляция внутри', 'invalid_format', { name: 'Семья\tНовая' }],
      ['U+007F', 'invalid_format', { name: 'a\u007Fb' }],
    ] as const)(
      'T046 AC-17, FR-029, SC-007: %s → 400 VALIDATION_ERROR, fields [{ name, %s }]; название не изменено',
      async (_title, code, payload) => {
        const { family, cookie } = await adminFamily();
        const before = await dbSnapshot(ctx.db);

        const response = await rename(ctx, payload, { cookie });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(fieldsOf(response)).toEqual([{ path: 'name', code }]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect((await familyRow(ctx, family)).name).toBe('Семья Прежняя');
      },
    );

    it('T046 R-17, S-4: E-1 с familyName "a\\u0000b" → 400, fields [{ familyName, invalid_format }]; аккаунт и семья не созданы', async () => {
      const before = await rowCounts(ctx.db);

      const response = await send(ctx, 'POST', '/api/register', {
        email: 'rename-register@example.test',
        password: 'register-password-01',
        displayName: 'Анна',
        familyName: 'a\u0000b',
        language: 'ru',
      });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldsOf(response)).toEqual([{ path: 'familyName', code: 'invalid_format' }]);
      expect(await rowCounts(ctx.db)).toEqual(before);
      expect(
        await ctx.db.select().from(user).where(eq(user.email, 'rename-register@example.test')),
      ).toEqual([]);
    });
  });

  describe('отказы (FR-032, FR-038)', () => {
    it('T046 FR-032, permissions «Переименовать семью» — member ❌: 403 FORBIDDEN, БД без изменений', async () => {
      const { family } = await adminFamily();
      const member = await addMember(ctx, family);
      const memberCookie = await sessionCookie(ctx, member);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(
        await rename(ctx, { name: 'Семья Member' }, { cookie: memberCookie }),
        403,
        'FORBIDDEN',
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T046 FR-017 F1: без сессии → 401 UNAUTHENTICATED, название не изменено', async () => {
      const { family } = await adminFamily();
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await rename(ctx, { name: 'Семья Гость' }), 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect((await familyRow(ctx, family)).name).toBe('Семья Прежняя');
    });

    it('T046 contracts/api.md «Общие правила», порядок отказов: невалидное тело без сессии → 400, не 401', async () => {
      await adminFamily();

      const response = await rename(ctx, { name: '   ' });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldsOf(response)).toEqual([{ path: 'name', code: 'too_small' }]);
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ] as const)(
      'T046 FR-038: %s → 403 ORIGIN_NOT_ALLOWED, БД без изменений; с Origin приложения → 200',
      async (_title, origin) => {
        const { family, cookie } = await adminFamily();
        const before = await dbSnapshot(ctx.db);

        const response = await rename(ctx, { name: 'Семья Чужая' }, { cookie, origin });

        expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        // Рядом — тот же запрос с Origin приложения: отказ дан проверкой Origin, а не роутом.
        expectFamily(await rename(ctx, { name: 'Семья Чужая' }, { cookie }), family, 'Семья Чужая');
      },
    );
  });

  // Находка I-1 ревью безопасности T035; research.md R-7: E-13 — транзакция с теми же пределами,
  // что R-4. После `UPDATE` (неявная блокировка семьи) `statement_timeout` возвращён к значению
  // соединения, `lock_timeout` остаётся 5 с.
  it('T046 T035 I-1, R-7, S-6: внутри транзакции E-13 после блокировки семьи statement_timeout равен значению до транзакции, lock_timeout = 5s', async () => {
    const { family, cookie } = await adminFamily();
    const outside = await sessionSettings(ctx.db);

    expect(outside.statementTimeout).not.toBe('5500ms');

    const { result, settings } = await withSettingsProbe(ctx.db, 'organization', 'UPDATE', () =>
      rename(ctx, { name: 'Семья Проба' }, { cookie }),
    );

    expectFamily(result, family, 'Семья Проба');
    expect(settings.length).toBeGreaterThan(0);
    for (const row of settings) {
      expect(row).toEqual({ statementTimeout: outside.statementTimeout, lockTimeout: '5s' });
    }
  });
});

// R-7, S-6: ожидание блокировки семьи дольше 5 с → 500 INTERNAL_ERROR, ничего не изменено; в
// журнале — только тип и код 55P03 или 57014 (R-13).
describe('T046 R-7, S-6: lock_timeout E-13', () => {
  let ctx: TestApp;
  const chunks: string[] = [];

  beforeAll(async () => {
    ctx = await createTestApp({
      logger: {
        ...buildLoggerOptions(),
        level: 'trace',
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

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('T046 R-7, S-6: второе соединение держит FOR NO KEY UPDATE семьи дольше 5 с — E-13 → 500 INTERNAL_ERROR через 5…7 с, название не изменено, в журнале 55P03 или 57014 без SQL; после ROLLBACK E-13 → 200', async () => {
    const { family, admin } = await createFamily(ctx, { familyName: 'Семья Прежняя' });
    const cookie = await sessionCookie(ctx, admin);
    const before = await dbSnapshot(ctx.db);
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });

    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM organization WHERE id = $1 FOR NO KEY UPDATE', [
        family.id,
      ]);

      const started = performance.now();
      const response = await rename(ctx, { name: 'Семья Ждущая' }, { cookie });
      const elapsed = performance.now() - started;

      expectEnvelope(response, 500, 'INTERNAL_ERROR');
      expect(elapsed).toBeGreaterThanOrEqual(LOCK_TIMEOUT_MS - 100);
      expect(elapsed).toBeLessThanOrEqual(LOCK_TIMEOUT_MS + LOCK_SLACK_MS);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }

    const output = chunks.join('');

    expect(output).toMatch(/55P03|57014/);
    expect(output.toLowerCase()).not.toContain('update "organization"');
    expect(output.toLowerCase()).not.toContain('lock_timeout');
    expect(output).not.toContain('"params"');
    expect(output).not.toContain('"query"');
    expect(output).not.toContain('Семья Ждущая');
    expect(output).not.toContain(admin.email);

    const retry = await rename(ctx, { name: 'Семья Новая' }, { cookie });

    expect(retry.statusCode).toBe(200);
    expect((await familyRow(ctx, family)).name).toBe('Семья Новая');
  }, 20_000);
});

// Находка S-1 финального ревью безопасности T062: роль актора читается на каждом запросе
// (FR-003, FR-012), и для E-13, как для E-11 и E-12, актор перечитывается под блокировкой семьи
// (data-model.md I-2, расширение на E-13 по решению оркестратора). Детерминированно, как T027 R-4,
// S-3 в `last-admin.test.ts`: второе соединение держит `FOR NO KEY UPDATE` семьи, E-13 admin В
// ждёт блокировку, удерживающая транзакция снимает роль с В или удаляет В и фиксируется.
const LOCK_WAIT_LIMIT_MS = 2000;
const LOCK_POLL_MS = 20;

// Запрос приложения ждёт блокировку, которую держит `holder`. Опрос — через пул приложения:
// внутри транзакции `holder` `pg_stat_activity` читается из снимка.
async function waitUntilBlockedBy(ctx: TestApp, holder: pg.Client): Promise<void> {
  const { rows: pids } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  const holderPid = pids[0]?.pid;
  const started = performance.now();

  for (;;) {
    const { rows } = await ctx.db.$client.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database()
          AND state = 'active'
          AND wait_event_type = 'Lock'
          AND $1::int = ANY (pg_blocking_pids(pid))`,
      [holderPid],
    );

    if ((rows[0]?.waiting ?? 0) > 0) return;
    if (performance.now() - started > LOCK_WAIT_LIMIT_MS) {
      throw new Error(`Запрос не ждёт блокировку семьи ${LOCK_WAIT_LIMIT_MS} мс`);
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
}

type HolderChange = (holder: pg.Client, userId: string, familyId: string) => Promise<unknown>;

const S1_CASES: {
  name: string;
  change: HolderChange;
  status: 401 | 403;
  code: 'UNAUTHENTICATED' | 'FORBIDDEN';
}[] = [
  {
    name: 'удерживающая транзакция снимает роль admin с В → 403 FORBIDDEN',
    change: (holder, userId, familyId) =>
      holder.query(
        `UPDATE member SET role = 'member' WHERE user_id = $1 AND organization_id = $2`,
        [userId, familyId],
      ),
    status: 403,
    code: 'FORBIDDEN',
  },
  {
    name: 'удерживающая транзакция удаляет В → 401 UNAUTHENTICATED',
    change: (holder, userId) => holder.query('DELETE FROM "user" WHERE id = $1', [userId]),
    status: 401,
    code: 'UNAUTHENTICATED',
  },
];

describe('T062 S-1, FR-003, FR-012, I-2: E-13 перечитывает актора под блокировкой семьи', () => {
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

  it.each(S1_CASES)(
    'T062 S-1, FR-003, FR-012, I-2: E-13 admin В ждёт блокировку семьи, $name; название не изменено, БД равна снимку после COMMIT',
    async ({ change, status, code }) => {
      const { family } = await createFamily(ctx, { familyName: 'Семья Прежняя' });
      const b = await addMember(ctx, family, { role: 'admin' });
      const bCookie = await sessionCookie(ctx, b);
      const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });

      await holder.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT id FROM organization WHERE id = $1 FOR NO KEY UPDATE', [
          family.id,
        ]);

        // Без `await`: запрос ждёт блокировку, которую держит `holder`.
        const pending = rename(ctx, { name: 'Семья Бывшего' }, { cookie: bCookie });
        // Отказ до ожидания не должен остаться необработанным, пока идёт опрос.
        pending.catch(() => undefined);

        await waitUntilBlockedBy(ctx, holder);
        await change(holder, b.userId, family.id);
        await holder.query('COMMIT');

        const committed = await dbSnapshot(ctx.db);
        const response = await pending;

        expectEnvelope(response, status, code);
        expect(await dbSnapshot(ctx.db)).toEqual(committed);
        expect((await familyRow(ctx, family)).name).toBe('Семья Прежняя');
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        await holder.end();
      }
    },
    15_000,
  );
});
