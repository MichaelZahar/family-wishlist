import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildLoggerOptions } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import {
  adminProfileIds,
  changeRole,
  getMe,
  listMembers,
  removeMember,
  roleOf,
} from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { sessionSettings, withSettingsProbe } from '../../test/settings-probe.js';

// T027 · D-19 «в семье ≥ 1 admin» для E-11 и E-12. Источник: specs/005-admin-panel/spec.md US3
// (сценарии 1, 2, 4, 5), FR-005…FR-007, Edge Cases; contracts/api.md, «Общие правила» (порядок
// отказов, `lock_timeout`), «Уточнения» (коды второго ответа гонки); research.md R-4 (S-3, S-6);
// data-model.md I-1, I-2; бриф AC-4, AC-5, AC-6. Данные вымышленные (C14).
//
// Детерминированный тест блокировки (R-4, S-3): второе соединение держит `FOR NO KEY UPDATE`,
// исходы — таблица R-4. Пишется после T029 и подтверждается временной поломкой `backend-dev`
// (P-10): без `.for('no key update')` ожидание не наступает; перечитывание актора до блокировки
// даёт `409` вместо `401`/`403`.

const RACE_REPEATS = 20;
const RACE_TIMEOUT_MS = 180_000;
const LOCK_TIMEOUT_MS = 5000;
const LOCK_SLACK_MS = 2000;

type Pair = { family: TestFamily; a: TestUser; b: TestUser; aCookie: string; bCookie: string };

type Who = 'a' | 'b';
type Action =
  { kind: 'role'; actor: Who; target: Who } | { kind: 'remove'; actor: Who; target: Who };

function sendAction(ctx: TestApp, pair: Pair, action: Action): Promise<TestResponse> {
  const cookie = action.actor === 'a' ? pair.aCookie : pair.bCookie;
  const target = pair[action.target].profileId;

  return action.kind === 'role'
    ? changeRole(ctx, target, { role: 'member' }, { cookie })
    : removeMember(ctx, target, { cookie });
}

function isSuccess(response: TestResponse): boolean {
  return response.statusCode === 200 || response.statusCode === 204;
}

async function twoAdmins(ctx: TestApp): Promise<Pair> {
  const { family, admin: a } = await createFamily(ctx);
  const b = await addMember(ctx, family, { role: 'admin' });

  return {
    family,
    a,
    b,
    aCookie: await sessionCookie(ctx, a),
    bCookie: await sessionCookie(ctx, b),
  };
}

// Итог одного действия, выполненного без гонки: роль A и B после него (`null` — удалён).
function effectOf(action: Action): Record<Who, 'admin' | 'member' | null> {
  const result: Record<Who, 'admin' | 'member' | null> = { a: 'admin', b: 'admin' };

  result[action.target] = action.kind === 'role' ? 'member' : null;
  return result;
}

const E11 = (actor: Who, target: Who): Action => ({ kind: 'role', actor, target });
const E12 = (actor: Who, target: Who): Action => ({ kind: 'remove', actor, target });

const LOSER_ERROR = { 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 409: 'LAST_ADMIN' } as const;
type LoserCode = keyof typeof LOSER_ERROR;

// contracts/api.md, «Уточнения»: ожидаемый код второго ответа по тому, какое действие выполнено
// первым. `401` — актор проигравшего удалён, `403` — снят с роли, `409` — остался admin.
const RACES: {
  name: string;
  first: Action;
  second: Action;
  // Код отказа второго, если выполнено first / second.
  loserCode: [LoserCode, LoserCode];
}[] = [
  {
    name: 'E-11 А→В × E-11 В→А',
    first: E11('a', 'b'),
    second: E11('b', 'a'),
    loserCode: [403, 403],
  },
  {
    name: 'E-12 А→В × E-12 В→А',
    first: E12('a', 'b'),
    second: E12('b', 'a'),
    loserCode: [401, 401],
  },
  {
    name: 'E-11 А→В × E-12 В→А',
    first: E11('a', 'b'),
    second: E12('b', 'a'),
    loserCode: [403, 401],
  },
  {
    name: 'E-12 А→В × E-11 В→А',
    first: E12('a', 'b'),
    second: E11('b', 'a'),
    loserCode: [401, 403],
  },
  {
    name: 'E-11 А→себя × E-11 В→себя',
    first: E11('a', 'a'),
    second: E11('b', 'b'),
    loserCode: [409, 409],
  },
  {
    name: 'E-12 А→себя × E-12 В→себя',
    first: E12('a', 'a'),
    second: E12('b', 'b'),
    loserCode: [409, 409],
  },
];

