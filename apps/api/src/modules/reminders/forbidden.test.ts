import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { isArchiveCheck } from '../../test/archive.js';
import type { InjectOptions } from 'fastify';
import {
  addMember,
  createEvent,
  createFamily,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F15 T014, T047, C19 (RM-1, RM-2). Источник: specs/008-event-reminders/tasks.md T014, T047;
// contracts/api.md, «Роуты» (столбец `assertCan`: `reminder.view`, `reminder.hide`), «Порядок
// отказов»; research.md R-6, R-8. Мок действует на файл
// целиком. Отказ ДОЛЖЕН наступать до обращения к репозиторию: проверяется по тексту SQL, который ушёл
// в Postgres, — имена экспортов репозитория тест не знает.

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

const FORBIDDEN_BODY = { error: { code: 'FORBIDDEN', message: 'FORBIDDEN' } };
const URL = '/api/reminders?today=2027-02-14';
// Таблицы RM-1 и RM-2 (R-5…R-7), которых чтение сессии не касается.
const REMINDER_TABLES = /"(?:wishlist_share|wishlist|event|hidden_reminder)"/;

describe('F15 T014, T047 C19, R-6: RM-1, RM-2 — отказ assertCan → 403 FORBIDDEN без обращения к репозиторию', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    assertCan.mockImplementation(actual.assertCan);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Актор — получатель вишлиста admin, до события 14 дней: напоминание у него есть.
  async function setup() {
    const { family, admin } = await createFamily(ctx);
    const recipient = await addMember(ctx, family);
    const event = await createEvent(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Событие напоминания',
      date: '2027-02-28',
      yearly: false,
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: admin.profileId,
      eventId: event.id,
      title: 'Вишлист напоминания',
    });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });

    return { event, list, cookie: await sessionCookie(ctx, recipient) };
  }

  // Ответ роута и тексты SQL, отправленные за время запроса.
  async function capture(request: InjectOptions) {
    const query = vi.spyOn(pg.Client.prototype, 'query');
    const response = await ctx.app.inject(request);
    const statements = (query.mock.calls as unknown[][]).map(([config]) =>
      typeof config === 'string' ? config : ((config as { text?: string }).text ?? ''),
    );
    query.mockRestore();

    return { response, statements };
  }

  // Запросы к таблицам напоминаний, без проверки перехода в архив (F9 R-3): её шлёт хук сессии.
  function reminderQueries(statements: readonly string[]): string[] {
    return statements.filter((text) => REMINDER_TABLES.test(text) && !isArchiveCheck(text));
  }

  function getReminders(cookie: string) {
    return capture({ method: 'GET', url: URL, headers: { cookie } });
  }

  // RM-2 с верным телом; без `cookie` — без сессии.
  function hideReminder(eventId: string, cookie?: string) {
    return capture({
      method: 'POST',
      url: `/api/reminders/${eventId}/hide`,
      headers: { origin: ctx.config.appUrl, ...(cookie === undefined ? {} : { cookie }) },
      payload: { today: '2027-02-14', occurrenceDate: '2027-02-28' },
    });
  }

  it('F15 T014 контроль: с настоящим assertCan → 200 с напоминанием; проверено действие reminder.view; выборка видна в перехвате SQL', async () => {
    const { event, cookie } = await setup();

    const { response, statements } = await getReminders(cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toMatchObject({ reminders: [{ eventId: event.id }] });
    expect(assertCan).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'member' }),
      'reminder.view',
    );
    expect(statements.some((text) => text.includes('"wishlist_share"'))).toBe(true);
  });

  it('F15 T014 C19: assertCan отказывает → 403 FORBIDDEN, запросов к таблицам напоминаний нет, данных нет, БД без изменений', async () => {
    const { event, list, cookie } = await setup();
    const before = await dbSnapshot(ctx.db);
    assertCan.mockImplementation(() => {
      throw new AppError('FORBIDDEN');
    });

    const { response, statements } = await getReminders(cookie);

    expectEnvelope(response, 403, 'FORBIDDEN');
    expect(response.json<unknown>()).toEqual(FORBIDDEN_BODY);
    for (const value of [event.id, event.title, list.id, list.title]) {
      expect(response.body).not.toContain(value);
    }
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'reminder.view');
    // Сессия прочитана — перехват SQL работает.
    expect(statements.length).toBeGreaterThan(0);
    expect(reminderQueries(statements)).toEqual([]);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });

  it('F15 T047 контроль: RM-2 с настоящим assertCan → 204; проверено действие reminder.hide; запись видна в перехвате SQL', async () => {
    const { event, cookie } = await setup();

    const { response, statements } = await hideReminder(event.id, cookie);

    expect(response.statusCode, response.body).toBe(204);
    expect(assertCan).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'member' }),
      'reminder.hide',
    );
    expect(statements.some((text) => text.includes('"hidden_reminder"'))).toBe(true);
  });

  it.each([
    ['своё напоминание', undefined],
    ['неверный формат :eventId', 'not-a-uuid'],
  ] as const)(
    'F15 T047 C19, R-6, R-8 (403 FORBIDDEN раньше 404): RM-2, %s, assertCan отказывает → 403 FORBIDDEN, запросов к таблицам напоминаний нет, БД без изменений',
    async (_title, eventId) => {
      const { event, cookie } = await setup();
      const before = await dbSnapshot(ctx.db);
      assertCan.mockImplementation(() => {
        throw new AppError('FORBIDDEN');
      });

      const { response, statements } = await hideReminder(eventId ?? event.id, cookie);

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual(FORBIDDEN_BODY);
      expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'reminder.hide');
      expect(statements.length).toBeGreaterThan(0);
      expect(reminderQueries(statements)).toEqual([]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );

  it('F15 T047 FR-032, R-8 (401 раньше 403 FORBIDDEN): RM-2 без сессии, assertCan отказывал бы → 401 UNAUTHENTICATED, assertCan не вызван, БД без изменений', async () => {
    const { event } = await setup();
    const before = await dbSnapshot(ctx.db);
    assertCan.mockImplementation(() => {
      throw new AppError('FORBIDDEN');
    });

    const { response } = await hideReminder(event.id);

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expect(assertCan).not.toHaveBeenCalled();
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });
});
