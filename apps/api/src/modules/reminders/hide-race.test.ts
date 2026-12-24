import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { LOCK_STATEMENT_TIMEOUT, LOCK_TIMEOUT } from '../../db/lock-limits.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  resetDb,
  sessionCookie,
  type TestEvent,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { removeMember, send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import {
  createOpenedEvent,
  hiddenKeys,
  hide,
  remindersAt,
  shown,
} from '../../test/reminder-requests.js';
import { sessionSettings, withSettingsProbe } from '../../test/settings-probe.js';
import { pauseTransaction, type TxGate, waitForLockWaitOrSettle } from '../../test/tx-gate.js';

// F15 T045, гонки RM-2 с удалением события (EV-5), получателя и владельца (E-12) и предел ожидания.
// Источник: specs/008-event-reminders/tasks.md T045; spec.md FR-024, FR-027; research.md R-5, R-13;
// contracts/api.md, «Уточнения»; находка S-2; P-23. RM-2 держит `FOR KEY SHARE` события и профиля
// получателя: удаление ждёт COMMIT и каскадом убирает строку, либо RM-2 ждёт удаление и отвечает 404.
// Ошибки внешнего ключа (500) нет. EV-5 — один запрос без транзакции: в обратном порядке его держит
// отдельный клиент `pg`.

// EV-4 отклоняет прошедшие даты по часам сервера (D-16).
const TODAY = '2099-03-05';
const EVENT_DATE = '2099-03-19';
const MOVED_DATE = '2099-03-17';
const HIDE_INSERT = /^insert into "hidden_reminder"/i;
const LOCK_NOT_AVAILABLE = '55P03';
const LOCK_SLACK_MS = 2000;
const TEST_TIMEOUT = 15_000;

type Setup = {
  family: TestFamily;
  owner: TestUser;
  recipient: TestUser;
  event: TestEvent;
  cookies: { admin: string; owner: string; recipient: string };
};

describe('F15 T045 RM-2: гонки и предел ожидания (S-2, R-5)', () => {
  let ctx: TestApp;
  let gate: TxGate | undefined;
  let holder: pg.Client;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await holder.connect();
  });

  afterEach(async () => {
    gate?.restore();
    gate = undefined;
    // Незавершённая транзакция держателя откатывается вместе с соединением.
    await holder.end();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);
    const { event } = await createOpenedEvent(ctx, {
      family,
      ownerProfileId: owner.profileId,
      recipients: [recipient],
      date: EVENT_DATE,
    });

    return {
      family,
      owner,
      recipient,
      event,
      cookies: {
        admin: await sessionCookie(ctx, admin),
        owner: await sessionCookie(ctx, owner),
        recipient: await sessionCookie(ctx, recipient),
      },
    };
  }

  function hideShown({ event, cookies }: Setup): Promise<TestResponse> {
    return hide(ctx, event.id, shown(TODAY, EVENT_DATE), { cookie: cookies.recipient });
  }

  function moveEvent({ event, cookies }: Setup): Promise<TestResponse> {
    const { type, title, yearly } = event;

    return send(
      ctx,
      'PUT',
      `/api/events/${event.id}`,
      { type, title, yearly, date: MOVED_DATE },
      { cookie: cookies.owner },
    );
  }

  // Удаления, от которых зависит вставляемая строка (R-5).
  const DELETIONS = {
    'EV-5 события': (s: Setup) =>
      send(ctx, 'DELETE', `/api/events/${s.event.id}`, undefined, { cookie: s.cookies.owner }),
    'E-12 получателя': (s: Setup) =>
      removeMember(ctx, s.recipient.profileId, { cookie: s.cookies.admin }),
    'E-12 владельца': (s: Setup) =>
      removeMember(ctx, s.owner.profileId, { cookie: s.cookies.admin }),
  };

  // Запрос останавливается в точке `gate` раньше ответа.
  async function expectPaused(current: TxGate, pending: Promise<TestResponse>): Promise<void> {
    const reached = await Promise.race([
      current.paused.then(() => 'paused' as const),
      pending.then((response) => response.statusCode),
    ]);
    expect(reached, 'транзакция не дошла до точки паузы').toBe('paused');
  }

  it.each(['EV-5 события', 'E-12 получателя', 'E-12 владельца'] as const)(
    'F15 T045 S-2, R-5, FR-024: RM-2 перед вставкой держит блокировку → %s ждёт; после COMMIT — 204 и 204, каскад удалил строку',
    async (name) => {
      const s = await setup();
      gate = pauseTransaction(ctx.db, { at: 'first-query', match: HIDE_INSERT });

      const hiding = hideShown(s);
      let deletion: Promise<TestResponse> | undefined;
      try {
        await expectPaused(gate, hiding);

        deletion = DELETIONS[name](s);
        await waitUntilBlockedBy(ctx, await gate.client);
        gate.release();

        const [hidden, deleted] = await Promise.all([hiding, deletion]);
        expect(hidden.statusCode, hidden.body).toBe(204);
        expect(deleted.statusCode, deleted.body).toBe(204);
        expect(await hiddenKeys(ctx)).toEqual([]);
      } finally {
        gate.release();
        await Promise.allSettled([hiding, deletion]);
      }
    },
    TEST_TIMEOUT,
  );

  it(
    'F15 T045 S-2, R-5, FR-027: событие удалено незавершённой транзакцией → RM-2 ждёт; после COMMIT — 404 NOT_FOUND, строки нет',
    async () => {
      const s = await setup();
      await holder.query('BEGIN');
      await holder.query('DELETE FROM event WHERE id = $1', [s.event.id]);

      const hiding = hideShown(s);
      try {
        await waitUntilBlockedBy(ctx, holder);
        await holder.query('COMMIT');

        expectEnvelope(await hiding, 404, 'NOT_FOUND');
        expect(await hiddenKeys(ctx)).toEqual([]);
      } finally {
        await holder.query('ROLLBACK');
        await Promise.allSettled([hiding]);
      }
    },
    TEST_TIMEOUT,
  );

  it.each(['E-12 получателя', 'E-12 владельца'] as const)(
    'F15 T045 S-2, R-5, FR-027: %s держит блокировки до COMMIT → RM-2 ждёт; после COMMIT — 404 NOT_FOUND, строки нет',
    async (name) => {
      const s = await setup();
      gate = pauseTransaction(ctx.db, { at: 'commit', match: /^delete from "user"/i });

      const deletion = DELETIONS[name](s);
      let hiding: Promise<TestResponse> | undefined;
      try {
        await expectPaused(gate, deletion);

        hiding = hideShown(s);
        await waitUntilBlockedBy(ctx, await gate.client);
        gate.release();

        const [deleted, hidden] = await Promise.all([deletion, hiding]);
        expect(deleted.statusCode, deleted.body).toBe(204);
        expectEnvelope(hidden, 404, 'NOT_FOUND');
        expect(await hiddenKeys(ctx)).toEqual([]);
      } finally {
        gate.release();
        await Promise.allSettled([deletion, hiding]);
      }
    },
    TEST_TIMEOUT,
  );

  it(
    'F15 T045 S-2, R-5: до вставки заблокированы событие и профиль получателя — FOR KEY SHARE; профиль владельца не заблокирован',
    async () => {
      const s = await setup();
      gate = pauseTransaction(ctx.db, { at: 'first-query', match: HIDE_INSERT });
      // `null` — блокировка взята, иначе код ошибки Postgres.
      const tryLock = async (table: 'event' | 'profile', id: string, strength: string) => {
        await holder.query('BEGIN');
        try {
          await holder.query(`SELECT id FROM ${table} WHERE id = $1 FOR ${strength} NOWAIT`, [id]);
          return null;
        } catch (error) {
          return (error as { code?: string }).code;
        } finally {
          await holder.query('ROLLBACK');
        }
      };

      const hiding = hideShown(s);
      try {
        await expectPaused(gate, hiding);

        expect({
          event: await tryLock('event', s.event.id, 'UPDATE'),
          recipient: await tryLock('profile', s.recipient.profileId, 'UPDATE'),
          owner: await tryLock('profile', s.owner.profileId, 'UPDATE'),
          eventNoKey: await tryLock('event', s.event.id, 'NO KEY UPDATE'),
          recipientNoKey: await tryLock('profile', s.recipient.profileId, 'NO KEY UPDATE'),
        }).toEqual({
          event: LOCK_NOT_AVAILABLE,
          recipient: LOCK_NOT_AVAILABLE,
          owner: null,
          eventNoKey: null,
          recipientNoKey: null,
        });

        gate.release();
        expect((await hiding).statusCode).toBe(204);
      } finally {
        gate.release();
        await Promise.allSettled([hiding]);
      }
    },
    TEST_TIMEOUT,
  );

  describe('EV-4 и RM-2 друг друга не ждут (R-5)', () => {
    it(
      'F15 T045 R-5: EV-4 держит FOR NO KEY UPDATE события до COMMIT → RM-2 не ждёт: 204, скрыто прежнее наступление; после EV-4 напоминание о новой дате показано',
      async () => {
        const s = await setup();
        gate = pauseTransaction(ctx.db, { at: 'commit', match: /^update "event"/i });

        const moving = moveEvent(s);
        let hiding: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, moving);

          hiding = hideShown(s);
          expect(await waitForLockWaitOrSettle(ctx.db, hiding)).toBe('settled');
          expect((await hiding).statusCode).toBe(204);
          gate.release();

          expect((await moving).statusCode).toBe(200);
          expect(await hiddenKeys(ctx)).toMatchObject([
            { eventId: s.event.id, occurrenceDate: EVENT_DATE, offsetDays: 14 },
          ]);
          expect(await remindersAt(ctx, s.cookies.recipient, TODAY)).toMatchObject([
            { eventId: s.event.id, occurrenceDate: MOVED_DATE },
          ]);
        } finally {
          gate.release();
          await Promise.allSettled([moving, hiding]);
        }
      },
      TEST_TIMEOUT,
    );

    it(
      'F15 T045 R-5: RM-2 перед вставкой держит FOR KEY SHARE события → EV-4 не ждёт: 200; RM-2 — 204',
      async () => {
        const s = await setup();
        gate = pauseTransaction(ctx.db, { at: 'first-query', match: HIDE_INSERT });

        const hiding = hideShown(s);
        let moving: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, hiding);

          moving = moveEvent(s);
          expect(await waitForLockWaitOrSettle(ctx.db, moving)).toBe('settled');
          expect((await moving).statusCode).toBe(200);
          gate.release();

          expect((await hiding).statusCode).toBe(204);
        } finally {
          gate.release();
          await Promise.allSettled([hiding, moving]);
        }
      },
      TEST_TIMEOUT,
    );
  });

  describe('предел ожидания (P-23)', () => {
    it(
      'F15 T045 S-2, R-5, contracts «Уточнения»: удаление события удерживается дольше 5 с → 500 INTERNAL_ERROR через 5…7 с, строки нет; после ROLLBACK → 204',
      async () => {
        const s = await setup();
        const before = await dbSnapshot(ctx.db);
        const limitMs = Number.parseInt(LOCK_TIMEOUT, 10) * 1000;
        await holder.query('BEGIN');
        await holder.query('DELETE FROM event WHERE id = $1', [s.event.id]);

        const started = performance.now();
        const response = await hideShown(s);
        const elapsed = performance.now() - started;

        expectEnvelope(response, 500, 'INTERNAL_ERROR');
        expect(elapsed).toBeGreaterThanOrEqual(limitMs - 100);
        expect(elapsed).toBeLessThanOrEqual(limitMs + LOCK_SLACK_MS);
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        await holder.query('ROLLBACK');
        expect((await hideShown(s)).statusCode).toBe(204);
      },
      TEST_TIMEOUT,
    );

    it(
      'F15 T045 S-2, R-5, P-23: на запросе блокировки lock_timeout 5 с и statement_timeout 5,5 с',
      async () => {
        const s = await setup();
        gate = pauseTransaction(ctx.db, { at: 'first-query', match: /\bfor key share\b/i });

        const hiding = hideShown(s);
        try {
          await expectPaused(gate, hiding);

          const { rows } = await (
            await gate.client
          ).query(
            `SELECT current_setting('lock_timeout') AS lock_timeout,
                    current_setting('statement_timeout') AS statement_timeout`,
          );
          expect(rows).toEqual([
            { lock_timeout: LOCK_TIMEOUT, statement_timeout: LOCK_STATEMENT_TIMEOUT },
          ]);
          gate.release();

          expect((await hiding).statusCode).toBe(204);
        } finally {
          gate.release();
          await Promise.allSettled([hiding]);
        }
      },
      TEST_TIMEOUT,
    );

    it('F15 T045 S-2, R-5, P-23: при вставке statement_timeout — значение соединения, lock_timeout — 5 с', async () => {
      const s = await setup();
      const outside = await sessionSettings(ctx.db);
      expect(outside.statementTimeout).not.toBe(LOCK_STATEMENT_TIMEOUT);

      const { result, settings } = await withSettingsProbe(
        ctx.db,
        'hidden_reminder',
        'INSERT',
        () => hideShown(s),
      );

      expect(result.statusCode, result.body).toBe(204);
      expect(settings).toEqual([
        { statementTimeout: outside.statementTimeout, lockTimeout: LOCK_TIMEOUT },
      ]);
    });
  });
});