describe('T027 D-19: последний admin (E-11, E-12)', () => {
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

  describe('единственный admin (US3 сценарии 1, 2)', () => {
    it('T027 AC-4, FR-006, US3 сценарий 1: единственный admin снимает роль с себя → 409 LAST_ADMIN, БД без изменений', async () => {
      const { family, admin } = await createFamily(ctx);
      await addMember(ctx, family);
      const cookie = await sessionCookie(ctx, admin);
      const before = await dbSnapshot(ctx.db);

      const response = await changeRole(ctx, admin.profileId, { role: 'member' }, { cookie });

      expectEnvelope(response, 409, 'LAST_ADMIN');
      expect(response.json<{ error: Record<string, unknown> }>().error).not.toHaveProperty(
        'fields',
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await roleOf(ctx, admin)).toBe('admin');
    });

    it('T027 AC-5, FR-006, US3 сценарий 2: единственный admin удаляет себя → 409 LAST_ADMIN; аккаунт, сессия и участие на месте, следующий запрос → 200', async () => {
      const { family, admin } = await createFamily(ctx);
      await addMember(ctx, family);
      const cookie = await sessionCookie(ctx, admin);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await removeMember(ctx, admin.profileId, { cookie }), 409, 'LAST_ADMIN');

      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect((await getMe(ctx, cookie)).statusCode).toBe(200);
      expect(await adminProfileIds(ctx, family)).toEqual([admin.profileId]);
    });

    it('T027 Edge Cases, contracts/api.md E-11 «Уточнения»: единственный admin назначает себе admin (повтор роли) → 200 без проверки D-19', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const before = await dbSnapshot(ctx.db);

      const response = await changeRole(ctx, admin.profileId, { role: 'admin' }, { cookie });

      expect(response.statusCode).toBe(200);
      expect(response.json<{ role: string }>().role).toBe('admin');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await adminProfileIds(ctx, family)).toEqual([admin.profileId]);
    });

    it('T027 Edge Cases «устаревший интерфейс»: А удаляет второго admin, затем удаляет себя → 409 LAST_ADMIN', async () => {
      const { family, admin } = await createFamily(ctx);
      const second = await addMember(ctx, family, { role: 'admin' });
      const cookie = await sessionCookie(ctx, admin);

      expect((await removeMember(ctx, second.profileId, { cookie })).statusCode).toBe(204);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await removeMember(ctx, admin.profileId, { cookie }), 409, 'LAST_ADMIN');
      expectEnvelope(
        await changeRole(ctx, admin.profileId, { role: 'member' }, { cookie }),
        409,
        'LAST_ADMIN',
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect((await listMembers(ctx, cookie)).statusCode).toBe(200);
    });
  });

  describe('гонки двух admin (FR-007, AC-6, US3 сценарии 4, 5)', () => {
    it.each(RACES)(
      `T027 FR-007, AC-6, I-1: $name — ${RACE_REPEATS} повторов: ровно один успех, код второго по contracts/api.md «Уточнения», в семье ровно один admin`,
      async ({ first, second, loserCode }) => {
        // Пул тестовой БД даёт не меньше двух соединений: иначе гонка не воспроизводится.
        expect(ctx.db.$client.options.max).toBeGreaterThanOrEqual(2);

        for (let repeat = 0; repeat < RACE_REPEATS; repeat += 1) {
          const pair = await twoAdmins(ctx);
          const responses = await Promise.all([
            sendAction(ctx, pair, first),
            sendAction(ctx, pair, second),
          ]);
          const label = `повтор ${repeat + 1}: ${responses.map((r) => r.statusCode).join(', ')}`;
          const winners = responses.filter(isSuccess);

          expect(winners, label).toHaveLength(1);

          const winnerIndex = isSuccess(responses[0]) ? 0 : 1;
          const loser = responses[1 - winnerIndex]!;
          const code = loserCode[winnerIndex];

          expect(responses[winnerIndex].statusCode, label).toBe(
            (winnerIndex === 0 ? first : second).kind === 'role' ? 200 : 204,
          );
          expectEnvelope(loser, code, LOSER_ERROR[code]);

          // I-1: в семье ровно один admin.
          expect(await adminProfileIds(ctx, pair.family), label).toHaveLength(1);

          // R-4, шаг 1: проигравший ничего не изменил — состояние равно итогу одного победителя.
          const expected = effectOf(winnerIndex === 0 ? first : second);
          expect({ a: await roleOf(ctx, pair.a), b: await roleOf(ctx, pair.b) }, label).toEqual(
            expected,
          );
        }
      },
      RACE_TIMEOUT_MS,
    );
  });
});

