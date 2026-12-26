import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { InjectOptions } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ScrubbableEvent, scrubEvent } from '../../observability/scrub.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  giftState,
  linksOf,
  LONG_AGO,
  setDay,
  statusOf,
  visitWith,
} from '../../test/archive.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createWish,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import {
  cancelGuestReservation,
  getGuestReservation,
  getReservedWishes,
  guestReserve,
  guestSend,
} from '../../test/guest-reservation-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { createRace } from '../../test/race.js';

// F9 T019, сбой перехода. Источник: specs/011-gift-history/tasks.md T019; spec.md FR-046; research.md
// R-3, S-1, S-5; РК-2; N-PRV-03, C14. Сбой — настоящая ошибка Postgres: временный триггер отклоняет
// перевод вишлиста в архив. Обёртка Drizzle содержит параметры запроса, подробность ошибки — название
// вишлиста: ни то ни другое в журнал и Sentry попасть не должно.

const FAIL_FUNCTION = 'test_fail_archive';

const NAMES = {
  owner: 'leak-f9-owner-name',
  giver: 'leak-f9-giver-name',
  guest: 'leak-f9-guest-name',
  wishlist: 'leak-f9-wishlist-title',
  event: 'leak-f9-event-title',
  wish: 'leak-f9-wish-title',
};
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const TIMEOUT = 30_000;