// R-4, S-3: изменение семьи, зафиксированное во время ожидания блокировки, определяет ответ.
// Второе соединение — отдельный клиент `pg` вне пула приложения.
const LOCK_WAIT_LIMIT_MS = 2000;
const LOCK_POLL_MS = 20;

type HolderChange = (holder: pg.Client, pair: Pair) => Promise<unknown>;

const demote =
  (who: Who): HolderChange =>
  (holder, pair) =>
    holder.query(`UPDATE member SET role = 'member' WHERE user_id = $1 AND organization_id = $2`, [
      pair[who].userId,
      pair.family.id,
    ]);

const deleteUser =
  (who: Who): HolderChange =>
  (holder, pair) =>
    holder.query('DELETE FROM "user" WHERE id = $1', [pair[who].userId]);

// Запрос приложения ждёт блокировку, которую держит `holder`: `pg_blocking_pids` ожидающего
// содержит процесс `holder`. Опрос — через пул приложения, не через `holder`: внутри транзакции
// `pg_stat_activity` читается из снимка, взятого первым обращением. Предел — 2 с.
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

const LOCK_CASES: {
  name: string;
  action: Action;
  change: HolderChange;
  status: LoserCode | 404;
  code: 'FORBIDDEN' | 'UNAUTHENTICATED' | 'NOT_FOUND' | 'LAST_ADMIN';
}[] = [
  {
    name: 'E-11 А→В { role: member }, удерживающая транзакция снимает роль с А → 403 FORBIDDEN (шаг 1)',
    action: E11('a', 'b'),
    change: demote('a'),
    status: 403,
    code: 'FORBIDDEN',
  },
  {
    name: 'E-11 А→В { role: member }, удерживающая транзакция удаляет А → 401 UNAUTHENTICATED (шаг 1)',
    action: E11('a', 'b'),
    change: deleteUser('a'),
    status: 401,
    code: 'UNAUTHENTICATED',
  },
  {
    name: 'E-11 А→В { role: member }, удерживающая транзакция удаляет В → 404 NOT_FOUND (шаг 2)',
    action: E11('a', 'b'),
    change: deleteUser('b'),
    status: 404,
    code: 'NOT_FOUND',
  },
  {
    name: 'E-11 А→А { role: member }, удерживающая транзакция снимает роль с В → 409 LAST_ADMIN (шаг 4)',
    action: E11('a', 'a'),
    change: demote('b'),
    status: 409,
    code: 'LAST_ADMIN',
  },
  {
    name: 'E-12 А→В, удерживающая транзакция снимает роль с А → 403 FORBIDDEN (шаг 1)',
    action: E12('a', 'b'),
    change: demote('a'),
    status: 403,
    code: 'FORBIDDEN',
  },
];

describe('T027 R-4, S-3: изменение во время ожидания блокировки семьи', () => {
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

  it.each(LOCK_CASES)(
    'T027 R-4, S-3, FR-007: $name; БД равна снимку после COMMIT',
    async ({ action, change, status, code }) => {
      const pair = await twoAdmins(ctx);
      const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });

      await holder.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT id FROM organization WHERE id = $1 FOR NO KEY UPDATE', [
          pair.family.id,
        ]);

        // Без `await`: запрос ждёт блокировку, которую держит `holder`.
        const pending = sendAction(ctx, pair, action);
        // Отказ до ожидания не должен остаться необработанным, пока идёт опрос.
        pending.catch(() => undefined);

        await waitUntilBlockedBy(ctx, holder);
        await change(holder, pair);
        await holder.query('COMMIT');

        const committed = await dbSnapshot(ctx.db);
        const response = await pending;

        expectEnvelope(response, status, code);
        // R-4, шаг 1: ожидавший запрос ничего не изменил.
        expect(await dbSnapshot(ctx.db)).toEqual(committed);
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        await holder.end();
      }
    },
    15_000,
  );
});