describe('F9 T019: сбой перехода (R-3, S-1, S-5)', () => {
  let ctx: TestApp;
  let distDir: string;
  const reported: unknown[] = [];
  const chunks: string[] = [];

  beforeAll(async () => {
    distDir = await mkdtemp(join(tmpdir(), 'f9-dist-'));
    await mkdir(join(distDir, 'assets'));
    await writeFile(join(distDir, 'index.html'), '<!doctype html><title>web</title>');
    await writeFile(join(distDir, 'assets', 'app.js'), 'export {};');
    ctx = await createTestApp(
      {
        logger: {
          ...buildLoggerOptions(),
          level: 'trace',
          stream: {
            write(chunk: string) {
              chunks.push(chunk);
            },
          },
        },
      },
      {
        config: { webDistDir: distDir },
        reportError: (error) => {
          reported.push(error);
        },
        // Разбор ссылки в сеть не ходит: имя не разрешается (F3 R-12).
        resolveHost: () => Promise.reject(new Error('нет DNS')),
      },
    );
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    reported.length = 0;
    chunks.length = 0;
  });

  afterEach(async () => {
    await allowArchive();
    vi.useRealTimers();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
    await rm(distDir, { recursive: true, force: true });
  });

  async function failArchive(): Promise<void> {
    await ctx.db.$client.query(`
      CREATE OR REPLACE FUNCTION ${FAIL_FUNCTION}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'сбой теста' USING DETAIL = NEW.title;
      END $$;
      CREATE TRIGGER ${FAIL_FUNCTION} BEFORE UPDATE ON wishlist
        FOR EACH ROW WHEN (NEW.status = 'archived') EXECUTE FUNCTION ${FAIL_FUNCTION}();
    `);
  }

  async function allowArchive(): Promise<void> {
    await ctx.db.$client.query(`DROP FUNCTION IF EXISTS ${FAIL_FUNCTION}() CASCADE`);
  }

  // Семья: admin, владелец с ребёнком, дарящий. Просроченный вишлист создаёт `overdue`.
  async function setup() {
    setDay(LONG_AGO);
    const { family, admin } = await createFamily(ctx, { familyName: 'Семья' });
    const owner = await addMember(ctx, family, { displayName: NAMES.owner });
    const giver = await addMember(ctx, family, { displayName: NAMES.giver });
    const child = await createChildProfile(ctx, family, admin, 'Ребёнок');
    const by = { family, profileId: owner.profileId };
    setDay(ARCHIVE_DAY);
    const overdue = async () => {
      const wishes = [
        await createWish(ctx, { ...by, title: NAMES.wish }),
        await createWish(ctx, { ...by, title: NAMES.wish }),
      ] as const;
      const { list, link } = await createDatedList(ctx, {
        ...by,
        title: NAMES.wishlist,
        eventTitle: NAMES.event,
        wishes,
        recipients: [giver],
        link: true,
      });
      const guest = await createGuestReservation(ctx, {
        wish: wishes[0],
        link: link!,
        guestName: NAMES.guest,
      });
      return { list, link: link!, wishes, guest };
    };

    return { family, admin, owner, giver, child, overdue, cookie: await sessionCookie(ctx, admin) };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  // Ошибка в журнале: одна строка уровня error.
  function loggedErrors(): { err?: { code?: string } }[] {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { level: number; err?: { code?: string } })
      .filter(({ level }) => level >= 50);
  }

  // Ни имён, ни названий, ни токенов: в журнале и в событии Sentry после `scrubEvent`.
  function expectNoSecrets(secrets: readonly string[]): void {
    const values = reported.flatMap((error) => {
      const chain: { value: string }[] = [];
      for (let current = error; current instanceof Error; current = current.cause) {
        chain.push({ value: current.message });
      }
      return chain;
    });
    expect(values.length).toBeGreaterThan(0);
    const event: ScrubbableEvent = { exception: { values } };
    const outputs = { журнал: chunks.join(''), Sentry: JSON.stringify(scrubEvent(event)) };

    for (const [name, output] of Object.entries(outputs)) {
      for (const [index, secret] of [...Object.values(NAMES), ...secrets].entries()) {
        expect(secret).not.toBe('');
        // Значение в отчёт о падении не попадает.
        expect(output.includes(secret), `${name}: найдено значение №${index + 1}`).toBe(false);
      }
    }
  }

  it.each([
    ['/', '<!doctype html>'],
    ['/assets/app.js', 'export {};'],
    ['/wishlists/archive', '<!doctype html>'],
  ])(
    'F9 T019 S-1: %s с cookie при сбое перехода → 200; переход не запускался; EV-1 → 500',
    async (url, body) => {
      const { overdue, cookie } = await setup();
      const { list } = await overdue();
      await failArchive();

      const response = await ctx.app.inject({ method: 'GET', url, headers: { cookie } });

      expect(response.statusCode).toBe(200);
      expect(response.body).toContain(body);
      expect(reported).toEqual([]);
      expect(loggedErrors()).toEqual([]);
      expectEnvelope(await visitWith(ctx, cookie), 500, 'INTERNAL_ERROR');
      expect(await statusOf(ctx, list.id)).toBe('active');
    },
  );

  // R-3, «Работают при сбое». Успешный запрос каждого роута; E-1 — отказ по телу, E-8 — нет
  // приглашения, E-9 и E-10 — вошедший уже в семье.
  const OPTIONAL: readonly (readonly [string, number, (s: Setup) => InjectOptions])[] = [
    ['E-1', 400, () => ({ method: 'POST', url: '/api/register', payload: {} })],
    ['E-2', 200, () => ({ method: 'GET', url: '/api/me' })],
    ['E-3', 200, () => ({ method: 'PATCH', url: '/api/me', payload: { language: 'en' } })],
    ['E-4', 200, () => ({ method: 'GET', url: '/api/family/members' })],
    [
      'E-5',
      201,
      (s) => ({ method: 'POST', url: `/api/family/members/${s.giver.profileId}/password-reset` }),
    ],
    ['E-6', 200, () => ({ method: 'GET', url: '/api/invitations' })],
    ['E-7', 201, () => ({ method: 'POST', url: '/api/invitations' })],
    ['E-8', 404, () => ({ method: 'DELETE', url: `/api/invitations/${UNKNOWN_ID}` })],
    [
      // F12 (R-FAM-08): вход открыт — E-9 отвечает по токену; неизвестный — 410, прежде — 409.
      'E-9',
      410,
      () => ({
        method: 'POST',
        url: '/api/invitations/lookup',
        payload: { token: 'A'.repeat(43) },
      }),
    ],
    [
      'E-10',
      409,
      () => ({
        method: 'POST',
        url: '/api/invitations/accept',
        payload: {
          token: 'A'.repeat(43),
          email: 'invitee-f9@example.test',
          password: 'family-new-password-01',
          displayName: 'Приглашённый',
          language: 'ru',
        },
      }),
    ],
    [
      'E-11',
      200,
      (s) => ({
        method: 'PUT',
        url: `/api/family/members/${s.giver.profileId}/role`,
        payload: { role: 'member' },
      }),
    ],
    ['E-13', 200, () => ({ method: 'PATCH', url: '/api/family', payload: { name: 'Новое имя' } })],
    ['CH-1', 200, () => ({ method: 'GET', url: '/api/family/children' })],
    [
      'CH-2',
      201,
      (s) => ({
        method: 'POST',
        url: '/api/family/children',
        payload: { displayName: 'Младший', managerProfileId: s.admin.profileId },
      }),
    ],
    [
      'CH-3',
      200,
      (s) => ({
        method: 'PATCH',
        url: `/api/family/children/${s.child.profileId}`,
        payload: { displayName: 'Старший' },
      }),
    ],
    [
      'W-6',
      200,
      () => ({
        method: 'POST',
        url: '/api/wishes/parse',
        payload: { url: 'https://shop.example.test/item' },
      }),
    ],
  ];

  function sendAs(s: Setup, { method, url, payload }: InjectOptions): Promise<TestResponse> {
    return send(ctx, method!, url as string, payload, { cookie: s.cookie });
  }

  it.each(OPTIONAL)(
    'F9 T019 S-1, РК-2, FR-046: %s при сбое перехода отвечает как без него — %i; ошибка — в журнале и Sentry, без имён и токенов',
    async (_route, status, request) => {
      const s = await setup();
      const normal = await sendAs(s, request(s));
      expect(normal.statusCode, normal.body).toBe(status);
      const { list, link, guest } = await s.overdue();
      await failArchive();
      reported.length = 0;
      chunks.length = 0;

      const response = await sendAs(s, request(s));

      expect(response.statusCode, response.body).toBe(status);
      const keys = (sent: TestResponse) =>
        sent.body === '' ? [] : Object.keys(sent.json<object>()).sort();
      expect(keys(response)).toEqual(keys(normal));
      expect(reported).toHaveLength(1);
      expect(loggedErrors()).toHaveLength(1);
      expectNoSecrets([link.token, guest.token, s.cookie]);
      expect(await statusOf(ctx, list.id)).toBe('active');
    },
  );

  // Остальные роуты читают или меняют состояние архива: по одному на модуль и все гостевые.
  type Failed = Awaited<ReturnType<Setup['overdue']>>;
  const REQUIRED: readonly (readonly [string, (s: Setup, f: Failed) => Promise<TestResponse>])[] = [
    ...(
      [
        ['W-1', 'GET', '/api/wishes'],
        ['L-1', 'GET', '/api/wishlists'],
        ['L-17', 'GET', '/api/wishlists/archive'],
        ['EV-1', 'GET', '/api/events'],
        ['SH-1', 'GET', '/api/shared-wishlists'],
        ['RS-2', 'GET', '/api/reservations'],
        ['RS-3', 'DELETE', `/api/reservations/${UNKNOWN_ID}`],
        ['RM-1', 'GET', '/api/reminders?today=2027-03-22'],
        ['FD-1', 'GET', '/api/feed'],
        ['FD-2', 'GET', '/api/feed/count'],
      ] as const
    ).map(([route, method, url]) => [route, (s: Setup) => sendAs(s, { method, url })] as const),
    [
      'E-12',
      (s) => sendAs(s, { method: 'DELETE', url: `/api/family/members/${s.giver.profileId}` }),
    ],
    [
      'CH-4',
      (s) =>
        sendAs(s, {
          method: 'PUT',
          url: `/api/family/children/${s.child.profileId}/manager`,
          payload: { managerProfileId: s.giver.profileId },
        }),
    ],
    [
      'CH-5',
      (s) => sendAs(s, { method: 'DELETE', url: `/api/family/children/${s.child.profileId}` }),
    ],
    ['G-1', (_s, f) => guestSend(ctx, 'GET', '/api/public/wishlist', { token: f.link.token })],
    ['G-2', (_s, f) => getReservedWishes(ctx, { token: f.link.token })],
    ['G-3', (_s, f) => guestReserve(ctx, { wishId: f.wishes[1].id }, { token: f.link.token })],
    ['G-4', (_s, f) => getGuestReservation(ctx, { token: f.guest.token })],
    ['G-5', (_s, f) => cancelGuestReservation(ctx, { token: f.guest.token })],
  ];

  it.each(REQUIRED)(
    'F9 T019 S-1, FR-005, FR-046: %s при сбое перехода → 500 INTERNAL_ERROR, семья не изменена, имён и токенов в журнале и Sentry нет',
    async (_route, run) => {
      const s = await setup();
      const failed = await s.overdue();
      await failArchive();

      const response = await run(s, failed);

      expectEnvelope(response, 500, 'INTERNAL_ERROR');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'INTERNAL_ERROR', message: 'INTERNAL_ERROR' },
      });
      expect(reported).toHaveLength(1);
      expect(loggedErrors()).toHaveLength(1);
      expect(loggedErrors()[0]?.err?.code).toBe('P0001');
      expectNoSecrets([failed.link.token, failed.guest.token, s.cookie]);
      // Откат целиком: ни архива, ни отзыва ссылки, ни «подарено».
      expect(await statusOf(ctx, failed.list.id)).toBe('active');
      expect((await linksOf(ctx, failed.list.id))[0]?.revokedAt).toBeNull();
      expect(await giftState(ctx, failed.wishes[0].id)).toBe('active');
    },
  );

  it('F9 T019 S-5: сбой не запоминается — причина устранена, следующий запрос выполняет переход', async () => {
    const s = await setup();
    const { list, wishes } = await s.overdue();
    await failArchive();
    expectEnvelope(await visitWith(ctx, s.cookie), 500, 'INTERNAL_ERROR');

    await allowArchive();

    expect((await visitWith(ctx, s.cookie)).statusCode).toBe(200);
    expect(await statusOf(ctx, list.id)).toBe('archived');
    expect(await giftState(ctx, wishes[0].id)).toBe('gifted');
  });

  describe('одна транзакция на семью в процессе (S-5)', () => {
    const race = createRace(() => ctx);

    afterEach(async () => {
      await race.cleanup();
    });

    it(
      'F9 T019 S-5: переход семьи А остановлен, от неё ещё 20 запросов — запрос семьи Б отвечает; переход продолжен — все запросы семьи А → 200',
      async () => {
        const a = await setup();
        const { list } = await a.overdue();
        const b = await setup();

        const { pending } = await race.pausedAtCommit(/pg_advisory_xact_lock\(/, () =>
          visitWith(ctx, a.cookie),
        );
        const queued = Array.from({ length: 20 }, () => race.start(visitWith(ctx, a.cookie)));
        let settled = 0;
        for (const request of queued) void request.finally(() => (settled += 1));
        // Запросы семьи А дошли до ожидания: сессия прочитана.
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(settled).toBe(0);

        const answered = await Promise.race([
          visitWith(ctx, b.cookie).then(({ statusCode }) => statusCode),
          new Promise<string>((resolve) => setTimeout(() => resolve('нет ответа'), 3_000)),
        ]);
        expect(answered).toBe(200);

        race.resume();
        const responses = await Promise.all([pending, ...queued]);
        expect(responses.map(({ statusCode }) => statusCode)).toEqual(Array(21).fill(200));
        expect(await statusOf(ctx, list.id)).toBe('archived');
      },
      TIMEOUT,
    );

    // T038-1 (ревью волны 9): предел ожидания действует на всю транзакцию, а не до блокировки владельцев.
    it(
      'F9 T038 R-4, S-5: чужое соединение держит строку вишлиста → переход кончается 500 за предел ожидания, данные прежние; строка отпущена — следующий запрос → 200, вишлист в архиве',
      async () => {
        const s = await setup();
        const { list, wishes } = await s.overdue();
        await race.hold('SELECT id FROM wishlist WHERE id = $1 FOR UPDATE', [list.id]);

        // Предел — 5 с; запас — на медленную машину.
        const pending = race.start(visitWith(ctx, s.cookie));
        const response = await Promise.race([
          pending,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 9_000)),
        ]);
        expect(response, 'ответа нет дольше предела ожидания').not.toBeNull();
        expectEnvelope(response!, 500, 'INTERNAL_ERROR');
        expect(await statusOf(ctx, list.id)).toBe('active');
        expect((await linksOf(ctx, list.id))[0]?.revokedAt).toBeNull();
        expect(await giftState(ctx, wishes[0].id)).toBe('active');

        await race.releaseHolder();
        expect((await visitWith(ctx, s.cookie)).statusCode).toBe(200);
        expect(await statusOf(ctx, list.id)).toBe('archived');
        expect(await giftState(ctx, wishes[0].id)).toBe('gifted');
      },
      TIMEOUT,
    );

    // T038-5 (ревью волны 9): один сбой — одно сообщение, сколько бы запросов его ни ждало.
    it(
      'F9 T038 FR-046, S-5: общий сбой перехода ждут 7 запросов — каждый отвечает, в журнале и Sentry одно сообщение; новая попытка — ещё одно',
      async () => {
        const s = await setup();
        const { list } = await s.overdue();
        const gate = race.pause('first-query', /pg_advisory_xact_lock\(/);
        const first = race.start(visitWith(ctx, s.cookie));
        const reached = await Promise.race([
          gate.paused.then(() => 'paused'),
          first.then(({ statusCode }) => `завершился: ${statusCode}`),
        ]);
        expect(reached).toBe('paused');
        const queued = Array.from({ length: 5 }, () => race.start(visitWith(ctx, s.cookie)));
        // E-2 отвечает и при сбое (S-1).
        const me = race.start(sendAs(s, { method: 'GET', url: '/api/me' }));
        let settled = 0;
        for (const request of [...queued, me]) void request.finally(() => (settled += 1));
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(settled, 'все запросы ждут один переход').toBe(0);

        await failArchive();
        race.resume();

        const responses = await Promise.all([first, ...queued, me]);
        expect(responses.map(({ statusCode }) => statusCode)).toEqual([
          ...Array<number>(6).fill(500),
          200,
        ]);
        expect(reported).toHaveLength(1);
        expect(loggedErrors()).toHaveLength(1);
        expect(await statusOf(ctx, list.id)).toBe('active');

        expect((await visitWith(ctx, s.cookie)).statusCode).toBe(500);
        expect(reported).toHaveLength(2);
        expect(loggedErrors()).toHaveLength(2);
      },
      TIMEOUT,
    );
  });
});