// R-4, S-6: `SET LOCAL lock_timeout = '5s'` — ожидание блокировки семьи дольше 5 с → 500
// INTERNAL_ERROR, ничего не изменено; в журнале — только тип и код 55P03 (R-13).
describe('T027 R-4, S-6: lock_timeout E-11, E-12', () => {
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

  async function timed(request: Promise<TestResponse>) {
    const started = performance.now();
    const response = await request;

    return { response, elapsed: performance.now() - started };
  }

  it('T027 R-4, S-6: второе соединение держит блокировку семьи дольше 5 с — E-11 и E-12 → 500 INTERNAL_ERROR через 5…7 с, БД без изменений, в журнале 55P03 без SQL; после ROLLBACK E-11 → 200', async () => {
    const { family, a: admin, aCookie, b } = await twoAdmins(ctx);
    const target = await addMember(ctx, family);
    const before = await dbSnapshot(ctx.db);
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });

    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM organization WHERE id = $1 FOR NO KEY UPDATE', [
        family.id,
      ]);

      const [role, removal] = await Promise.all([
        timed(changeRole(ctx, b.profileId, { role: 'member' }, { cookie: aCookie })),
        timed(removeMember(ctx, target.profileId, { cookie: aCookie })),
      ]);

      for (const { response, elapsed } of [role, removal]) {
        expectEnvelope(response, 500, 'INTERNAL_ERROR');
        expect(elapsed).toBeGreaterThanOrEqual(LOCK_TIMEOUT_MS - 100);
        expect(elapsed).toBeLessThanOrEqual(LOCK_TIMEOUT_MS + LOCK_SLACK_MS);
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }

    const output = chunks.join('');

    expect(output).toContain('55P03');
    expect(output.toLowerCase()).not.toContain('for no key update');
    expect(output.toLowerCase()).not.toContain('lock_timeout');
    expect(output).not.toContain('"params"');
    expect(output).not.toContain('"query"');
    expect(output).not.toContain(family.id);
    expect(output).not.toContain(admin.email);

    const retry = await changeRole(ctx, b.profileId, { role: 'member' }, { cookie: aCookie });

    expect(retry.statusCode).toBe(200);
  }, 20_000);
});

// Находка I-1 ревью безопасности T035 (R-4, S-6; уточнение реализации 2026-12-08): после
// блокировки семьи `SET LOCAL statement_timeout = DEFAULT` возвращает предел запроса к значению
// соединения — долгий каскад E-12 не обрывается; `lock_timeout` 5 с действует до конца транзакции.
// Проба — триггер на таблице, которую пишет шаг 5 R-4 (`test/settings-probe.ts`). Реализация есть:
// падение подтверждается временной поломкой `backend-dev` (P-10) — удалить
// `SET LOCAL statement_timeout = DEFAULT` в `lockFamily` (`lock-limits.ts`).
describe('T027 T035 I-1, R-4: настройки транзакции E-11, E-12 после блокировки семьи', () => {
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

  it('T027 T035 I-1, R-4: E-11 — при записи роли statement_timeout равен значению до транзакции, lock_timeout = 5s', async () => {
    const { b, aCookie } = await twoAdmins(ctx);
    const outside = await sessionSettings(ctx.db);

    expect(outside.statementTimeout).not.toBe('5500ms');

    const { result, settings } = await withSettingsProbe(ctx.db, 'member', 'UPDATE', () =>
      changeRole(ctx, b.profileId, { role: 'member' }, { cookie: aCookie }),
    );

    expect(result.statusCode, result.body).toBe(200);
    expect(settings.length).toBeGreaterThan(0);
    for (const row of settings) {
      expect(row).toEqual({ statementTimeout: outside.statementTimeout, lockTimeout: '5s' });
    }
  });

  it('T027 T035 I-1, R-4: E-12 — при удалении аккаунта statement_timeout равен значению до транзакции, lock_timeout = 5s', async () => {
    const { family, aCookie } = await twoAdmins(ctx);
    const target = await addMember(ctx, family);
    const outside = await sessionSettings(ctx.db);

    expect(outside.statementTimeout).not.toBe('5500ms');

    const { result, settings } = await withSettingsProbe(ctx.db, 'user', 'DELETE', () =>
      removeMember(ctx, target.profileId, { cookie: aCookie }),
    );

    expect(result.statusCode, result.body).toBe(204);
    expect(settings.length).toBeGreaterThan(0);
    for (const row of settings) {
      expect(row).toEqual({ statementTimeout: outside.statementTimeout, lockTimeout: '5s' });
    }
  });
});
