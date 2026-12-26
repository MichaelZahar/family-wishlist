import { inspect } from 'node:util';

import {
  CHILD_PROFILES_MAX,
  EVENT_LIMIT,
  FEED_PAGE_SIZE,
  type FeedResponse,
  SELECTED_PROFILE_HEADER,
  type ChildProfile,
  INVITATION_HISTORY_PAGE_SIZE,
  MY_RESERVATIONS_PAGE_SIZE,
  type InvitationHistoryResponse,
  WISH_POOL_PAGE_SIZE,
  WISHLIST_WISHES_PAGE_SIZE,
  type Event,
  type ShareLinkCreated,
  type SharedWishlistPage,
  type SharedWishlistsResponse,
  type Wishlist,
  type WishlistAccess,
  type WishlistsResponse,
  type WishlistWishesResponse,
  type InvitationCreated,
  type Me,
  type PasswordResetLink,
  type Wish,
  type WishPoolResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';

import { familyInvitation, session, shareLink, verification } from './db/schema/index.js';
import type { ResolveHost } from './outbound/safe-fetch.js';
import { buildLoggerOptions } from './plugins/errors.js';
import { createTestApp, type TestApp } from './test/app.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  dayStart,
  LONG_AGO,
  setDay,
  statusOf,
  createArchivedList,
} from './test/archive.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createEvent,
  createFamily,
  createFeedEntry,
  createGuestReservation,
  createInvitation,
  createReservation,
  createShareLink,
  createWish,
  createWishlist,
  invitationTokenHash,
  resetDb,
  sessionCookie,
  shareWishlist,
} from './test/factories.js';
import {
  addListedWish,
  cancelGuestReservation,
  createGuestFixture,
  getGuestReservation,
  getReservedWishes,
  GUEST_RESERVATION_URL,
  GUEST_RESERVATIONS_URL,
  type GuestRequestOptions,
  guestReserve,
  newReservationToken,
  postGuestReservation,
  RESERVED_URL,
  revokeLink,
  withoutTable,
} from './test/guest-reservation-requests.js';
import { cookieOf, expectEnvelope, type TestResponse } from './test/http.js';
import { LINK_PAGE_IMAGE_ORIGIN, type LinkPages, startLinkPages } from './test/link-pages.js';

// T071. Источник: specs/001-auth-family/tasks.md T071; spec.md FR-032; docs/nfr.md N-PRV-03;
// конституция V, C14. Сквозной сценарий через всё приложение: один логгер на уровне `trace`
// и шпионы на `console.*` (Better Auth без переданного логгера пишет в `console`).
// Точечные случаи — в `auth/logging.test.ts` и блоках «логи» тестов модулей; здесь проверяется,
// что ни один шаг пути пользователя не оставляет в логах email, пароль, имя, значение cookie
// сессии, токен приглашения и токен сброса.

// Фиктивные значения только для тестов (C14). Уникальные строки: их ищем в выводе.
const ADMIN_EMAIL = 'leak-t071-admin@example.test';
const INVITEE_EMAIL = 'leak-t071-invitee@example.test';
const UNKNOWN_EMAIL = 'leak-t071-unknown@example.test';
const ADMIN_PASSWORD = 'leak-t071-admin-password-01';
const INVITEE_PASSWORD = 'leak-t071-invitee-password-02';
const NEW_PASSWORD = 'leak-t071-new-password-03';
const WRONG_PASSWORD = 'leak-t071-wrong-password-04';
const SHORT_PASSWORD = 'leak-pw-9';
const ADMIN_NAME = 'leak-t071-admin-name';
const RENAMED_NAME = 'Утечкин-т071';
const INVITEE_NAME = 'leak-t071-invitee-name';
const FAMILY_NAME = 'leak-t071-family-name';
const BOGUS_INVITATION_TOKEN = 'leak-t071-bogus-invitation-token-0000000000';
const BOGUS_RESET_TOKEN = 'leak-t071-bogus-reset-token-0000';

const CONSOLE_METHODS = ['error', 'warn', 'log', 'info', 'debug', 'trace'] as const;

let ipSequence = 0;

// Лимиты E-1, E-9, E-10 — по IP, B-1 — по IP + email (R-7): каждый запрос идёт с нового адреса.
function nextIp(): string {
  ipSequence += 1;

  return `203.0.113.${ipSequence}`;
}

// Текст значения со всеми вложенными полями.
function render(value: unknown): string {
  return inspect(value, { depth: 12, breakLength: Infinity, maxStringLength: null });
}

// Все формы значения cookie сессии: как есть, раскодированное, токен без подписи.
function cookieForms(cookie: string): string[] {
  return cookie.split('; ').flatMap((pair) => {
    const raw = pair.slice(pair.indexOf('=') + 1);
    const decoded = decodeURIComponent(raw);
    const token = decoded.split('.')[0] ?? '';

    expect(token.length).toBeGreaterThan(16);

    return [raw, decoded, token];
  });
}

// Токен — фрагмент ссылки (R-3).
function tokenOf(url: string): string {
  const token = new URL(url).hash.slice(1);

  expect(token.length).toBeGreaterThan(16);

  return token;
}

describe('T071 сквозной сценарий F1: в логах нет персональных данных и секретов (N-PRV-03, FR-032, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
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
    await resetDb(ctx.db);
    chunks.length = 0;
    // Вывод глушится и запоминается: проверяется всё, что дошло бы до stdout и stderr.
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    options: { cookie?: string; payload?: object | string; contentType?: string } = {},
  ) {
    const headers: Record<string, string> = {};

    if (method !== 'GET') headers.origin = ctx.config.appUrl;
    if (options.cookie) headers.cookie = options.cookie;
    if (options.contentType) headers['content-type'] = options.contentType;

    return ctx.app.inject({
      method,
      url,
      headers,
      remoteAddress: nextIp(),
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    });
  }

  function signIn(email: string, password: string) {
    return send('POST', '/api/auth/sign-in/email', { payload: { email, password } });
  }

  function expectStatus(response: TestResponse, status: number): TestResponse {
    expect(response.statusCode, `${response.statusCode} вместо ${status}`).toBe(status);

    return response;
  }

  // Вывод логгера приложения и всё, что ушло в `console.*`.
  function outputs(): Record<string, string> {
    return {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
  }

  // Каждый запрос сценария дошёл до логгера: без этого отсутствие секретов ничего не доказывает.
  function expectRequestsLogged(urls: string[], requests: number) {
    const lines = chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { msg?: string; req?: { url?: string } });
    const incoming = lines.filter((line) => line.req !== undefined);
    const logged = new Set(incoming.map((line) => line.req?.url));

    expect(incoming.length).toBe(requests);
    expect(lines.filter((line) => line.msg === 'request completed').length).toBe(requests);
    for (const url of urls) expect(logged.has(url), `запрос ${url} в логе`).toBe(true);
  }

  function expectNoSecrets(secrets: Record<string, string[]>) {
    for (const [name, output] of Object.entries(outputs())) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          expect(value).not.toBe('');
          // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
          expect(output.includes(value), `${name}: найдено значение «${kind}» №${index + 1}`).toBe(
            false,
          );
        }
      }
    }
  }

  // Контроль перехвата: без него отсутствие секретов в выводе ничего не доказывает.
  it('T071: перехват видит запись логгера приложения на уровне trace, запись логгера запроса и вывод console', async () => {
    ctx.app.log.trace('t071-control-app-trace');
    console.error('t071-control-console', { nested: 't071-control-nested' });
    await send('GET', '/api/health?t071-control-url');

    expect(outputs()['логгер приложения']).toContain('t071-control-app-trace');
    expect(outputs()['логгер приложения']).toContain('t071-control-url');
    expect(outputs().console).toContain('t071-control-console');
    expect(outputs().console).toContain('t071-control-nested');
    expect(() => expectNoSecrets({ контроль: ['t071-control-app-trace'] })).toThrow();
    expect(() => expectNoSecrets({ контроль: ['t071-control-nested'] })).toThrow();
  });

  it('T071 N-PRV-03, FR-032: E-1 → B-2 → B-1 → E-2…E-4 → E-7 → E-6 → E-9 → E-10 → E-5 → B-4 → B-1 → E-8 — в логах нет email, паролей, имён, cookie сессии, токенов приглашения и сброса', async () => {
    let requests = 0;
    const step = async (response: Promise<TestResponse>, status: number) => {
      requests += 1;

      return expectStatus(await response, status);
    };

    // E-1: регистрация с созданием семьи.
    const registered = await step(
      send('POST', '/api/register', {
        payload: {
          email: ADMIN_EMAIL,
          password: ADMIN_PASSWORD,
          displayName: ADMIN_NAME,
          familyName: FAMILY_NAME,
          language: 'ru',
        },
      }),
      201,
    );
    const registerCookie = cookieOf(registered);

    // B-2, B-1: выход и вход.
    await step(send('POST', '/api/auth/sign-out', { cookie: registerCookie }), 200);
    const adminCookie = cookieOf(await step(signIn(ADMIN_EMAIL, ADMIN_PASSWORD), 200));

    // B-3, E-2, E-3, E-4.
    await step(send('GET', '/api/auth/get-session', { cookie: adminCookie }), 200);
    const me = (await step(send('GET', '/api/me', { cookie: adminCookie }), 200)).json<Me>();
    await step(
      send('PATCH', '/api/me', { cookie: adminCookie, payload: { displayName: RENAMED_NAME } }),
      200,
    );
    await step(send('GET', '/api/family/members', { cookie: adminCookie }), 200);

    // E-7, E-6, E-9, E-10: приглашение и вступление.
    const invitation = (
      await step(send('POST', '/api/invitations', { cookie: adminCookie }), 201)
    ).json<InvitationCreated>();
    const invitationToken = tokenOf(invitation.url);
    await step(send('GET', '/api/invitations', { cookie: adminCookie }), 200);
    await step(
      send('POST', '/api/invitations/lookup', { payload: { token: invitationToken } }),
      200,
    );
    const accepted = await step(
      send('POST', '/api/invitations/accept', {
        payload: {
          token: invitationToken,
          email: INVITEE_EMAIL,
          password: INVITEE_PASSWORD,
          displayName: INVITEE_NAME,
          language: 'en',
        },
      }),
      201,
    );
    const inviteeCookie = cookieOf(accepted);
    const invitee = accepted.json<Me>();

    // E-5, B-4, B-1: сброс пароля участника и вход с новым паролем.
    const link = (
      await step(
        send('POST', `/api/family/members/${invitee.profile.id}/password-reset`, {
          cookie: adminCookie,
        }),
        201,
      )
    ).json<PasswordResetLink>();
    const resetToken = tokenOf(link.url);
    await step(
      send('POST', '/api/auth/reset-password', {
        payload: { token: resetToken, newPassword: NEW_PASSWORD },
      }),
      200,
    );
    const newCookie = cookieOf(await step(signIn(INVITEE_EMAIL, NEW_PASSWORD), 200));

    // E-7, E-8: второе приглашение и его отзыв.
    const second = (
      await step(send('POST', '/api/invitations', { cookie: adminCookie }), 201)
    ).json<InvitationCreated>();
    await step(send('DELETE', `/api/invitations/${second.id}`, { cookie: adminCookie }), 204);

    const [invitationRows, verificationRows, sessionRows] = await Promise.all([
      ctx.db.select({ hash: familyInvitation.tokenHash }).from(familyInvitation),
      ctx.db.select({ identifier: verification.identifier }).from(verification),
      ctx.db.select({ token: session.token }).from(session),
    ]);

    // Сценарий воспроизведён: актор — admin созданной семьи, сессии участников существуют.
    expect(me.user.email).toBe(ADMIN_EMAIL);
    expect(me.role).toBe('admin');
    expect(invitationRows).toHaveLength(2);
    expect(sessionRows.length).toBeGreaterThanOrEqual(2);

    expectRequestsLogged(
      [
        '/api/register',
        '/api/auth/sign-out',
        '/api/auth/sign-in/email',
        '/api/auth/get-session',
        '/api/me',
        '/api/family/members',
        '/api/invitations',
        '/api/invitations/lookup',
        '/api/invitations/accept',
        `/api/family/members/${invitee.profile.id}/password-reset`,
        '/api/auth/reset-password',
        `/api/invitations/${second.id}`,
      ],
      requests,
    );
    expectNoSecrets({
      email: [ADMIN_EMAIL, INVITEE_EMAIL],
      пароль: [ADMIN_PASSWORD, INVITEE_PASSWORD, NEW_PASSWORD],
      имя: [ADMIN_NAME, RENAMED_NAME, INVITEE_NAME, FAMILY_NAME],
      'cookie сессии': [registerCookie, adminCookie, inviteeCookie, newCookie].flatMap(cookieForms),
      'токен сессии из БД': sessionRows.map((row) => row.token),
      'токен приглашения': [invitationToken, tokenOf(second.url), 'invite#'],
      'хеш токена приглашения': invitationRows.map((row) => row.hash),
      'токен сброса': [resetToken, 'reset-password#', ...verificationRows.map((r) => r.identifier)],
    });
  });

  it('T071 N-PRV-03, FR-032: отказы E-1, B-1, E-3, E-5, E-9, E-10, B-4 — в логах нет присланных email, паролей, имён и токенов', async () => {
    let requests = 0;
    const step = async (response: Promise<TestResponse>, status: number) => {
      requests += 1;

      return expectStatus(await response, status);
    };
    const registerBody = {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      displayName: ADMIN_NAME,
      familyName: FAMILY_NAME,
      language: 'ru',
    };

    const adminCookie = cookieOf(
      await step(send('POST', '/api/register', { payload: registerBody }), 201),
    );
    const invitation = (
      await step(send('POST', '/api/invitations', { cookie: adminCookie }), 201)
    ).json<InvitationCreated>();
    const invitationToken = tokenOf(invitation.url);

    // E-1: занятый email, короткий пароль, действующая сессия, невалидный JSON.
    expectEnvelope(
      await step(
        send('POST', '/api/register', { payload: { ...registerBody, password: WRONG_PASSWORD } }),
        409,
      ),
      409,
      'EMAIL_TAKEN',
    );
    await step(
      send('POST', '/api/register', {
        payload: { ...registerBody, email: UNKNOWN_EMAIL, password: SHORT_PASSWORD },
      }),
      400,
    );
    expectEnvelope(
      await step(
        send('POST', '/api/register', {
          cookie: adminCookie,
          payload: { ...registerBody, email: UNKNOWN_EMAIL },
        }),
        409,
      ),
      409,
      'ALREADY_IN_FAMILY',
    );
    await step(
      send('POST', '/api/register', {
        contentType: 'application/json',
        payload: `{"email":"${UNKNOWN_EMAIL}","password":"${WRONG_PASSWORD}",`,
      }),
      400,
    );

    // B-1: неверный пароль, неизвестный email, email вне формата.
    await step(signIn(ADMIN_EMAIL, WRONG_PASSWORD), 401);
    await step(signIn(UNKNOWN_EMAIL, WRONG_PASSWORD), 401);
    await step(signIn(` ${ADMIN_EMAIL} `, ADMIN_PASSWORD), 400);

    // E-3: пустое имя вместе с присланным значением другого поля; E-2 без сессии.
    await step(
      send('PATCH', '/api/me', { cookie: adminCookie, payload: { displayName: '   ' } }),
      400,
    );
    await step(send('PATCH', '/api/me', { payload: { displayName: RENAMED_NAME } }), 401);
    await step(send('GET', '/api/me'), 401);

    // E-10: занятый email, короткий пароль, негодный токен; приглашение остаётся действующим.
    const acceptBody = {
      token: invitationToken,
      email: INVITEE_EMAIL,
      password: INVITEE_PASSWORD,
      displayName: INVITEE_NAME,
      language: 'en',
    };
    expectEnvelope(
      await step(
        send('POST', '/api/invitations/accept', { payload: { ...acceptBody, email: ADMIN_EMAIL } }),
        409,
      ),
      409,
      'EMAIL_TAKEN',
    );
    await step(
      send('POST', '/api/invitations/accept', {
        payload: { ...acceptBody, password: SHORT_PASSWORD },
      }),
      400,
    );
    expectEnvelope(
      await step(
        send('POST', '/api/invitations/accept', {
          payload: { ...acceptBody, token: BOGUS_INVITATION_TOKEN },
        }),
        410,
      ),
      410,
      'INVITATION_INVALID',
    );

    // E-9: негодный токен; действующий токен при сессии.
    await step(
      send('POST', '/api/invitations/lookup', { payload: { token: BOGUS_INVITATION_TOKEN } }),
      410,
    );
    await step(
      send('POST', '/api/invitations/lookup', {
        cookie: adminCookie,
        payload: { token: invitationToken },
      }),
      409,
    );

    // E-10 успешно: member для отказов по правам.
    const accepted = await step(
      send('POST', '/api/invitations/accept', { payload: acceptBody }),
      201,
    );
    const memberCookie = cookieOf(accepted);
    const member = accepted.json<Me>();

    // E-5, E-7, E-6, E-8: member → 403; E-5 и E-8 с несуществующим идентификатором → 404.
    await step(
      send('POST', `/api/family/members/${member.profile.id}/password-reset`, {
        cookie: memberCookie,
      }),
      403,
    );
    await step(send('POST', '/api/invitations', { cookie: memberCookie }), 403);
    await step(send('GET', '/api/invitations', { cookie: memberCookie }), 403);
    await step(send('DELETE', `/api/invitations/${invitation.id}`, { cookie: memberCookie }), 403);
    await step(
      send('POST', '/api/family/members/00000000-0000-4000-8000-000000000000/password-reset', {
        cookie: adminCookie,
      }),
      404,
    );
    await step(send('DELETE', '/api/invitations/not-a-uuid', { cookie: adminCookie }), 404);

    // B-4: негодный токен, короткий пароль.
    const link = (
      await step(
        send('POST', `/api/family/members/${member.profile.id}/password-reset`, {
          cookie: adminCookie,
        }),
        201,
      )
    ).json<PasswordResetLink>();
    const resetToken = tokenOf(link.url);
    await step(
      send('POST', '/api/auth/reset-password', {
        payload: { token: BOGUS_RESET_TOKEN, newPassword: NEW_PASSWORD },
      }),
      400,
    );
    await step(
      send('POST', '/api/auth/reset-password', {
        payload: { token: resetToken, newPassword: SHORT_PASSWORD },
      }),
      400,
    );

    // Запрос без Origin и закрытый путь Better Auth с данными в теле.
    requests += 1;
    expectEnvelope(
      await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        remoteAddress: nextIp(),
        payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      }),
      403,
      'ORIGIN_NOT_ALLOWED',
    );
    await step(
      send('POST', '/api/auth/sign-up/email', {
        payload: { email: UNKNOWN_EMAIL, password: WRONG_PASSWORD, name: INVITEE_NAME },
      }),
      404,
    );

    expectRequestsLogged(
      [
        '/api/register',
        '/api/auth/sign-in/email',
        '/api/me',
        '/api/invitations/accept',
        '/api/invitations/lookup',
        '/api/auth/reset-password',
        '/api/invitations/not-a-uuid',
      ],
      requests,
    );
    expectNoSecrets({
      email: [ADMIN_EMAIL, INVITEE_EMAIL, UNKNOWN_EMAIL],
      пароль: [ADMIN_PASSWORD, INVITEE_PASSWORD, NEW_PASSWORD, WRONG_PASSWORD, SHORT_PASSWORD],
      имя: [ADMIN_NAME, RENAMED_NAME, INVITEE_NAME, FAMILY_NAME],
      'cookie сессии': [adminCookie, memberCookie].flatMap(cookieForms),
      'токен приглашения': [invitationToken, BOGUS_INVITATION_TOKEN, 'invite#'],
      'токен сброса': [resetToken, BOGUS_RESET_TOKEN, 'reset-password#'],
    });
  });
});

// F2 T051. Источник: specs/002-wish-pool/tasks.md T051; docs/nfr.md N-PRV-03; конституция V, C14.
// Пул желаний W-1…W-5, включая отказы: в выводе логгера и `console` нет email, значений cookie
// и токенов сессии. Пользователи — фабриками с уникальными фиктивными email.
const WISH_ADMIN_EMAIL = 'leak-t051-admin@example.test';
const WISH_MEMBER_EMAIL = 'leak-t051-member@example.test';
const WISH_STRANGER_EMAIL = 'leak-t051-stranger@example.test';
const BOGUS_SESSION_TOKEN = 'leak-t051-bogus-session-token-000000';
const WISH_UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const WISH_BOGUS_CURSOR = 'leak-t051-bogus-cursor';
// Желаний больше страницы: W-1 отдаёт курсор следующей страницы.
const WISHES_BEYOND_PAGE = WISH_POOL_PAGE_SIZE + 1;

describe('F2 T051 пул желаний W-1…W-5: в логах нет email, cookie и токенов сессии (N-PRV-03, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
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
    await resetDb(ctx.db);
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    options: { cookie?: string; payload?: object } = {},
  ) {
    const headers: Record<string, string> = {};

    if (method !== 'GET') headers.origin = ctx.config.appUrl;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method,
      url,
      headers,
      remoteAddress: nextIp(),
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    });
  }

  function outputs(): Record<string, string> {
    return {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
  }

  function loggedLines() {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { msg?: string; req?: { method?: string; url?: string } });
  }

  function expectNoSecrets(secrets: Record<string, string[]>) {
    for (const [name, output] of Object.entries(outputs())) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          expect(value).not.toBe('');
          // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
          expect(output.includes(value), `${name}: найдено значение «${kind}» №${index + 1}`).toBe(
            false,
          );
        }
      }
    }
  }

  it('T051 N-PRV-03, C14: W-2 → W-1 (две страницы) → W-3 → W-4 → W-5 и отказы 400, 401, 404 — в логах нет email, значений cookie и токенов сессии', async () => {
    const { family, admin } = await createFamily(ctx, { admin: { email: WISH_ADMIN_EMAIL } });
    const member = await addMember(ctx, family, { email: WISH_MEMBER_EMAIL });
    const stranger = await createFamily(ctx, { admin: { email: WISH_STRANGER_EMAIL } });
    const memberWish = await createWish(ctx, { family, profileId: member.profileId });

    for (let index = 0; index < WISHES_BEYOND_PAGE; index += 1) {
      await createWish(ctx, { family, profileId: admin.profileId });
    }

    const adminCookie = await sessionCookie(ctx, admin);
    const memberCookie = await sessionCookie(ctx, member);
    const strangerCookie = await sessionCookie(ctx, stranger.admin);
    const cookieName = adminCookie.slice(0, adminCookie.indexOf('='));
    const bogusCookie = `${cookieName}=${BOGUS_SESSION_TOKEN}.leak-t051-bogus-signature`;

    let requests = 0;
    const step = async (response: Promise<TestResponse>, status: number) => {
      requests += 1;
      const result = await response;

      expect(result.statusCode, `${result.statusCode} вместо ${status}`).toBe(status);

      return result;
    };
    const input = {
      title: 'Leak check wish',
      description: 'Описание',
      url: 'https://example.test/item?ref=1',
      price: '1500.5',
      currency: 'RUB',
    };

    // W-2: создание; невалидное тело; без сессии; с поддельной cookie.
    const created = (
      await step(send('POST', '/api/wishes', { cookie: adminCookie, payload: input }), 201)
    ).json<Wish>();
    await step(
      send('POST', '/api/wishes', { cookie: adminCookie, payload: { ...input, title: '   ' } }),
      400,
    );
    await step(send('POST', '/api/wishes', { payload: input }), 401);
    await step(send('POST', '/api/wishes', { cookie: bogusCookie, payload: input }), 401);

    // W-1: первая и вторая страница; невалидный курсор; без сессии; с поддельной cookie.
    const firstPage = (
      await step(send('GET', '/api/wishes', { cookie: adminCookie }), 200)
    ).json<WishPoolResponse>();
    expect(firstPage.nextCursor).not.toBeNull();
    await step(
      send('GET', `/api/wishes?cursor=${encodeURIComponent(firstPage.nextCursor ?? '')}`, {
        cookie: adminCookie,
      }),
      200,
    );
    await step(
      send('GET', `/api/wishes?cursor=${WISH_BOGUS_CURSOR}`, { cookie: adminCookie }),
      400,
    );
    await step(send('GET', '/api/wishes'), 401);
    await step(send('GET', '/api/wishes', { cookie: bogusCookie }), 401);

    // W-3: своё; чужое в семье; другой семьи; несуществующее; не-UUID; без сессии.
    await step(send('GET', `/api/wishes/${created.id}`, { cookie: adminCookie }), 200);
    await step(send('GET', `/api/wishes/${memberWish.id}`, { cookie: adminCookie }), 404);
    await step(send('GET', `/api/wishes/${created.id}`, { cookie: strangerCookie }), 404);
    await step(send('GET', `/api/wishes/${WISH_UNKNOWN_ID}`, { cookie: memberCookie }), 404);
    await step(send('GET', '/api/wishes/not-a-uuid', { cookie: memberCookie }), 404);
    await step(send('GET', `/api/wishes/${created.id}`), 401);

    // W-4: замена полей; невалидное тело; чужое желание; без сессии.
    await step(
      send('PUT', `/api/wishes/${created.id}`, {
        cookie: adminCookie,
        payload: { ...input, title: 'Leak check wish 2' },
      }),
      200,
    );
    await step(
      send('PUT', `/api/wishes/${created.id}`, {
        cookie: adminCookie,
        payload: { ...input, currency: null },
      }),
      400,
    );
    await step(
      send('PUT', `/api/wishes/${memberWish.id}`, { cookie: adminCookie, payload: input }),
      404,
    );
    await step(send('PUT', `/api/wishes/${created.id}`, { payload: input }), 401);

    // W-5: удаление; повторное; чужое; с поддельной cookie.
    await step(send('DELETE', `/api/wishes/${created.id}`, { cookie: adminCookie }), 204);
    await step(send('DELETE', `/api/wishes/${created.id}`, { cookie: adminCookie }), 404);
    await step(send('DELETE', `/api/wishes/${memberWish.id}`, { cookie: strangerCookie }), 404);
    await step(send('DELETE', `/api/wishes/${created.id}`, { cookie: bogusCookie }), 401);

    const sessionRows = await ctx.db.select({ token: session.token }).from(session);

    expect(sessionRows.length).toBeGreaterThanOrEqual(3);

    // Каждый запрос дошёл до логгера: без этого отсутствие секретов ничего не доказывает.
    const lines = loggedLines();
    const incoming = lines.filter((line) => line.req !== undefined);
    const routes = new Set(incoming.map((line) => `${line.req?.method} ${line.req?.url}`));

    expect(incoming.length).toBe(requests);
    expect(lines.filter((line) => line.msg === 'request completed').length).toBe(requests);
    for (const route of [
      'POST /api/wishes',
      'GET /api/wishes',
      `GET /api/wishes/${created.id}`,
      `PUT /api/wishes/${created.id}`,
      `DELETE /api/wishes/${created.id}`,
    ]) {
      expect(routes.has(route), `запрос ${route} в логе`).toBe(true);
    }

    expectNoSecrets({
      email: [WISH_ADMIN_EMAIL, WISH_MEMBER_EMAIL, WISH_STRANGER_EMAIL],
      'cookie сессии': [adminCookie, memberCookie, strangerCookie].flatMap(cookieForms),
      'поддельная cookie': [BOGUS_SESSION_TOKEN],
      'токен сессии из БД': sessionRows.map((row) => row.token),
    });
  });
});

// F3 T072. Источник: specs/004-link-parsing/tasks.md T072; spec.md FR-044; docs/nfr.md N-PRV-03;
// конституция V, C14. Разбор ссылки W-6 (успех, редирект, сбой, отказы 400 и 401), W-2 и W-4
// с `imageUrl`, `store`, `parseStatus`, чтение W-1 и W-3: в выводе логгера и `console` нет email,
// значений cookie, токенов сессии и полного адреса ссылки — ни адреса целиком, ни пути, query
// и фрагмента. Имя хоста в записи `link_parse` разрешено (R-20).
//
// Сети нет: страницы — `link-pages` на 127.0.0.1, DNS — подменённый `resolveHost`.
const LINK_ADMIN_EMAIL = 'leak-t072-admin@example.test';
const LINK_STRANGER_EMAIL = 'leak-t072-stranger@example.test';
const LINK_HOST = 'www.shop.test';
const LINK_QUERY = 'leak-t072-query-0001';
const LINK_FRAGMENT = 'leak-t072-fragment-0001';
const LINK_REDIRECT_QUERY = 'leak-t072-redirect-0001';
const LINK_MISSING_PATH = '/leak-t072-missing-path-0001';
const LINK_INVALID = 'ftp://www.shop.test/leak-t072-invalid-0001';
const LINK_UNAUTHORIZED_PATH = 'leak-t072-unauthorized-0001';
const WISH_LINK_PATH = 'leak-t072-wish-path-0001';
const WISH_LINK_QUERY = 'leak-t072-wish-query-0001';
const WISH_LINK_PATH_2 = 'leak-t072-wish-path-0002';
const IMAGE_PATH = 'leak-t072-image-0001';
const IMAGE_PATH_2 = 'leak-t072-image-0002';
const IMAGE_INVALID_PATH = 'leak-t072-image-invalid-0001';
const BOGUS_LINK_SESSION = 'leak-t072-bogus-session-token-0000000';

describe('F3 T072 W-6, W-2, W-4 с imageUrl и store: в логах нет email, cookie, токенов сессии и полного адреса ссылки (N-PRV-03, FR-044, C14)', () => {
  let ctx: TestApp;
  let pages: LinkPages;
  let consoleSpies: MockInstance[];
  const chunks: string[] = [];

  const resolveHost: ResolveHost = (hostname) =>
    hostname === LINK_HOST
      ? Promise.resolve(['127.0.0.1'])
      : Promise.reject(
          Object.assign(new Error(`queryA ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
        );

  beforeAll(async () => {
    pages = await startLinkPages();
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
      { config: { linkParseAllowLoopback: true }, resolveHost },
    );
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    pages.reset();
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
    await pages.close();
  });

  function send(
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    options: { cookie?: string; payload?: object } = {},
  ) {
    const headers: Record<string, string> = {};

    if (method !== 'GET') headers.origin = ctx.config.appUrl;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method,
      url,
      headers,
      remoteAddress: nextIp(),
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    });
  }

  function outputs(): Record<string, string> {
    return {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
  }

  function loggedLines() {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map(
        (line) =>
          JSON.parse(line) as {
            msg?: string;
            event?: string;
            outcome?: string;
            host?: string;
            req?: { method?: string; url?: string };
          },
      );
  }

  function expectNoSecrets(secrets: Record<string, string[]>) {
    for (const [name, output] of Object.entries(outputs())) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          expect(value).not.toBe('');
          // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
          expect(output.includes(value), `${name}: найдено значение «${kind}» №${index + 1}`).toBe(
            false,
          );
        }
      }
    }
  }

  it('T072 N-PRV-03, FR-044, C14: W-6 (success, редирект, failed, 400, 401) → W-2 → W-1 → W-3 → W-4 с imageUrl, store, parseStatus и отказы 400 — в логах нет email, cookie, токенов сессии и полного адреса ссылки', async () => {
    const { family, admin } = await createFamily(ctx, { admin: { email: LINK_ADMIN_EMAIL } });
    const stranger = await createFamily(ctx, { admin: { email: LINK_STRANGER_EMAIL } });
    await createWish(ctx, {
      family,
      profileId: admin.profileId,
      url: `https://${LINK_HOST}/${WISH_LINK_PATH_2}`,
      imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/${IMAGE_PATH_2}.jpg`,
      store: 'Shop',
      parseStatus: 'partial',
    });
    const adminCookie = await sessionCookie(ctx, admin);
    const strangerCookie = await sessionCookie(ctx, stranger.admin);
    const cookieName = adminCookie.slice(0, adminCookie.indexOf('='));
    const bogusCookie = `${cookieName}=${BOGUS_LINK_SESSION}.leak-t072-bogus-signature`;

    let requests = 0;
    const step = async (response: Promise<TestResponse>, status: number) => {
      requests += 1;
      const result = await response;

      expect(result.statusCode, `${result.statusCode} вместо ${status}`).toBe(status);

      return result;
    };
    const parse = (url: string, cookie: string | undefined, status: number) =>
      step(
        send('POST', '/api/wishes/parse', { ...(cookie ? { cookie } : {}), payload: { url } }),
        status,
      );

    // W-6: успех с query и фрагментом; цепочка редиректов; страница 404; невалидный адрес;
    // без сессии и с поддельной cookie.
    const successLink = `${pages.url('/full', LINK_HOST)}?q=${LINK_QUERY}#${LINK_FRAGMENT}`;
    const redirectLink = `${pages.url('/redirect/2', LINK_HOST)}?r=${LINK_REDIRECT_QUERY}`;
    const missingLink = pages.url(LINK_MISSING_PATH, LINK_HOST);
    const unauthorizedLink = `https://${LINK_HOST}/${LINK_UNAUTHORIZED_PATH}`;

    const parsed = (await parse(successLink, adminCookie, 200)).json<{
      status: string;
      imageUrl: string | null;
    }>();
    expect(parsed.status).toBe('success');
    expect((await parse(redirectLink, adminCookie, 200)).json<{ status: string }>().status).toBe(
      'success',
    );
    expect((await parse(missingLink, adminCookie, 200)).json<{ status: string }>().status).toBe(
      'failed',
    );
    await parse(LINK_INVALID, adminCookie, 400);
    await parse(unauthorizedLink, undefined, 401);
    await parse(unauthorizedLink, bogusCookie, 401);

    // Разбор действительно ходил на страницы: успех, оба шага редиректа и 404.
    expect(pages.count('/full')).toBe(2);
    expect(pages.count('/redirect/2')).toBe(1);
    expect(pages.count(LINK_MISSING_PATH)).toBe(1);

    // W-2: желание с картинкой, магазином и состоянием разбора; отказы 400 с адресами в теле.
    const wishLink = `https://${LINK_HOST}/${WISH_LINK_PATH}?ref=${WISH_LINK_QUERY}`;
    const imageUrl = `${LINK_PAGE_IMAGE_ORIGIN}/${IMAGE_PATH}.jpg`;
    const input = {
      title: 'Leak check wish F3',
      url: wishLink,
      price: '34990',
      currency: 'RUB',
      imageUrl,
      store: 'Shop',
      parseStatus: 'success',
    };
    const created = (
      await step(send('POST', '/api/wishes', { cookie: adminCookie, payload: input }), 201)
    ).json<Wish>();
    expect(created.imageUrl).toBe(imageUrl);
    expect(created.store).toBe('Shop');
    expect(created.parseStatus).toBe('success');
    await step(
      send('POST', '/api/wishes', {
        cookie: adminCookie,
        payload: { ...input, imageUrl: `http://images.example.test/${IMAGE_INVALID_PATH}.jpg` },
      }),
      400,
    );
    await step(
      send('POST', '/api/wishes', {
        cookie: adminCookie,
        payload: { ...input, url: null },
      }),
      400,
    );
    await step(send('POST', '/api/wishes', { cookie: bogusCookie, payload: input }), 401);

    // W-1, W-3: ответы с imageUrl и store.
    const pool = (
      await step(send('GET', '/api/wishes', { cookie: adminCookie }), 200)
    ).json<WishPoolResponse>();
    expect(pool.wishes.some((item) => item.imageUrl === imageUrl)).toBe(true);
    await step(send('GET', `/api/wishes/${created.id}`, { cookie: adminCookie }), 200);
    await step(send('GET', `/api/wishes/${created.id}`, { cookie: strangerCookie }), 404);

    // W-4: замена картинки и ссылки, сброс картинки; отказ 400; другая семья.
    const updated = (
      await step(
        send('PUT', `/api/wishes/${created.id}`, {
          cookie: adminCookie,
          payload: {
            ...input,
            url: `https://${LINK_HOST}/${WISH_LINK_PATH_2}`,
            imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/${IMAGE_PATH_2}.jpg`,
            parseStatus: 'partial',
          },
        }),
        200,
      )
    ).json<Wish>();
    expect(updated.parseStatus).toBe('partial');
    await step(
      send('PUT', `/api/wishes/${created.id}`, {
        cookie: adminCookie,
        payload: { ...input, imageUrl: null, parseStatus: 'failed' },
      }),
      200,
    );
    await step(
      send('PUT', `/api/wishes/${created.id}`, {
        cookie: adminCookie,
        payload: { ...input, parseStatus: 'not_parsed' },
      }),
      400,
    );
    await step(
      send('PUT', `/api/wishes/${created.id}`, { cookie: strangerCookie, payload: input }),
      404,
    );

    const sessionRows = await ctx.db.select({ token: session.token }).from(session);

    expect(sessionRows.length).toBeGreaterThanOrEqual(2);

    // Каждый запрос и каждая попытка разбора дошли до логгера: без этого отсутствие секретов
    // ничего не доказывает.
    const lines = loggedLines();
    const incoming = lines.filter((line) => line.req !== undefined);
    const routes = new Set(incoming.map((line) => `${line.req?.method} ${line.req?.url}`));
    const parseRecords = lines.filter((line) => line.event === 'link_parse');

    expect(incoming.length).toBe(requests);
    expect(lines.filter((line) => line.msg === 'request completed').length).toBe(requests);
    for (const route of [
      'POST /api/wishes/parse',
      'POST /api/wishes',
      'GET /api/wishes',
      `GET /api/wishes/${created.id}`,
      `PUT /api/wishes/${created.id}`,
    ]) {
      expect(routes.has(route), `запрос ${route} в логе`).toBe(true);
    }
    expect(parseRecords.map((line) => line.outcome)).toEqual(['success', 'success', 'failed']);
    expect(parseRecords.every((line) => line.host === LINK_HOST)).toBe(true);

    expectNoSecrets({
      email: [LINK_ADMIN_EMAIL, LINK_STRANGER_EMAIL],
      'cookie сессии': [adminCookie, strangerCookie].flatMap(cookieForms),
      'поддельная cookie': [BOGUS_LINK_SESSION],
      'токен сессии из БД': sessionRows.map((row) => row.token),
      'адрес ссылки W-6': [successLink, redirectLink, missingLink, LINK_INVALID, unauthorizedLink],
      'часть адреса ссылки W-6': [
        LINK_QUERY,
        LINK_FRAGMENT,
        LINK_REDIRECT_QUERY,
        LINK_MISSING_PATH,
        'leak-t072-invalid-0001',
        LINK_UNAUTHORIZED_PATH,
        `${LINK_HOST}:${pages.port}`,
      ],
      'адрес ссылки желания': [wishLink, WISH_LINK_PATH, WISH_LINK_QUERY, WISH_LINK_PATH_2],
      'адрес картинки': [imageUrl, IMAGE_PATH, IMAGE_PATH_2, IMAGE_INVALID_PATH],
    });
  });
});

// F4 T076. Источник: specs/003-wishlists/tasks.md T076; docs/nfr.md N-PRV-03; конституция V, C14.
// Вишлисты L-1…L-10 и события EV-1…EV-5, включая отказы: в выводе логгера и `console` нет email,
// значений cookie и токенов сессии. Пользователи — фабриками с уникальными фиктивными email.
const LIST_ADMIN_EMAIL = 'leak-t076-admin@example.test';
const LIST_MEMBER_EMAIL = 'leak-t076-member@example.test';
const LIST_STRANGER_EMAIL = 'leak-t076-stranger@example.test';
const LIST_BOGUS_SESSION_TOKEN = 'leak-t076-bogus-session-token-000000';
const LIST_UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const LIST_BOGUS_CURSOR = 'leak-t076-bogus-cursor';

describe('F4 T076 вишлисты L-1…L-10 и события EV-1…EV-5: в логах нет email, cookie и токенов сессии (N-PRV-03, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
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
    await resetDb(ctx.db);
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    options: { cookie?: string; payload?: object } = {},
  ) {
    const headers: Record<string, string> = {};

    if (method !== 'GET') headers.origin = ctx.config.appUrl;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method,
      url,
      headers,
      remoteAddress: nextIp(),
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    });
  }

  function outputs(): Record<string, string> {
    return {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
  }

  function loggedLines() {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { msg?: string; req?: { method?: string; url?: string } });
  }

  function expectNoSecrets(secrets: Record<string, string[]>) {
    for (const [name, output] of Object.entries(outputs())) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          expect(value).not.toBe('');
          // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
          expect(output.includes(value), `${name}: найдено значение «${kind}» №${index + 1}`).toBe(
            false,
          );
        }
      }
    }
  }

  it('T076 N-PRV-03, C14: L-1…L-10, EV-1…EV-5 и отказы 400, 401, 404, 409 — в логах нет email, значений cookie и токенов сессии', async () => {
    const { family, admin } = await createFamily(ctx, { admin: { email: LIST_ADMIN_EMAIL } });
    const member = await addMember(ctx, family, { email: LIST_MEMBER_EMAIL });
    const stranger = await createFamily(ctx, { admin: { email: LIST_STRANGER_EMAIL } });
    const owner = { family, profileId: admin.profileId };
    const memberWishlist = await createWishlist(ctx, { family, profileId: member.profileId });
    const memberEvent = await createEvent(ctx, { family, profileId: member.profileId });
    const wishIds: string[] = [];

    // Желаний больше страницы L-6: вишлист отдаёт курсор следующей страницы.
    for (let index = 0; index < WISHLIST_WISHES_PAGE_SIZE + 1; index += 1) {
      wishIds.push((await createWish(ctx, owner)).id);
    }
    for (let index = 0; index < EVENT_LIMIT; index += 1) {
      await createEvent(ctx, { family, profileId: member.profileId });
    }

    const adminCookie = await sessionCookie(ctx, admin);
    const memberCookie = await sessionCookie(ctx, member);
    const strangerCookie = await sessionCookie(ctx, stranger.admin);
    const cookieName = adminCookie.slice(0, adminCookie.indexOf('='));
    const bogusCookie = `${cookieName}=${LIST_BOGUS_SESSION_TOKEN}.leak-t076-bogus-signature`;

    let requests = 0;
    const step = async (response: Promise<TestResponse>, status: number) => {
      requests += 1;
      const result = await response;

      expect(result.statusCode, `${result.statusCode} вместо ${status}`).toBe(status);

      return result;
    };
    const eventInput = {
      type: 'birthday',
      title: 'Leak check event',
      date: '2099-06-15',
      yearly: true,
    };

    // EV-2: создание; невалидное тело; без сессии; поддельная cookie; лимит 50 у member.
    const event = (
      await step(send('POST', '/api/events', { cookie: adminCookie, payload: eventInput }), 201)
    ).json<Event>();
    await step(
      send('POST', '/api/events', { cookie: adminCookie, payload: { ...eventInput, type: 'x' } }),
      400,
    );
    await step(send('POST', '/api/events', { payload: eventInput }), 401);
    await step(send('POST', '/api/events', { cookie: bogusCookie, payload: eventInput }), 401);
    await step(send('POST', '/api/events', { cookie: memberCookie, payload: eventInput }), 409);

    // EV-1, EV-3: список; своё; чужое; не-UUID; без сессии.
    await step(send('GET', '/api/events', { cookie: adminCookie }), 200);
    await step(send('GET', '/api/events', { cookie: bogusCookie }), 401);
    await step(send('GET', `/api/events/${event.id}`, { cookie: adminCookie }), 200);
    await step(send('GET', `/api/events/${memberEvent.id}`, { cookie: adminCookie }), 404);
    await step(send('GET', '/api/events/not-a-uuid', { cookie: strangerCookie }), 404);
    await step(send('GET', `/api/events/${event.id}`), 401);

    // EV-4: замена; невалидное тело; чужое.
    await step(
      send('PUT', `/api/events/${event.id}`, {
        cookie: adminCookie,
        payload: { ...eventInput, title: 'Leak check event 2' },
      }),
      200,
    );
    await step(
      send('PUT', `/api/events/${event.id}`, { cookie: adminCookie, payload: { title: '' } }),
      400,
    );
    await step(
      send('PUT', `/api/events/${event.id}`, { cookie: strangerCookie, payload: eventInput }),
      404,
    );

    // L-2: с событием; с newEvent; невалидное тело; чужое событие; без сессии.
    const wishlistRow = (
      await step(
        send('POST', '/api/wishlists', {
          cookie: adminCookie,
          payload: { title: 'Leak check wishlist', eventId: event.id },
        }),
        201,
      )
    ).json<Wishlist>();
    const second = (
      await step(
        send('POST', '/api/wishlists', {
          cookie: adminCookie,
          payload: { title: 'Leak check second', newEvent: eventInput },
        }),
        201,
      )
    ).json<Wishlist>();
    await step(
      send('POST', '/api/wishlists', { cookie: adminCookie, payload: { title: ' ' } }),
      400,
    );
    await step(
      send('POST', '/api/wishlists', {
        cookie: adminCookie,
        payload: { title: 'Чужое событие', eventId: memberEvent.id },
      }),
      404,
    );
    await step(send('POST', '/api/wishlists', { payload: { title: 'Без сессии' } }), 401);

    // L-7, L-9: добавление; пул для выбора; невалидный курсор; чужой вишлист.
    const base = `/api/wishlists/${wishlistRow.id}`;
    await step(
      send('POST', `${base}/wishes`, {
        cookie: adminCookie,
        payload: { wishIds: wishIds.slice(0, 50) },
      }),
      204,
    );
    await step(
      send('POST', `${base}/wishes`, {
        cookie: adminCookie,
        payload: { wishIds: wishIds.slice(50) },
      }),
      204,
    );
    await step(
      send('POST', `${base}/wishes`, { cookie: adminCookie, payload: { wishIds: [] } }),
      400,
    );
    await step(
      send('POST', `/api/wishlists/${memberWishlist.id}/wishes`, {
        cookie: adminCookie,
        payload: { wishIds: [wishIds[0]] },
      }),
      404,
    );
    await step(send('GET', `${base}/pool`, { cookie: adminCookie }), 200);
    await step(
      send('GET', `${base}/pool?cursor=${LIST_BOGUS_CURSOR}`, { cookie: adminCookie }),
      400,
    );
    await step(send('GET', `${base}/pool`, { cookie: strangerCookie }), 404);

    // L-1, L-3, L-6: список; вишлист; две страницы желаний; невалидный курсор; чужой; без сессии.
    await step(send('GET', '/api/wishlists', { cookie: adminCookie }), 200);
    await step(send('GET', '/api/wishlists', { cookie: bogusCookie }), 401);
    await step(send('GET', base, { cookie: adminCookie }), 200);
    await step(send('GET', base, { cookie: memberCookie }), 404);
    await step(send('GET', '/api/wishlists/not-a-uuid', { cookie: memberCookie }), 404);
    const page = (
      await step(send('GET', `${base}/wishes`, { cookie: adminCookie }), 200)
    ).json<WishlistWishesResponse>();
    expect(page.nextCursor).not.toBeNull();
    await step(
      send('GET', `${base}/wishes?cursor=${encodeURIComponent(page.nextCursor ?? '')}`, {
        cookie: adminCookie,
      }),
      200,
    );
    await step(
      send('GET', `${base}/wishes?cursor=${LIST_BOGUS_CURSOR}`, { cookie: adminCookie }),
      400,
    );
    await step(send('GET', `${base}/wishes`), 401);

    // L-10: вишлисты желания; чужое желание; не-UUID.
    await step(send('GET', `/api/wishes/${wishIds[0]}/wishlists`, { cookie: adminCookie }), 200);
    await step(send('GET', `/api/wishes/${wishIds[0]}/wishlists`, { cookie: memberCookie }), 404);
    await step(
      send('GET', `/api/wishes/${LIST_UNKNOWN_ID}/wishlists`, { cookie: adminCookie }),
      404,
    );

    // L-8: исключение; повторное; чужой вишлист.
    await step(send('DELETE', `${base}/wishes/${wishIds[0]}`, { cookie: adminCookie }), 204);
    await step(send('DELETE', `${base}/wishes/${wishIds[0]}`, { cookie: adminCookie }), 404);
    await step(send('DELETE', `${base}/wishes/${wishIds[1]}`, { cookie: strangerCookie }), 404);

    // L-4: замена с отвязкой; невалидное тело; чужой.
    await step(
      send('PUT', base, { cookie: adminCookie, payload: { title: 'Leak check renamed' } }),
      200,
    );
    await step(send('PUT', base, { cookie: adminCookie, payload: { title: '' } }), 400);
    await step(send('PUT', base, { cookie: memberCookie, payload: { title: 'Чужой' } }), 404);

    // EV-5, L-5: удаление; повторное; поддельная cookie.
    await step(send('DELETE', `/api/events/${event.id}`, { cookie: adminCookie }), 204);
    await step(send('DELETE', `/api/events/${event.id}`, { cookie: adminCookie }), 404);
    await step(send('DELETE', `/api/events/${event.id}`, { cookie: bogusCookie }), 401);
    await step(send('DELETE', `/api/wishlists/${second.id}`, { cookie: adminCookie }), 204);
    await step(send('DELETE', `/api/wishlists/${second.id}`, { cookie: adminCookie }), 404);
    await step(send('DELETE', base, { cookie: strangerCookie }), 404);

    const sessionRows = await ctx.db.select({ token: session.token }).from(session);

    expect(sessionRows.length).toBeGreaterThanOrEqual(3);

    // Каждый запрос дошёл до логгера: без этого отсутствие секретов ничего не доказывает.
    const lines = loggedLines();
    const incoming = lines.filter((line) => line.req !== undefined);
    const routes = new Set(incoming.map((line) => `${line.req?.method} ${line.req?.url}`));

    expect(incoming.length).toBe(requests);
    expect(lines.filter((line) => line.msg === 'request completed').length).toBe(requests);
    for (const route of [
      'GET /api/wishlists',
      'POST /api/wishlists',
      `GET ${base}`,
      `PUT ${base}`,
      `DELETE /api/wishlists/${second.id}`,
      `GET ${base}/wishes`,
      `POST ${base}/wishes`,
      `DELETE ${base}/wishes/${wishIds[0]}`,
      `GET ${base}/pool`,
      `GET /api/wishes/${wishIds[0]}/wishlists`,
      'GET /api/events',
      'POST /api/events',
      `GET /api/events/${event.id}`,
      `PUT /api/events/${event.id}`,
      `DELETE /api/events/${event.id}`,
    ]) {
      expect(routes.has(route), `запрос ${route} в логе`).toBe(true);
    }

    expectNoSecrets({
      email: [LIST_ADMIN_EMAIL, LIST_MEMBER_EMAIL, LIST_STRANGER_EMAIL],
      'cookie сессии': [adminCookie, memberCookie, strangerCookie].flatMap(cookieForms),
      'поддельная cookie': [LIST_BOGUS_SESSION_TOKEN],
      'токен сессии из БД': sessionRows.map((row) => row.token),
    });
  });
});

// F5 T044 (R-15; FR-030, SC-007; C14): G-1 с токеном ссылки в заголовке `Authorization` при 200,
// 404, 429 и 500 (ошибка БД при поиске ссылки: запрос с хешем токена в параметрах заменяется
// запросом, текст ошибки которого содержит этот параметр). Токена и его хеша нет в выводе логгера и
// `console`. Токены — значения фабрики (C14).
describe('F5 T044 G-1: в логах нет токена ссылки и его хеша (R-15, FR-030, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
  const chunks: string[] = [];
  const GUEST_URL = '/api/public/wishlist';
  const GUEST_LIMIT = 60;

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
    await resetDb(ctx.db);
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function guest(token: string, ip: string) {
    return ctx.app.inject({
      method: 'GET',
      url: GUEST_URL,
      headers: { authorization: `Bearer ${token}` },
      remoteAddress: ip,
    });
  }

  function output(): Record<string, string> {
    return {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
  }

  // Запрос к БД с хешем токена в параметрах падает: текст ошибки Postgres содержит значение
  // параметра (`invalid input syntax for type integer: "<хеш>"`).
  // Возвращает число подменённых запросов и функцию отмены подмены.
  function failLinkLookup(hash: string) {
    const pool = ctx.db.$client;
    const original: unknown = Reflect.get(pool, 'query');
    const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;
    const state = { failed: 0 };

    Reflect.set(pool, 'query', (...args: unknown[]) => {
      const values = (Array.isArray(args[1]) ? args[1] : []) as unknown[];
      const index = values.indexOf(hash);
      if (index === -1) return query(...args);

      state.failed += 1;
      const columns = values.map((_value, at) =>
        at === index ? `$${at + 1}::text::int` : `$${at + 1}::text`,
      );
      return query({ text: `SELECT ${columns.join(', ')}` }, values);
    });

    return {
      state,
      restore: () => {
        Reflect.set(pool, 'query', original);
      },
    };
  }

  it(
    'F5 T044 R-15, FR-030, SC-007: G-1 → 200, 404 (отозванный и несуществующий), 429, 500 — в логах и console нет токенов и их хешей',
    { timeout: 30_000 },
    async () => {
      const { family, admin } = await createFamily(ctx);
      const list = await createWishlist(ctx, { family, profileId: admin.profileId });
      const wish = await createWish(ctx, { family, profileId: admin.profileId });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      const revoked = await createShareLink(ctx, {
        family,
        wishlistId: list.id,
        revokedAt: new Date(Date.now() - 60_000),
      });
      const active = await createShareLink(ctx, { family, wishlistId: list.id });
      const unknown = 'LeAkT044unknownToken0123456789abcdefghijkl';
      let requests = 0;

      expect((await guest(active.token, '198.51.100.201')).statusCode).toBe(200);
      expectEnvelope(await guest(revoked.token, '198.51.100.202'), 404, 'NOT_FOUND');
      expectEnvelope(await guest(unknown, '198.51.100.203'), 404, 'NOT_FOUND');
      requests += 3;

      for (let attempt = 1; attempt <= GUEST_LIMIT; attempt += 1) {
        await guest(active.token, '198.51.100.204');
      }
      expectEnvelope(await guest(active.token, '198.51.100.204'), 429, 'RATE_LIMITED');
      requests += GUEST_LIMIT + 1;

      const failing = failLinkLookup(invitationTokenHash(active.token));
      try {
        expectEnvelope(await guest(active.token, '198.51.100.205'), 500, 'INTERNAL_ERROR');
      } finally {
        failing.restore();
      }
      requests += 1;
      expect(failing.state.failed).toBeGreaterThan(0);

      // Каждый запрос дошёл до логгера; ошибка 500 записана.
      const lines = chunks
        .join('')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as { msg?: string; req?: unknown });
      expect(lines.filter((line) => line.req !== undefined).length).toBe(requests);
      expect(lines.filter((line) => line.msg === 'request completed').length).toBe(requests);
      expect(lines.some((line) => line.msg === 'необработанная ошибка')).toBe(true);

      const secrets = [active.token, revoked.token, unknown].flatMap((token) => [
        token,
        invitationTokenHash(token),
      ]);
      for (const [name, text] of Object.entries(output())) {
        for (const [index, value] of secrets.entries()) {
          // Сообщение без значения: секрет в отчёт о падении не попадает.
          expect(text.includes(value), `${name}: найден токен или хеш №${index + 1}`).toBe(false);
        }
      }
    },
  );
});

// F5 T068. Источник: specs/006-wishlist-access/tasks.md T068; spec.md FR-030, SC-007;
// docs/nfr.md N-PRV-03; конституция V, C14; research.md R-15. Доступ L-11…L-15, «Открытые мне»
// SH-1, SH-2 и L-1…L-4 с `isOpen`, включая отказы 400, 401, 404 и 429 L-14: в выводе логгера
// и `console` нет email, значений cookie и токенов сессии, адреса и токена ссылки из ответа L-14
// и хеша токена. Отказ 403 получается только подменой `assertCan` — он в `forbidden.test.ts`.
// Пользователи — фабриками с уникальными фиктивными email (C14).
const ACCESS_OWNER_EMAIL = 'leak-t068-owner@example.test';
const ACCESS_RECIPIENT_EMAIL = 'leak-t068-recipient@example.test';
const ACCESS_CANDIDATE_EMAIL = 'leak-t068-candidate@example.test';
const ACCESS_STRANGER_EMAIL = 'leak-t068-stranger@example.test';
const ACCESS_BOGUS_SESSION_TOKEN = 'leak-t068-bogus-session-token-000000';
const ACCESS_BOGUS_CURSOR = 'leak-t068-bogus-cursor';
// L-14: 30 выпусков в час на пользователя (R-13).
const LINK_ISSUE_LIMIT = 30;

describe('F5 T068 L-11…L-15, SH-1, SH-2, L-1…L-4 с isOpen: в логах нет email, cookie, токенов сессии, адреса и токена ссылки (N-PRV-03, FR-030, SC-007, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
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
    await resetDb(ctx.db);
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    options: { cookie?: string; payload?: object } = {},
  ) {
    const headers: Record<string, string> = {};

    if (method !== 'GET') headers.origin = ctx.config.appUrl;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method,
      url,
      headers,
      remoteAddress: nextIp(),
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    });
  }

  function outputs(): Record<string, string> {
    return {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
  }

  function loggedLines() {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { msg?: string; req?: { method?: string; url?: string } });
  }

  function expectNoSecrets(secrets: Record<string, string[]>) {
    for (const [name, output] of Object.entries(outputs())) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          expect(value).not.toBe('');
          // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
          expect(output.includes(value), `${name}: найдено значение «${kind}» №${index + 1}`).toBe(
            false,
          );
        }
      }
    }
  }

  it(
    'F5 T068 N-PRV-03, FR-030, SC-007, C14: L-11…L-15, SH-1, SH-2, L-1…L-4 с isOpen и отказы 400, 401, 404, 429 — в логах и console нет email, cookie, токенов сессии, адреса и токена ссылки L-14 и его хеша',
    { timeout: 60_000 },
    async () => {
      const { family, admin: owner } = await createFamily(ctx, {
        admin: { email: ACCESS_OWNER_EMAIL },
      });
      const recipient = await addMember(ctx, family, { email: ACCESS_RECIPIENT_EMAIL });
      const candidate = await addMember(ctx, family, { email: ACCESS_CANDIDATE_EMAIL });
      const stranger = await createFamily(ctx, { admin: { email: ACCESS_STRANGER_EMAIL } });
      const list = await createWishlist(ctx, { family, profileId: owner.profileId });
      // Второй вишлист открыт получателю фабрикой: SH-1 отдаёт два элемента.
      const other = await createWishlist(ctx, { family, profileId: owner.profileId });
      await shareWishlist(ctx, { family, wishlistId: other.id, profileId: recipient.profileId });

      // Желаний больше страницы SH-2: вишлист отдаёт курсор следующей страницы.
      for (let index = 0; index < WISHLIST_WISHES_PAGE_SIZE + 1; index += 1) {
        const item = await createWish(ctx, { family, profileId: owner.profileId });
        await addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: family.id });
      }

      const ownerCookie = await sessionCookie(ctx, owner);
      const recipientCookie = await sessionCookie(ctx, recipient);
      const candidateCookie = await sessionCookie(ctx, candidate);
      const strangerCookie = await sessionCookie(ctx, stranger.admin);
      const cookieName = ownerCookie.slice(0, ownerCookie.indexOf('='));
      const bogusCookie = `${cookieName}=${ACCESS_BOGUS_SESSION_TOKEN}.leak-t068-bogus-signature`;

      let requests = 0;
      const step = async (response: Promise<TestResponse>, status: number) => {
        requests += 1;
        const result = await response;

        expect(result.statusCode, `${result.statusCode} вместо ${status}`).toBe(status);

        return result;
      };
      const base = `/api/wishlists/${list.id}`;
      const shared = `/api/shared-wishlists/${list.id}`;
      const linkUrls: string[] = [];
      const issue = async () => {
        const created = (
          await step(send('POST', `${base}/link`, { cookie: ownerCookie }), 201)
        ).json<ShareLinkCreated>();
        linkUrls.push(created.url);
      };

      // L-11: владелец; получатель и член семьи — 404; не-UUID; поддельная cookie.
      await step(send('GET', `${base}/access`, { cookie: ownerCookie }), 200);
      await step(send('GET', `${base}/access`, { cookie: candidateCookie }), 404);
      await step(send('GET', '/api/wishlists/not-a-uuid/access', { cookie: strangerCookie }), 404);
      await step(send('GET', `${base}/access`, { cookie: bogusCookie }), 401);

      // L-12: открытие; пустой список; профиль другой семьи; чужой вишлист; без сессии.
      await step(
        send('POST', `${base}/shares`, {
          cookie: ownerCookie,
          payload: { profileIds: [recipient.profileId] },
        }),
        204,
      );
      await step(
        send('POST', `${base}/shares`, { cookie: ownerCookie, payload: { profileIds: [] } }),
        400,
      );
      await step(
        send('POST', `${base}/shares`, {
          cookie: ownerCookie,
          payload: { profileIds: [stranger.admin.profileId] },
        }),
        404,
      );
      await step(
        send('POST', `${base}/shares`, {
          cookie: strangerCookie,
          payload: { profileIds: [recipient.profileId] },
        }),
        404,
      );
      await step(
        send('POST', `${base}/shares`, { payload: { profileIds: [recipient.profileId] } }),
        401,
      );

      // L-14: выпуск; перевыпуск; чужой вишлист; без сессии; поддельная cookie.
      await issue();
      await issue();
      await step(send('POST', `${base}/link`, { cookie: strangerCookie }), 404);
      await step(send('POST', `${base}/link`), 401);
      await step(send('POST', `${base}/link`, { cookie: bogusCookie }), 401);

      // L-1, L-3 с isOpen: вишлист открыт.
      const listed = (
        await step(send('GET', '/api/wishlists', { cookie: ownerCookie }), 200)
      ).json<WishlistsResponse>();
      expect(listed.wishlists.find((item) => item.id === list.id)?.isOpen).toBe(true);
      expect(
        (await step(send('GET', base, { cookie: ownerCookie }), 200)).json<Wishlist>().isOpen,
      ).toBe(true);
      const access = (
        await step(send('GET', `${base}/access`, { cookie: ownerCookie }), 200)
      ).json<WishlistAccess>();
      expect(access.recipients.map((item) => item.profileId)).toEqual([recipient.profileId]);
      expect(access.link.active).toBe(true);

      // SH-1: получатель; член семьи без доступа — пусто; невалидный курсор; поддельная cookie.
      const sharedList = (
        await step(send('GET', '/api/shared-wishlists', { cookie: recipientCookie }), 200)
      ).json<SharedWishlistsResponse>();
      expect(sharedList.wishlists).toHaveLength(2);
      await step(send('GET', '/api/shared-wishlists', { cookie: candidateCookie }), 200);
      await step(
        send('GET', `/api/shared-wishlists?cursor=${ACCESS_BOGUS_CURSOR}`, {
          cookie: recipientCookie,
        }),
        400,
      );
      await step(send('GET', '/api/shared-wishlists', { cookie: bogusCookie }), 401);

      // SH-2: две страницы; невалидный курсор; владелец, член семьи без доступа, чужой — 404.
      const page = (
        await step(send('GET', shared, { cookie: recipientCookie }), 200)
      ).json<SharedWishlistPage>();
      expect(page.nextCursor).not.toBeNull();
      await step(
        send('GET', `${shared}?cursor=${encodeURIComponent(page.nextCursor ?? '')}`, {
          cookie: recipientCookie,
        }),
        200,
      );
      await step(
        send('GET', `${shared}?cursor=${ACCESS_BOGUS_CURSOR}`, { cookie: recipientCookie }),
        400,
      );
      await step(send('GET', shared, { cookie: ownerCookie }), 404);
      await step(send('GET', shared, { cookie: candidateCookie }), 404);
      await step(send('GET', '/api/shared-wishlists/not-a-uuid', { cookie: strangerCookie }), 404);
      await step(send('GET', shared), 401);

      // L-15: отзыв; повторный без активной ссылки; чужой вишлист.
      await step(send('DELETE', `${base}/link`, { cookie: ownerCookie }), 204);
      await step(send('DELETE', `${base}/link`, { cookie: ownerCookie }), 204);
      await step(send('DELETE', `${base}/link`, { cookie: strangerCookie }), 404);

      // L-14 до лимита: оставшиеся выпуски часа и 31-й — 429.
      while (linkUrls.length < LINK_ISSUE_LIMIT) await issue();
      await step(send('POST', `${base}/link`, { cookie: ownerCookie }), 429);

      // L-13: отзыв; повторный; профиль не получатель; чужой вишлист.
      await step(
        send('DELETE', `${base}/shares/${recipient.profileId}`, { cookie: ownerCookie }),
        204,
      );
      await step(
        send('DELETE', `${base}/shares/${recipient.profileId}`, { cookie: ownerCookie }),
        404,
      );
      await step(
        send('DELETE', `${base}/shares/${candidate.profileId}`, { cookie: ownerCookie }),
        404,
      );
      await step(
        send('DELETE', `/api/wishlists/${other.id}/shares/${recipient.profileId}`, {
          cookie: strangerCookie,
        }),
        404,
      );

      // L-2 и L-4 с isOpen: новый — личный; после правки открыт по активной ссылке.
      const created = (
        await step(
          send('POST', '/api/wishlists', {
            cookie: ownerCookie,
            payload: { title: 'Leak check T068' },
          }),
          201,
        )
      ).json<Wishlist>();
      expect(created.isOpen).toBe(false);
      const updated = (
        await step(
          send('PUT', base, { cookie: ownerCookie, payload: { title: 'Leak check T068 edit' } }),
          200,
        )
      ).json<Wishlist>();
      expect(updated.isOpen).toBe(true);

      const sessionRows = await ctx.db.select({ token: session.token }).from(session);
      const linkRows = await ctx.db.select({ hash: shareLink.tokenHash }).from(shareLink);
      const tokens = linkUrls.map(tokenOf);

      expect(sessionRows.length).toBeGreaterThanOrEqual(4);
      expect(linkRows).toHaveLength(LINK_ISSUE_LIMIT);
      expect(new Set(tokens).size).toBe(LINK_ISSUE_LIMIT);

      // Каждый запрос дошёл до логгера: без этого отсутствие секретов ничего не доказывает.
      const lines = loggedLines();
      const incoming = lines.filter((line) => line.req !== undefined);
      const routes = new Set(incoming.map((line) => `${line.req?.method} ${line.req?.url}`));

      expect(incoming.length).toBe(requests);
      expect(lines.filter((line) => line.msg === 'request completed').length).toBe(requests);
      for (const route of [
        `GET ${base}/access`,
        `POST ${base}/shares`,
        `DELETE ${base}/shares/${recipient.profileId}`,
        `POST ${base}/link`,
        `DELETE ${base}/link`,
        'GET /api/shared-wishlists',
        `GET ${shared}`,
        'GET /api/wishlists',
        'POST /api/wishlists',
        `GET ${base}`,
        `PUT ${base}`,
      ]) {
        expect(routes.has(route), `запрос ${route} в логе`).toBe(true);
      }

      expectNoSecrets({
        email: [
          ACCESS_OWNER_EMAIL,
          ACCESS_RECIPIENT_EMAIL,
          ACCESS_CANDIDATE_EMAIL,
          ACCESS_STRANGER_EMAIL,
        ],
        'cookie сессии': [ownerCookie, recipientCookie, candidateCookie, strangerCookie].flatMap(
          cookieForms,
        ),
        'поддельная cookie': [ACCESS_BOGUS_SESSION_TOKEN],
        'токен сессии из БД': sessionRows.map((row) => row.token),
        'адрес ссылки L-14': linkUrls,
        'токен ссылки L-14': tokens,
        'хеш токена ссылки': [
          ...tokens.map(invitationTokenHash),
          ...linkRows.map((row) => row.hash),
        ],
      });
    },
  );
});

// F7 T055 (specs/005-admin-panel/tasks.md T055; spec.md FR-039; research.md R-13; N-PRV-03, C14).
// Роуты панели администратора: E-6 с курсором, E-11, E-12 (в том числе самоудаление), E-13 и
// отказы 400, 401, 403, 404, 409 LAST_ADMIN. Уникальные фиктивные значения ищутся в выводе.
const PANEL_PASSWORD = 'leak-t055-password-01';
const PANEL_USERS = {
  admin: { email: 'leak-t055-admin@example.test', displayName: 'leak-t055-admin-name' },
  second: { email: 'leak-t055-second@example.test', displayName: 'leak-t055-second-name' },
  member: { email: 'leak-t055-member@example.test', displayName: 'leak-t055-member-name' },
  removed: { email: 'leak-t055-removed@example.test', displayName: 'leak-t055-removed-name' },
  stranger: { email: 'leak-t055-stranger@example.test', displayName: 'leak-t055-stranger-name' },
} as const;
const PANEL_FAMILY = 'leak-t055-family-name';
const PANEL_RENAMED = 'leak-t055-renamed-family';
const PANEL_REJECTED = 'leak-t055-rejected-family-';
const PANEL_STRANGER_FAMILY = 'leak-t055-stranger-family';
const PANEL_BOGUS_SESSION = 'leak-t055-bogus-session-token-000000';
const PANEL_BOGUS_CURSOR = 'leak-t055-bogus-cursor';
const PANEL_UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
// F5 у удаляемого (ревью гейта 3 после мержа F5, security L-4): название вишлиста, открытого
// получателю (L-12) и по ссылке (L-14).
const PANEL_WISHLIST_TITLE = 'leak-t055-wishlist-title';

describe('F7 T055 панель администратора E-6, E-11…E-13: в логах нет email, паролей, имён, названия семьи, токенов и cookie (FR-039, N-PRV-03, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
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
    await resetDb(ctx.db);
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    options: { cookie?: string; payload?: object } = {},
  ) {
    const headers: Record<string, string> = {};

    if (method !== 'GET') headers.origin = ctx.config.appUrl;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method,
      url,
      headers,
      remoteAddress: nextIp(),
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    });
  }

  function outputs(): Record<string, string> {
    return {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
  }

  function loggedLines() {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { msg?: string; req?: { method?: string; url?: string } });
  }

  function expectNoSecrets(secrets: Record<string, string[]>) {
    for (const [name, output] of Object.entries(outputs())) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          expect(value).not.toBe('');
          // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
          expect(output.includes(value), `${name}: найдено значение «${kind}» №${index + 1}`).toBe(
            false,
          );
        }
      }
    }
  }

  it('T055 FR-039, N-PRV-03, C14: E-6 (две страницы), E-11, E-12 (участник и самоудаление), E-13 и отказы 400, 401, 403, 404, 409 LAST_ADMIN — в логах нет email, паролей, имён участников, названия семьи, токенов приглашений и ссылок сброса, токена, хеша и названия вишлиста удаляемого (F5 L-12, L-14), cookie', async () => {
    const users = PANEL_USERS;
    const password = PANEL_PASSWORD;
    const { family, admin } = await createFamily(ctx, {
      familyName: PANEL_FAMILY,
      admin: { ...users.admin, password },
    });
    const second = await addMember(ctx, family, { ...users.second, password, role: 'admin' });
    const member = await addMember(ctx, family, { ...users.member, password });
    const removed = await addMember(ctx, family, { ...users.removed, password });
    const stranger = await createFamily(ctx, {
      familyName: PANEL_STRANGER_FAMILY,
      admin: { ...users.stranger, password },
    });

    // Данные удаляемого: желание, событие, вишлист, действующее приглашение (FR-011, FR-017).
    const removedOwner = { family, profileId: removed.profileId };
    await createWish(ctx, removedOwner);
    await createEvent(ctx, removedOwner);
    const removedList = await createWishlist(ctx, { ...removedOwner, title: PANEL_WISHLIST_TITLE });
    const invitations = [await createInvitation(ctx, family, removed)];
    // Истории больше страницы: E-6 отдаёт курсор.
    for (let index = 0; index < INVITATION_HISTORY_PAGE_SIZE; index += 1) {
      invitations.push(await createInvitation(ctx, family, admin));
    }

    const adminCookie = await sessionCookie(ctx, admin);
    const secondCookie = await sessionCookie(ctx, second);
    const memberCookie = await sessionCookie(ctx, member);
    const removedCookie = await sessionCookie(ctx, removed);
    const strangerCookie = await sessionCookie(ctx, stranger.admin);
    const cookieName = adminCookie.slice(0, adminCookie.indexOf('='));
    const bogusCookie = `${cookieName}=${PANEL_BOGUS_SESSION}.leak-t055-bogus-signature`;
    // Токены сессий — до удаления: E-12 удаляет сессии удаляемого.
    const sessionTokens = (await ctx.db.select({ token: session.token }).from(session)).map(
      (row) => row.token,
    );

    expect(sessionTokens.length).toBeGreaterThanOrEqual(5);

    let requests = 0;
    const step = async (response: Promise<TestResponse>, status: number) => {
      requests += 1;
      const result = await response;

      expect(result.statusCode, `${result.statusCode} вместо ${status}`).toBe(status);

      return result;
    };
    const rolePath = (profileId: string) => `/api/family/members/${profileId}/role`;
    const memberPath = (profileId: string) => `/api/family/members/${profileId}`;
    const rename = (name: string, cookie?: string) =>
      send('PATCH', '/api/family', { payload: { name }, ...(cookie ? { cookie } : {}) });

    // E-5: ссылка сброса участника; её отменяет E-12 admin (FR-042).
    const resetLink = (
      await step(
        send('POST', `/api/family/members/${member.profileId}/password-reset`, {
          cookie: adminCookie,
        }),
        201,
      )
    ).json<PasswordResetLink>();
    const resetToken = tokenOf(resetLink.url);

    // F5 (D-22): вишлист удаляемого открыт участнику (L-12) и по ссылке (L-14); E-12 удалит
    // доступ и ссылку каскадом. Токен — только в ответе L-14, хеш — в БД.
    await step(
      send('POST', `/api/wishlists/${removedList.id}/shares`, {
        cookie: removedCookie,
        payload: { profileIds: [member.profileId] },
      }),
      204,
    );
    const shareUrl = (
      await step(
        send('POST', `/api/wishlists/${removedList.id}/link`, { cookie: removedCookie }),
        201,
      )
    ).json<{ url: string }>().url;
    const shareToken = tokenOf(shareUrl);
    const shareHashes = (
      await ctx.db
        .select({ hash: shareLink.tokenHash })
        .from(shareLink)
        .where(eq(shareLink.wishlistId, removedList.id))
    ).map((row) => row.hash);

    expect(shareHashes).toHaveLength(1);

    // E-6: первая и вторая страница; невалидный курсор; member; без сессии; поддельная cookie.
    const firstPage = (
      await step(send('GET', '/api/invitations', { cookie: adminCookie }), 200)
    ).json<InvitationHistoryResponse>();
    expect(firstPage.nextCursor).not.toBeNull();
    const cursorUrl = `/api/invitations?cursor=${encodeURIComponent(firstPage.nextCursor ?? '')}`;
    await step(send('GET', cursorUrl, { cookie: adminCookie }), 200);
    await step(
      send('GET', `/api/invitations?cursor=${PANEL_BOGUS_CURSOR}`, { cookie: adminCookie }),
      400,
    );
    await step(send('GET', '/api/invitations', { cookie: memberCookie }), 403);
    await step(send('GET', '/api/invitations'), 401);
    await step(send('GET', '/api/invitations', { cookie: bogusCookie }), 401);

    // E-11: назначение; повтор; снятие; невалидное тело; member; чужая семья; не-UUID;
    // неизвестный UUID; без сессии; единственный admin снимает роль с себя.
    const setRole = (profileId: string, role: string, cookie?: string) =>
      send('PUT', rolePath(profileId), { payload: { role }, ...(cookie ? { cookie } : {}) });
    await step(setRole(member.profileId, 'admin', adminCookie), 200);
    await step(setRole(member.profileId, 'admin', adminCookie), 200);
    await step(setRole(member.profileId, 'member', adminCookie), 200);
    await step(setRole(member.profileId, 'owner', adminCookie), 400);
    await step(setRole(removed.profileId, 'admin', memberCookie), 403);
    await step(setRole(stranger.admin.profileId, 'member', adminCookie), 404);
    await step(setRole('not-a-uuid', 'member', adminCookie), 404);
    await step(setRole(PANEL_UNKNOWN_ID, 'admin', adminCookie), 404);
    await step(setRole(member.profileId, 'admin'), 401);
    expectEnvelope(
      await step(setRole(stranger.admin.profileId, 'member', strangerCookie), 409),
      409,
      'LAST_ADMIN',
    );

    // E-13: переименование; повтор; невалидные тела (пустое, управляющий символ, длиннее 80);
    // member; без сессии.
    await step(rename(PANEL_RENAMED, adminCookie), 200);
    await step(rename(PANEL_RENAMED, adminCookie), 200);
    await step(rename('   ', adminCookie), 400);
    await step(rename(`${PANEL_REJECTED}\u0000`, adminCookie), 400);
    await step(rename(PANEL_REJECTED.repeat(4), adminCookie), 400);
    await step(rename(PANEL_REJECTED, memberCookie), 403);
    await step(rename(PANEL_REJECTED), 401);

    // E-12: member; чужая семья; не-UUID; без сессии; единственный admin удаляет себя;
    // удаление участника с данными; повтор; самоудаление второго admin; их cookie не действуют.
    await step(send('DELETE', memberPath(removed.profileId), { cookie: memberCookie }), 403);
    await step(send('DELETE', memberPath(stranger.admin.profileId), { cookie: adminCookie }), 404);
    await step(send('DELETE', memberPath('not-a-uuid'), { cookie: adminCookie }), 404);
    await step(send('DELETE', memberPath(removed.profileId)), 401);
    expectEnvelope(
      await step(
        send('DELETE', memberPath(stranger.admin.profileId), { cookie: strangerCookie }),
        409,
      ),
      409,
      'LAST_ADMIN',
    );
    await step(send('DELETE', memberPath(removed.profileId), { cookie: adminCookie }), 204);
    await step(send('DELETE', memberPath(removed.profileId), { cookie: adminCookie }), 404);
    await step(send('GET', '/api/me', { cookie: removedCookie }), 401);
    await step(send('DELETE', memberPath(second.profileId), { cookie: secondCookie }), 204);
    await step(send('GET', '/api/me', { cookie: secondCookie }), 401);
    await step(send('GET', '/api/family/members', { cookie: adminCookie }), 200);

    // Каждый запрос дошёл до логгера: без этого отсутствие секретов ничего не доказывает.
    const lines = loggedLines();
    const incoming = lines.filter((line) => line.req !== undefined);
    const routes = new Set(incoming.map((line) => `${line.req?.method} ${line.req?.url}`));

    expect(incoming.length).toBe(requests);
    expect(lines.filter((line) => line.msg === 'request completed').length).toBe(requests);
    for (const route of [
      'GET /api/invitations',
      `GET ${cursorUrl}`,
      `PUT ${rolePath(member.profileId)}`,
      `PUT ${rolePath(stranger.admin.profileId)}`,
      'PATCH /api/family',
      `DELETE ${memberPath(removed.profileId)}`,
      `DELETE ${memberPath(second.profileId)}`,
      `DELETE ${memberPath(stranger.admin.profileId)}`,
      `POST /api/wishlists/${removedList.id}/shares`,
      `POST /api/wishlists/${removedList.id}/link`,
    ]) {
      expect(routes.has(route), `запрос ${route} в логе`).toBe(true);
    }

    expectNoSecrets({
      email: Object.values(users).map((user) => user.email),
      пароль: [password],
      'отображаемое имя': Object.values(users).map((user) => user.displayName),
      'название семьи': [PANEL_FAMILY, PANEL_RENAMED, PANEL_REJECTED, PANEL_STRANGER_FAMILY],
      'токен приглашения': invitations.flatMap((invitation) => [
        invitation.token,
        invitation.tokenHash,
      ]),
      'ссылка сброса': [resetLink.url, resetToken],
      'ссылка вишлиста': [shareUrl, shareToken, ...shareHashes],
      'название вишлиста': [PANEL_WISHLIST_TITLE],
      'cookie сессии': [
        adminCookie,
        secondCookie,
        memberCookie,
        removedCookie,
        strangerCookie,
      ].flatMap(cookieForms),
      'поддельная cookie': [PANEL_BOGUS_SESSION],
      'токен сессии из БД': sessionTokens,
    });
  });
});

// F8 T067 (specs/007-child-profiles/tasks.md T067; spec.md FR-038; research.md R-13; N-PRV-03, C14).
// Роуты детских профилей CH-1…CH-5 и роуты выбранного профиля W-1, W-2, L-12, L-14 с заголовком
// `X-Profile-Id` ребёнка, включая отказы 400, 401, 404, 409. Уникальные фиктивные значения
// ищутся в выводе логгера приложения на уровне `trace` и в `console.*`.
const CHILD_ADMIN_EMAIL = 'leak-t067-admin@example.test';
const CHILD_MEMBER_EMAIL = 'leak-t067-member@example.test';
const CHILD_RECIPIENT_EMAIL = 'leak-t067-recipient@example.test';
const CHILD_STRANGER_EMAIL = 'leak-t067-stranger@example.test';
const CHILD_BOGUS_SESSION_TOKEN = 'leak-t067-bogus-session-token-000000';
const CHILD_UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

describe('F8 T067 CH-1…CH-5 и W-1, W-2, L-12, L-14 с X-Profile-Id ребёнка: в логах нет email, cookie, токенов сессии, адреса и токена ссылки (FR-038, N-PRV-03, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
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
    await resetDb(ctx.db);
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    options: { cookie?: string; payload?: object; profileId?: string } = {},
  ) {
    const headers: Record<string, string> = {};

    if (method !== 'GET') headers.origin = ctx.config.appUrl;
    if (options.cookie) headers.cookie = options.cookie;
    if (options.profileId) headers[SELECTED_PROFILE_HEADER] = options.profileId;

    return ctx.app.inject({
      method,
      url,
      headers,
      remoteAddress: nextIp(),
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    });
  }

  function outputs(): Record<string, string> {
    return {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
  }

  function loggedLines() {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { msg?: string; req?: { method?: string; url?: string } });
  }

  function expectNoSecrets(secrets: Record<string, string[]>) {
    for (const [name, output] of Object.entries(outputs())) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          expect(value).not.toBe('');
          // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
          expect(output.includes(value), `${name}: найдено значение «${kind}» №${index + 1}`).toBe(
            false,
          );
        }
      }
    }
  }

  it(
    'F8 T067 FR-038, N-PRV-03, C14: CH-1…CH-5, W-1, W-2, L-12, L-14 с X-Profile-Id ребёнка и отказы 400, 401, 404, 409 — в логах и console нет email, значений cookie, токенов сессии, адреса и токена ссылки L-14 и его хеша',
    { timeout: 60_000 },
    async () => {
      const { family, admin } = await createFamily(ctx, { admin: { email: CHILD_ADMIN_EMAIL } });
      const member = await addMember(ctx, family, { email: CHILD_MEMBER_EMAIL });
      const recipient = await addMember(ctx, family, { email: CHILD_RECIPIENT_EMAIL });
      const stranger = await createFamily(ctx, { admin: { email: CHILD_STRANGER_EMAIL } });

      const adminCookie = await sessionCookie(ctx, admin);
      const memberCookie = await sessionCookie(ctx, member);
      const recipientCookie = await sessionCookie(ctx, recipient);
      const strangerCookie = await sessionCookie(ctx, stranger.admin);
      const cookieName = adminCookie.slice(0, adminCookie.indexOf('='));
      const bogusCookie = `${cookieName}=${CHILD_BOGUS_SESSION_TOKEN}.leak-t067-bogus-signature`;

      let requests = 0;
      const step = async (response: Promise<TestResponse>, status: number) => {
        requests += 1;
        const result = await response;

        expect(result.statusCode, `${result.statusCode} вместо ${status}`).toBe(status);

        return result;
      };
      const children = '/api/family/children';

      // CH-2: создание, управляющий — admin; управляющий из другой семьи; тело без имени;
      // без сессии; поддельная cookie.
      const child = (
        await step(
          send('POST', children, {
            cookie: adminCookie,
            payload: { displayName: 'Leak T067 child', managerProfileId: admin.profileId },
          }),
          201,
        )
      ).json<ChildProfile>();
      await step(
        send('POST', children, {
          cookie: adminCookie,
          payload: { displayName: 'Leak T067', managerProfileId: stranger.admin.profileId },
        }),
        404,
      );
      await step(
        send('POST', children, {
          cookie: adminCookie,
          payload: { managerProfileId: admin.profileId },
        }),
        400,
      );
      await step(
        send('POST', children, {
          payload: { displayName: 'Leak T067', managerProfileId: admin.profileId },
        }),
        401,
      );
      await step(
        send('POST', children, {
          cookie: bogusCookie,
          payload: { displayName: 'Leak T067', managerProfileId: admin.profileId },
        }),
        401,
      );
      const childPath = `${children}/${child.id}`;

      // CH-1: admin и member; поддельная cookie.
      await step(send('GET', children, { cookie: adminCookie }), 200);
      await step(send('GET', children, { cookie: memberCookie }), 200);
      await step(send('GET', children, { cookie: bogusCookie }), 401);

      // CH-3: admin; не UUID; ребёнок другой семьи.
      await step(
        send('PATCH', childPath, { cookie: adminCookie, payload: { displayName: 'Leak T067 r' } }),
        200,
      );
      await step(
        send('PATCH', `${children}/not-a-uuid`, {
          cookie: adminCookie,
          payload: { displayName: 'Leak T067 r' },
        }),
        404,
      );
      await step(
        send('PATCH', childPath, {
          cookie: strangerCookie,
          payload: { displayName: 'Leak T067 r' },
        }),
        404,
      );

      // W-2 и W-1 с заголовком ребёнка; не управляющий; неизвестный профиль; не UUID.
      await step(
        send('POST', '/api/wishes', {
          cookie: adminCookie,
          profileId: child.id,
          payload: { title: 'Leak T067 wish' },
        }),
        201,
      );
      await step(
        send('POST', '/api/wishes', {
          cookie: memberCookie,
          profileId: child.id,
          payload: { title: 'Leak T067 wish' },
        }),
        404,
      );
      await step(send('GET', '/api/wishes', { cookie: adminCookie, profileId: child.id }), 200);
      await step(
        send('GET', '/api/wishes', { cookie: adminCookie, profileId: CHILD_UNKNOWN_ID }),
        404,
      );
      await step(send('GET', '/api/wishes', { cookie: adminCookie, profileId: 'not-a-uuid' }), 404);
      await step(send('GET', '/api/wishes', { cookie: strangerCookie, profileId: child.id }), 404);

      // L-12 с заголовком ребёнка: получатель — взрослый не управляющий; управляющий — 404;
      // не управляющий; без сессии.
      const list = await createWishlist(ctx, { family, profileId: child.id });
      const base = `/api/wishlists/${list.id}`;
      await step(
        send('POST', `${base}/shares`, {
          cookie: adminCookie,
          profileId: child.id,
          payload: { profileIds: [recipient.profileId] },
        }),
        204,
      );
      await step(
        send('POST', `${base}/shares`, {
          cookie: adminCookie,
          profileId: child.id,
          payload: { profileIds: [admin.profileId] },
        }),
        404,
      );
      await step(
        send('POST', `${base}/shares`, {
          cookie: memberCookie,
          profileId: child.id,
          payload: { profileIds: [recipient.profileId] },
        }),
        404,
      );
      await step(
        send('POST', `${base}/shares`, {
          profileId: child.id,
          payload: { profileIds: [recipient.profileId] },
        }),
        401,
      );

      // L-14 с заголовком ребёнка: выпуск, перевыпуск; не управляющий; поддельная cookie.
      const linkUrls: string[] = [];
      for (let issue = 0; issue < 2; issue += 1) {
        const created = (
          await step(
            send('POST', `${base}/link`, { cookie: adminCookie, profileId: child.id }),
            201,
          )
        ).json<ShareLinkCreated>();
        linkUrls.push(created.url);
      }
      await step(
        send('POST', `${base}/link`, { cookie: recipientCookie, profileId: child.id }),
        404,
      );
      await step(send('POST', `${base}/link`, { cookie: bogusCookie, profileId: child.id }), 401);

      // CH-4: управляющий — member; профиль другой семьи; не UUID. Прежний управляющий теряет
      // область ребёнка (FR-016), новый получает.
      await step(
        send('PUT', `${childPath}/manager`, {
          cookie: adminCookie,
          payload: { managerProfileId: member.profileId },
        }),
        200,
      );
      await step(
        send('PUT', `${childPath}/manager`, {
          cookie: adminCookie,
          payload: { managerProfileId: stranger.admin.profileId },
        }),
        404,
      );
      await step(
        send('PUT', `${children}/not-a-uuid/manager`, {
          cookie: adminCookie,
          payload: { managerProfileId: member.profileId },
        }),
        404,
      );
      await step(send('GET', '/api/wishes', { cookie: adminCookie, profileId: child.id }), 404);
      await step(send('GET', '/api/wishes', { cookie: memberCookie, profileId: child.id }), 200);

      // CH-2 сверх лимита: в семье 20 детских профилей — 409.
      for (let index = 1; index < CHILD_PROFILES_MAX; index += 1) {
        await createChildProfile(ctx, family, admin);
      }
      await step(
        send('POST', children, {
          cookie: adminCookie,
          payload: { displayName: 'Leak T067 over', managerProfileId: admin.profileId },
        }),
        409,
      );

      // Хеши ссылок — до CH-5: каскад удаляет вишлист ребёнка вместе со ссылками.
      const linkRows = await ctx.db.select({ hash: shareLink.tokenHash }).from(shareLink);
      expect(linkRows).toHaveLength(2);

      // CH-5: удаление; повторное; ребёнок другой семьи; без сессии.
      await step(send('DELETE', childPath, { cookie: strangerCookie }), 404);
      await step(send('DELETE', childPath), 401);
      await step(send('DELETE', childPath, { cookie: adminCookie }), 204);
      await step(send('DELETE', childPath, { cookie: adminCookie }), 404);

      const sessionRows = await ctx.db.select({ token: session.token }).from(session);
      const tokens = linkUrls.map(tokenOf);

      expect(sessionRows.length).toBeGreaterThanOrEqual(4);
      expect(new Set(tokens).size).toBe(2);

      // Каждый запрос дошёл до логгера: без этого отсутствие секретов ничего не доказывает.
      const lines = loggedLines();
      const incoming = lines.filter((line) => line.req !== undefined);
      const routes = new Set(incoming.map((line) => `${line.req?.method} ${line.req?.url}`));

      expect(incoming.length).toBe(requests);
      expect(lines.filter((line) => line.msg === 'request completed').length).toBe(requests);
      for (const route of [
        `GET ${children}`,
        `POST ${children}`,
        `PATCH ${childPath}`,
        `PUT ${childPath}/manager`,
        `DELETE ${childPath}`,
        'GET /api/wishes',
        'POST /api/wishes',
        `POST ${base}/shares`,
        `POST ${base}/link`,
      ]) {
        expect(routes.has(route), `запрос ${route} в логе`).toBe(true);
      }

      expectNoSecrets({
        email: [CHILD_ADMIN_EMAIL, CHILD_MEMBER_EMAIL, CHILD_RECIPIENT_EMAIL, CHILD_STRANGER_EMAIL],
        'cookie сессии': [adminCookie, memberCookie, recipientCookie, strangerCookie].flatMap(
          cookieForms,
        ),
        'поддельная cookie': [CHILD_BOGUS_SESSION_TOKEN],
        'токен сессии из БД': sessionRows.map((row) => row.token),
        'адрес ссылки L-14': linkUrls,
        'токен ссылки L-14': tokens,
        'хеш токена ссылки': [
          ...tokens.map(invitationTokenHash),
          ...linkRows.map((row) => row.hash),
        ],
      });
    },
  );
});

// F15 T015, T047 (specs/008-event-reminders/tasks.md; research.md R-10; N-PRV-03, C14). RM-1, RM-2: в
// журнале — метод, URL с `today` (RM-1) или `eventId` (RM-2) и код; тела RM-2, имён, названий события и вишлиста, email и cookie нет. Уникальные
// фиктивные значения ищутся в выводе логгера приложения на уровне `trace` и в `console.*`.
const REMINDER_OWNER_EMAIL = 'leak-f15-owner@example.test';
const REMINDER_RECIPIENT_EMAIL = 'leak-f15-recipient@example.test';
const REMINDER_OWNER_NAME = 'leak-f15-owner-name';
const REMINDER_RECIPIENT_NAME = 'leak-f15-recipient-name';
const REMINDER_FAMILY_NAME = 'leak-f15-family-name';
const REMINDER_EVENT_TITLE = 'leak-f15-event-title';
const REMINDER_WISHLIST_TITLE = 'leak-f15-wishlist-title';
const REMINDER_BOGUS_SESSION_TOKEN = 'leak-f15-bogus-session-token-000000';

describe('F15 T015, T047 RM-1 GET /api/reminders, RM-2 POST /api/reminders/:eventId/hide: в логах нет имён, названий, email и cookie (R-10, N-PRV-03, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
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
    await resetDb(ctx.db);
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function getReminders(query: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/reminders${query}`,
      headers: cookie ? { cookie } : {},
      remoteAddress: nextIp(),
    });
  }

  function hide(
    eventId: string,
    payload: object,
    { cookie, origin = ctx.config.appUrl }: { cookie?: string; origin?: string } = {},
  ) {
    return ctx.app.inject({
      method: 'POST',
      url: `/api/reminders/${eventId}/hide`,
      headers: { origin, ...(cookie ? { cookie } : {}) },
      remoteAddress: nextIp(),
      payload,
    });
  }

  function outputs(): Record<string, string> {
    return {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
  }

  function loggedLines() {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { msg?: string; req?: { method?: string; url?: string } });
  }

  function expectNoSecrets(secrets: Record<string, string[]>) {
    for (const [name, output] of Object.entries(outputs())) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          expect(value).not.toBe('');
          // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
          expect(output.includes(value), `${name}: найдено значение «${kind}» №${index + 1}`).toBe(
            false,
          );
        }
      }
    }
  }

  // Владелец и получатель открытого вишлиста с событием 2027-02-28; все значения уникальны.
  async function setup() {
    const { family, admin: owner } = await createFamily(ctx, {
      familyName: REMINDER_FAMILY_NAME,
      admin: { email: REMINDER_OWNER_EMAIL, displayName: REMINDER_OWNER_NAME },
    });
    const recipient = await addMember(ctx, family, {
      email: REMINDER_RECIPIENT_EMAIL,
      displayName: REMINDER_RECIPIENT_NAME,
    });
    const event = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      title: REMINDER_EVENT_TITLE,
      date: '2027-02-28',
      yearly: false,
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      eventId: event.id,
      title: REMINDER_WISHLIST_TITLE,
    });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
    const cookie = await sessionCookie(ctx, recipient);
    const cookieName = cookie.slice(0, cookie.indexOf('='));
    const bogusCookie = `${cookieName}=${REMINDER_BOGUS_SESSION_TOKEN}.leak-f15-bogus-signature`;

    return { event, cookie, bogusCookie };
  }

  it('F15 T015 R-10, N-PRV-03, C14: RM-1 с напоминанием и без, отказы 400, 401 — в логах и console нет имён, названий события и вишлиста, email, значений cookie и токенов сессии', async () => {
    const { cookie, bogusCookie } = await setup();

    const due = await getReminders('?today=2027-02-14', cookie);
    expect(due.statusCode).toBe(200);
    // Значения действительно прошли через роут: без этого их отсутствие в логе ничего не доказывает.
    for (const value of [REMINDER_EVENT_TITLE, REMINDER_WISHLIST_TITLE, REMINDER_OWNER_NAME]) {
      expect(due.body).toContain(value);
    }
    expect((await getReminders('?today=2027-01-01', cookie)).statusCode).toBe(200);
    expect((await getReminders('', cookie)).statusCode).toBe(400);
    expect((await getReminders('?today=2027-02-14')).statusCode).toBe(401);
    expect((await getReminders('?today=2027-02-14', bogusCookie)).statusCode).toBe(401);

    const sessionRows = await ctx.db.select({ token: session.token }).from(session);
    expect(sessionRows.length).toBeGreaterThanOrEqual(1);

    // Каждый запрос дошёл до логгера.
    const lines = loggedLines();
    expect(
      lines.filter((line) => line.req !== undefined).map((l) => `${l.req?.method} ${l.req?.url}`),
    ).toEqual([
      'GET /api/reminders?today=2027-02-14',
      'GET /api/reminders?today=2027-01-01',
      'GET /api/reminders',
      'GET /api/reminders?today=2027-02-14',
      'GET /api/reminders?today=2027-02-14',
    ]);
    expect(lines.filter((line) => line.msg === 'request completed')).toHaveLength(5);

    expectNoSecrets({
      email: [REMINDER_OWNER_EMAIL, REMINDER_RECIPIENT_EMAIL],
      имя: [REMINDER_OWNER_NAME, REMINDER_RECIPIENT_NAME, REMINDER_FAMILY_NAME],
      'название события': [REMINDER_EVENT_TITLE],
      'название вишлиста': [REMINDER_WISHLIST_TITLE],
      'cookie сессии': cookieForms(cookie),
      'поддельная cookie': [REMINDER_BOGUS_SESSION_TOKEN],
      'токен сессии из БД': sessionRows.map((row) => row.token),
    });
  });

  it('F15 T047 R-10, N-PRV-03, C14: RM-2 — 204, 404, 400, 401, 403 — в логах и console только метод, URL и код: нет имён, названий, email, cookie и тела запроса', async () => {
    const { event, cookie, bogusCookie } = await setup();
    // Дата встречается только в теле RM-2: в URL её нет.
    const body = { today: '2027-02-14', occurrenceDate: '2027-02-28' };
    const invalid = { today: 'leak-f15-body-today', occurrenceDate: '2027-02-28' };
    const foreignOrigin = 'https://evil.example.com';
    const unknownId = '00000000-0000-4000-8000-000000000000';

    expect((await hide(event.id, body, { cookie })).statusCode).toBe(204);
    expect((await hide(unknownId, body, { cookie })).statusCode).toBe(404);
    expect((await hide(event.id, invalid, { cookie })).statusCode).toBe(400);
    expect((await hide(event.id, body)).statusCode).toBe(401);
    expect((await hide(event.id, body, { cookie: bogusCookie })).statusCode).toBe(401);
    expect((await hide(event.id, body, { cookie, origin: foreignOrigin })).statusCode).toBe(403);

    const sessionRows = await ctx.db.select({ token: session.token }).from(session);
    expect(sessionRows.length).toBeGreaterThanOrEqual(1);

    const url = `POST /api/reminders/${event.id}/hide`;
    const lines = loggedLines();
    expect(
      lines.filter((line) => line.req !== undefined).map((l) => `${l.req?.method} ${l.req?.url}`),
    ).toEqual([url, `POST /api/reminders/${unknownId}/hide`, url, url, url, url]);
    expect(lines.filter((line) => line.msg === 'request completed')).toHaveLength(6);

    expectNoSecrets({
      'тело RM-2': [body.today, body.occurrenceDate, invalid.today],
      email: [REMINDER_OWNER_EMAIL, REMINDER_RECIPIENT_EMAIL],
      имя: [REMINDER_OWNER_NAME, REMINDER_RECIPIENT_NAME, REMINDER_FAMILY_NAME],
      'название события': [REMINDER_EVENT_TITLE],
      'название вишлиста': [REMINDER_WISHLIST_TITLE],
      'cookie сессии': cookieForms(cookie),
      'поддельная cookie': [REMINDER_BOGUS_SESSION_TOKEN],
      'токен сессии из БД': sessionRows.map((row) => row.token),
    });
  });
});

// F14 T023, T059 (specs/009-updates-feed/tasks.md; research.md R-13, «Журнал»; N-PRV-03, C14). FD-1 и роуты,
// которые пишут ленту (W-4, W-5, L-7, L-8): в журнале — метод, URL и код. URL FD-1 содержит курсор —
// время и uuid; имён, названий, email и cookie нет.
const FEED_OWNER_EMAIL = 'leak-f14-owner@example.test';
const FEED_RECIPIENT_EMAIL = 'leak-f14-recipient@example.test';
const FEED_OWNER_NAME = 'leak-f14-owner-name';
const FEED_RECIPIENT_NAME = 'leak-f14-recipient-name';
const FEED_FAMILY_NAME = 'leak-f14-family-name';
const FEED_WISHLIST_TITLE = 'leak-f14-wishlist-title';
const FEED_WISH_TITLE = 'leak-f14-wish-title';
const FEED_WISH_RENAMED = 'leak-f14-wish-renamed';
const FEED_ADDED_TITLE = 'leak-f14-added-title';
const FEED_BOGUS_CURSOR = 'leak-f14-bogus-cursor';
const FEED_BOGUS_AS_OF = 'leak-f14-bogus-as-of';
const FEED_BOGUS_SESSION_TOKEN = 'leak-f14-bogus-session-token-000000';

describe('F14 T023, T059 FD-1…FD-3 и запись ленты: в логах нет имён, названий, email и cookie (R-13, N-PRV-03, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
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
    await resetDb(ctx.db);
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function request(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    cookie?: string,
    payload?: object,
  ) {
    return ctx.app.inject({
      method,
      url,
      headers: { origin: ctx.config.appUrl, ...(cookie ? { cookie } : {}) },
      remoteAddress: nextIp(),
      ...(payload ? { payload } : {}),
    });
  }

  // В журнале и console нет значений `secrets`.
  function expectNoLeaks(secrets: Record<string, string[]>): void {
    const outputs = {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
    for (const [name, output] of Object.entries(outputs)) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          expect(value).not.toBe('');
          // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
          expect(output.includes(value), `${name}: найдено значение «${kind}» №${index + 1}`).toBe(
            false,
          );
        }
      }
    }
  }

  it('F14 T023 R-13, N-PRV-03, C14: W-4, L-7, L-8, W-5 → FD-1 (две страницы) и отказы 400, 401 — в логах и console нет имён, названий вишлиста и желаний, email, значений cookie и токенов сессии', async () => {
    const { family, admin: owner } = await createFamily(ctx, {
      familyName: FEED_FAMILY_NAME,
      admin: { email: FEED_OWNER_EMAIL, displayName: FEED_OWNER_NAME },
    });
    const recipient = await addMember(ctx, family, {
      email: FEED_RECIPIENT_EMAIL,
      displayName: FEED_RECIPIENT_NAME,
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: FEED_WISHLIST_TITLE,
    });
    const pool = { family, profileId: owner.profileId };
    const wish = await createWish(ctx, { ...pool, title: FEED_WISH_TITLE });
    const added = await createWish(ctx, { ...pool, title: FEED_ADDED_TITLE });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    // Давний доступ: записи «вам открыли вишлист» нет (tasks.md, «Правила выполнения»).
    await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: recipient.profileId,
      createdAt: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000),
    });
    // Записи для второй страницы; роуты добавят к ним более новые.
    for (let index = 0; index < FEED_PAGE_SIZE; index += 1) {
      const removed = await createWish(ctx, { ...pool, deletedAt: new Date() });
      await createFeedEntry(ctx, {
        family,
        wishlistId: list.id,
        wishId: removed.id,
        profileId: recipient.profileId,
        type: 'wish_removed',
        wishTitle: FEED_WISH_TITLE,
        createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
      });
    }
    const ownerCookie = await sessionCookie(ctx, owner);
    const cookie = await sessionCookie(ctx, recipient);
    const cookieName = cookie.slice(0, cookie.indexOf('='));
    const bogusCookie = `${cookieName}=${FEED_BOGUS_SESSION_TOKEN}.leak-f14-bogus-signature`;

    const wishUrl = `/api/wishes/${wish.id}`;
    const itemsUrl = `/api/wishlists/${list.id}/wishes`;
    const body = { title: FEED_WISH_RENAMED };
    expect((await request('PUT', wishUrl, ownerCookie, body)).statusCode).toBe(200);
    const adding = await request('POST', itemsUrl, ownerCookie, { wishIds: [added.id] });
    expect(adding.statusCode).toBe(204);

    const first = await request('GET', '/api/feed', cookie);
    expect(first.statusCode).toBe(200);
    // Значения действительно прошли через роут: без этого их отсутствие в логе ничего не доказывает.
    for (const value of [
      FEED_WISH_RENAMED,
      FEED_ADDED_TITLE,
      FEED_WISHLIST_TITLE,
      FEED_OWNER_NAME,
    ]) {
      expect(first.body.includes(value)).toBe(true);
    }
    const { nextCursor } = first.json<FeedResponse>();
    expect(nextCursor).not.toBeNull();
    const nextUrl = `/api/feed?cursor=${nextCursor}`;
    expect((await request('GET', nextUrl, cookie)).statusCode).toBe(200);

    expect((await request('DELETE', `${itemsUrl}/${wish.id}`, ownerCookie)).statusCode).toBe(204);
    expect((await request('DELETE', wishUrl, ownerCookie)).statusCode).toBe(204);

    const badUrl = `/api/feed?cursor=${FEED_BOGUS_CURSOR}`;
    const rejected = await request('GET', badUrl, cookie);
    expect(rejected.statusCode).toBe(400);
    expect(rejected.body).not.toContain(FEED_BOGUS_CURSOR);
    expect((await request('GET', '/api/feed')).statusCode).toBe(401);
    expect((await request('GET', '/api/feed', bogusCookie)).statusCode).toBe(401);

    const sessionRows = await ctx.db.select({ token: session.token }).from(session);
    expect(sessionRows.length).toBeGreaterThanOrEqual(2);

    // Каждый запрос дошёл до логгера; ошибок нет.
    const lines = chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map(
        (line) =>
          JSON.parse(line) as {
            level: number;
            msg?: string;
            req?: { method?: string; url?: string };
          },
      );
    expect(
      lines.filter((line) => line.req !== undefined).map((l) => `${l.req?.method} ${l.req?.url}`),
    ).toEqual([
      `PUT ${wishUrl}`,
      `POST ${itemsUrl}`,
      'GET /api/feed',
      `GET ${nextUrl}`,
      `DELETE ${itemsUrl}/${wish.id}`,
      `DELETE ${wishUrl}`,
      `GET ${badUrl}`,
      'GET /api/feed',
      'GET /api/feed',
    ]);
    expect(lines.filter((line) => line.msg === 'request completed')).toHaveLength(9);
    expect(lines.filter((line) => line.level >= 50)).toEqual([]);

    expectNoLeaks({
      email: [FEED_OWNER_EMAIL, FEED_RECIPIENT_EMAIL],
      имя: [FEED_OWNER_NAME, FEED_RECIPIENT_NAME, FEED_FAMILY_NAME],
      'название вишлиста': [FEED_WISHLIST_TITLE],
      'название желания': [FEED_WISH_TITLE, FEED_WISH_RENAMED, FEED_ADDED_TITLE],
      'cookie сессии': [...cookieForms(cookie), ...cookieForms(ownerCookie)],
      'поддельная cookie': [FEED_BOGUS_SESSION_TOKEN],
      'токен сессии из БД': sessionRows.map((row) => row.token),
    });
  });

  it('F14 T059 R-13, N-PRV-03, C14: FD-2 и FD-3 — успех, 400, 401, 403 — в логах и console нет имён, названий, email, cookie и неверного значения тела', async () => {
    const { family, admin: owner } = await createFamily(ctx, {
      familyName: FEED_FAMILY_NAME,
      admin: { email: FEED_OWNER_EMAIL, displayName: FEED_OWNER_NAME },
    });
    const recipient = await addMember(ctx, family, {
      email: FEED_RECIPIENT_EMAIL,
      displayName: FEED_RECIPIENT_NAME,
    });
    const pool = { family, profileId: owner.profileId };
    const list = await createWishlist(ctx, { ...pool, title: FEED_WISHLIST_TITLE });
    const wish = await createWish(ctx, { ...pool, title: FEED_WISH_TITLE });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    const { profileId } = recipient;
    await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId,
      createdAt: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000),
    });
    await createFeedEntry(ctx, { family, wishlistId: list.id, wishId: wish.id, profileId });
    const cookie = await sessionCookie(ctx, recipient);
    const cookieName = cookie.slice(0, cookie.indexOf('='));
    const bogusCookie = `${cookieName}=${FEED_BOGUS_SESSION_TOKEN}.leak-f14-bogus-signature`;
    const countUrl = '/api/feed/count';
    const viewedUrl = '/api/feed/viewed';
    const body = { asOf: '2026-02-14T09:30:00.120Z' };

    const counted = await request('GET', countUrl, cookie);
    expect(counted.statusCode).toBe(200);
    expect(counted.json<unknown>()).toEqual({ count: 1 });
    expect((await request('PUT', viewedUrl, cookie, body)).statusCode).toBe(204);
    const rejected = await request('PUT', viewedUrl, cookie, { asOf: FEED_BOGUS_AS_OF });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.body).not.toContain(FEED_BOGUS_AS_OF);
    expect((await request('GET', countUrl, bogusCookie)).statusCode).toBe(401);
    expect((await request('PUT', viewedUrl, bogusCookie, body)).statusCode).toBe(401);
    const foreign = await ctx.app.inject({
      method: 'PUT',
      url: viewedUrl,
      headers: { origin: 'https://evil.example.com', cookie },
      remoteAddress: nextIp(),
      payload: body,
    });
    expect(foreign.statusCode).toBe(403);

    const sessionRows = await ctx.db.select({ token: session.token }).from(session);
    expect(sessionRows.length).toBeGreaterThanOrEqual(1);
    const lines = chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { level: number; msg?: string });
    // Каждый запрос дошёл до логгера; ошибок нет.
    expect(lines.filter((line) => line.msg === 'request completed')).toHaveLength(6);
    expect(lines.filter((line) => line.level >= 50)).toEqual([]);

    expectNoLeaks({
      email: [FEED_OWNER_EMAIL, FEED_RECIPIENT_EMAIL],
      имя: [FEED_OWNER_NAME, FEED_RECIPIENT_NAME, FEED_FAMILY_NAME],
      'название вишлиста': [FEED_WISHLIST_TITLE],
      'название желания': [FEED_WISH_TITLE],
      'неверное значение тела': [FEED_BOGUS_AS_OF],
      'cookie сессии': cookieForms(cookie),
      'поддельная cookie': [FEED_BOGUS_SESSION_TOKEN],
      'токен сессии из БД': sessionRows.map((row) => row.token),
    });
  });
});

// F6 T026 (specs/010-reservations/tasks.md; N-PRV-03, FR-031, C14). SH-3, RS-1, RS-3: в журнале —
// метод, URL и код; имён участников и гостя, названий, email, cookie и тела RS-1 нет. Уникальные
// фиктивные значения ищутся в выводе логгера приложения на уровне `trace` и в `console.*`.
const RESERVATION_EMAILS = {
  owner: 'leak-f6-owner@example.test',
  giver: 'leak-f6-giver@example.test',
  second: 'leak-f6-second@example.test',
  outsider: 'leak-f6-outsider@example.test',
};
const RESERVATION_NAMES = {
  owner: 'leak-f6-owner-name',
  giver: 'leak-f6-giver-name',
  second: 'leak-f6-second-name',
  outsider: 'leak-f6-outsider-name',
};
const RESERVATION_FAMILY_NAME = 'leak-f6-family-name';
const RESERVATION_GUEST_NAME = 'leak-f6-guest-name';
const RESERVATION_WISH_TITLE = 'leak-f6-wish-title';
const RESERVATION_WISHLIST_TITLE = 'leak-f6-wishlist-title';
const RESERVATION_BOGUS_SESSION_TOKEN = 'leak-f6-bogus-session-token-000000';

describe('F6 T026 SH-3, RS-1, RS-3: в логах нет имён, названий, email, cookie и тела запроса (FR-031, N-PRV-03, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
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
    await resetDb(ctx.db);
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    {
      cookie,
      payload,
      origin = ctx.config.appUrl,
      profileId,
    }: { cookie?: string; payload?: object; origin?: string; profileId?: string } = {},
  ) {
    return ctx.app.inject({
      method,
      url,
      headers: {
        origin,
        ...(cookie ? { cookie } : {}),
        ...(profileId === undefined ? {} : { [SELECTED_PROFILE_HEADER]: profileId }),
      },
      remoteAddress: nextIp(),
      ...(payload === undefined ? {} : { payload }),
    });
  }

  function outputs(): Record<string, string> {
    return {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };
  }

  function loggedLines() {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { msg?: string; req?: { method?: string; url?: string } });
  }

  function expectNoSecrets(secrets: Record<string, string[]>) {
    for (const [name, output] of Object.entries(outputs())) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          expect(value).not.toBe('');
          // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
          expect(output.includes(value), `${name}: найдено значение «${kind}» №${index + 1}`).toBe(
            false,
          );
        }
      }
    }
  }

  it('F6 T026 N-PRV-03, FR-031, C14: SH-3, RS-1, RS-3 — успех и отказы 400, 401, 403, 404, 409 — в логах и console только метод, URL и код', async () => {
    const { family, admin: owner } = await createFamily(ctx, {
      familyName: RESERVATION_FAMILY_NAME,
      admin: { email: RESERVATION_EMAILS.owner, displayName: RESERVATION_NAMES.owner },
    });
    const [giver, second, outsider] = [
      await addMember(ctx, family, {
        email: RESERVATION_EMAILS.giver,
        displayName: RESERVATION_NAMES.giver,
      }),
      await addMember(ctx, family, {
        email: RESERVATION_EMAILS.second,
        displayName: RESERVATION_NAMES.second,
      }),
      await addMember(ctx, family, {
        email: RESERVATION_EMAILS.outsider,
        displayName: RESERVATION_NAMES.outsider,
      }),
    ];
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: RESERVATION_WISHLIST_TITLE,
    });
    const wishes = [];
    for (const suffix of ['free', 'member', 'guest']) {
      const wish = await createWish(ctx, {
        family,
        profileId: owner.profileId,
        title: `${RESERVATION_WISH_TITLE}-${suffix}`,
      });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      wishes.push(wish);
    }
    const [free, byMember, byGuest] = wishes;
    if (!free || !byMember || !byGuest) throw new Error('желания не созданы');
    for (const { profileId } of [giver, second]) {
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId });
    }
    const own = await createReservation(ctx, { wish: byMember, reserver: giver });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    const guest = await createGuestReservation(ctx, {
      wish: byGuest,
      link,
      guestName: RESERVATION_GUEST_NAME,
    });
    const giverCookie = await sessionCookie(ctx, giver);
    const secondCookie = await sessionCookie(ctx, second);
    const outsiderCookie = await sessionCookie(ctx, outsider);
    const cookieName = giverCookie.slice(0, giverCookie.indexOf('='));
    const bogusCookie = `${cookieName}=${RESERVATION_BOGUS_SESSION_TOKEN}.leak-f6-bogus-signature`;
    const foreignOrigin = 'https://evil.example.com';
    const invalidWishId = 'leak-f6-body-wish-id';
    const unknownId = '00000000-0000-4000-8000-000000000000';

    const expectedLog: string[] = [];
    const step = async (
      method: 'GET' | 'POST' | 'DELETE',
      url: string,
      options: Parameters<typeof send>[2],
      status: number,
    ) => {
      expectedLog.push(`${method} ${url}`);
      const response = await send(method, url, options);
      expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(status);
      return response;
    };
    const post = (wishId: string, options: { cookie?: string; origin?: string }, status: number) =>
      step('POST', '/api/reservations', { ...options, payload: { wishId } }, status);
    const sharedUrl = `/api/shared-wishlists/${list.id}/reservations`;
    const ownUrl = `/api/reservations/${own.id}`;

    // SH-3: 200, 404, 401.
    const shown = await step('GET', sharedUrl, { cookie: giverCookie }, 200);
    // Брони прошли через роут: без этого отсутствие данных в логе ничего не доказывает.
    for (const id of [byMember.id, byGuest.id]) expect(shown.body).toContain(id);
    await step('GET', sharedUrl, { cookie: outsiderCookie }, 404);
    await step('GET', sharedUrl, {}, 401);
    await step('GET', sharedUrl, { cookie: bogusCookie }, 401);

    // RS-1: 204, повтор 204, занято участником и гостем 409, 404, 400, 401, 403.
    await post(free.id, { cookie: giverCookie }, 204);
    await post(free.id, { cookie: giverCookie }, 204);
    await post(byMember.id, { cookie: secondCookie }, 409);
    await post(byGuest.id, { cookie: secondCookie }, 409);
    await post(free.id, { cookie: outsiderCookie }, 404);
    await post(invalidWishId, { cookie: giverCookie }, 400);
    await post(free.id, {}, 401);
    await post(free.id, { cookie: giverCookie, origin: foreignOrigin }, 403);

    // RS-3: чужая 404, несуществующая 404, 401, 403, своя 204.
    await step('DELETE', ownUrl, { cookie: secondCookie }, 404);
    await step('DELETE', `/api/reservations/${unknownId}`, { cookie: giverCookie }, 404);
    await step('DELETE', ownUrl, {}, 401);
    await step('DELETE', ownUrl, { cookie: giverCookie, origin: foreignOrigin }, 403);
    await step('DELETE', ownUrl, { cookie: giverCookie }, 204);

    const sessionRows = await ctx.db.select({ token: session.token }).from(session);
    expect(sessionRows.length).toBeGreaterThanOrEqual(3);

    // Каждый запрос дошёл до логгера.
    const lines = loggedLines();
    expect(
      lines.filter((line) => line.req !== undefined).map((l) => `${l.req?.method} ${l.req?.url}`),
    ).toEqual(expectedLog);
    expect(lines.filter((line) => line.msg === 'request completed')).toHaveLength(
      expectedLog.length,
    );

    expectNoSecrets({
      'тело RS-1': [free.id, byMember.id, byGuest.id, invalidWishId],
      email: Object.values(RESERVATION_EMAILS),
      имя: [...Object.values(RESERVATION_NAMES), RESERVATION_FAMILY_NAME],
      'имя гостя': [RESERVATION_GUEST_NAME],
      'токен брони и его хеш': [guest.token, guest.reservation.guestTokenHash ?? ''],
      'название желания': [RESERVATION_WISH_TITLE],
      'название вишлиста': [RESERVATION_WISHLIST_TITLE],
      'cookie сессии': [giverCookie, secondCookie, outsiderCookie].flatMap(cookieForms),
      'поддельная cookie': [RESERVATION_BOGUS_SESSION_TOKEN],
      'токен сессии из БД': sessionRows.map((row) => row.token),
    });
  });

  // F9 T024. Источник: specs/011-gift-history/tasks.md T024; spec.md FR-046; contracts/api.md L-17,
  // L-4, L-7. Сбой перехода — `modules/archive/failure.test.ts`.
  it('F9 T024 FR-046, N-PRV-03, C14: переход, L-17, отказы WISHLIST_ARCHIVED, WISH_GIFTED, подаренное в RS-1 — в логах и console нет имён, названий, снимка события, токенов, email, cookie', async () => {
    const eventTitle = 'leak-f9-event-title';
    const newTitle = 'leak-f9-new-title';
    try {
      setDay(LONG_AGO);
      const { family, admin: owner } = await createFamily(ctx, {
        familyName: RESERVATION_FAMILY_NAME,
        admin: { email: RESERVATION_EMAILS.owner, displayName: RESERVATION_NAMES.owner },
      });
      const giver = await addMember(ctx, family, {
        email: RESERVATION_EMAILS.giver,
        displayName: RESERVATION_NAMES.giver,
      });
      const by = { family, profileId: owner.profileId };
      const wish = (suffix: string) =>
        createWish(ctx, { ...by, title: `${RESERVATION_WISH_TITLE}-${suffix}` });
      const [byMember, byGuest] = [await wish('member'), await wish('guest')];
      const dated = await createDatedList(ctx, {
        ...by,
        title: RESERVATION_WISHLIST_TITLE,
        eventTitle,
        wishes: [byMember, byGuest],
        recipients: [giver],
        link: true,
      });
      const active = await createDatedList(ctx, {
        ...by,
        title: RESERVATION_WISHLIST_TITLE,
        eventDate: null,
        recipients: [giver],
      });
      const createdAt = dayStart(LONG_AGO);
      await createReservation(ctx, { wish: byMember, reserver: giver, createdAt });
      const guest = await createGuestReservation(ctx, {
        wish: byGuest,
        link: dated.link!,
        guestName: RESERVATION_GUEST_NAME,
      });
      setDay(ARCHIVE_DAY);
      const cookie = await sessionCookie(ctx, owner);
      const giverCookie = await sessionCookie(ctx, giver);
      const requests: string[] = [];
      const step = async (
        method: 'GET' | 'POST' | 'PUT',
        url: string,
        options: { cookie?: string; payload?: object },
        status: number,
      ) => {
        requests.push(url);
        const response = await ctx.app.inject({
          method,
          url,
          headers: { origin: ctx.config.appUrl, ...(options.cookie ? { cookie } : {}) },
          remoteAddress: nextIp(),
          ...(options.payload === undefined ? {} : { payload: options.payload }),
        });
        expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(status);
        return response;
      };

      // Первый запрос выполняет переход; снимок события в ответе есть.
      const shown = await step('GET', '/api/wishlists/archive', { cookie }, 200);
      expect(shown.body).toContain(eventTitle);
      expect(await statusOf(ctx, dated.list.id)).toBe('archived');
      await step('GET', '/api/wishlists/archive', {}, 401);
      const query = `?cursor=${encodeURIComponent('leak-f9-cursor!')}`;
      await step('GET', `/api/wishlists/archive${query}`, { cookie }, 400);
      const url = `/api/wishlists/${dated.list.id}`;
      await step('PUT', url, { cookie, payload: { title: newTitle } }, 409);
      const wishIds = { wishIds: [byMember.id] };
      await step('POST', `${url}/wishes`, { cookie, payload: wishIds }, 409);
      const activeUrl = `/api/wishlists/${active.list.id}/wishes`;
      const refused = await step('POST', activeUrl, { cookie, payload: wishIds }, 409);
      expectEnvelope(refused, 409, 'WISH_GIFTED');
      await addToWishlist(ctx, {
        wishlistId: active.list.id,
        wishId: byGuest.id,
        familyId: family.id,
      });
      requests.push('/api/reservations');
      expectEnvelope(
        await send('POST', '/api/reservations', {
          cookie: giverCookie,
          payload: { wishId: byGuest.id },
        }),
        409,
        'WISH_ALREADY_RESERVED',
      );

      expect(loggedLines().filter(({ msg }) => msg === 'request completed')).toHaveLength(
        requests.length,
      );
      const sessionRows = await ctx.db.select({ token: session.token }).from(session);
      expectNoSecrets({
        тело: [byMember.id, byGuest.id, newTitle],
        email: [RESERVATION_EMAILS.owner, RESERVATION_EMAILS.giver],
        имя: [RESERVATION_NAMES.owner, RESERVATION_NAMES.giver, RESERVATION_FAMILY_NAME],
        'имя гостя': [RESERVATION_GUEST_NAME],
        'название события': [eventTitle],
        'название желания': [RESERVATION_WISH_TITLE],
        'название вишлиста': [RESERVATION_WISHLIST_TITLE],
        'токены и хеши': [guest.token, dated.link!.token].flatMap((value) => [
          value,
          invitationTokenHash(value),
        ]),
        'cookie сессии': [cookie, giverCookie].flatMap(cookieForms),
        'токен сессии из БД': sessionRows.map((row) => row.token),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // F9 T041. Источник: specs/011-gift-history/tasks.md T041; spec.md FR-046; contracts/api.md SH-4,
  // RS-4, SH-3, RS-3, G-4, G-5.
  it('F9 T041 FR-046, N-PRV-03, C14: SH-4, RS-4 (200, 400, 401), SH-3 с именами, G-4, снятие «подарено» RS-3 и G-5 — в логах и console нет имён, названий, снимка события, токенов, email, cookie', async () => {
    const eventTitle = 'leak-f9-snapshot-title';
    const { family, admin } = await createFamily(ctx, {
      familyName: RESERVATION_FAMILY_NAME,
      admin: { email: RESERVATION_EMAILS.owner, displayName: RESERVATION_NAMES.owner },
    });
    const giver = await addMember(ctx, family, {
      email: RESERVATION_EMAILS.giver,
      displayName: RESERVATION_NAMES.giver,
    });
    const owner = await addMember(ctx, family);
    const by = { family, profileId: owner.profileId };
    const title = RESERVATION_WISH_TITLE;
    const [byMember, byGuest] = [
      await createWish(ctx, { ...by, title }),
      await createWish(ctx, { ...by, title }),
    ];
    const { list, link } = await createArchivedList(ctx, {
      ...by,
      title: RESERVATION_WISHLIST_TITLE,
      eventTitle,
      wishes: [byMember, byGuest],
      recipients: [giver, admin],
    });
    const status = 'gifted' as const;
    const row = await createReservation(ctx, { wish: byMember, reserver: giver, status });
    const guest = await createGuestReservation(ctx, {
      wish: byGuest,
      link,
      guestName: RESERVATION_GUEST_NAME,
      status,
    });
    const cookie = await sessionCookie(ctx, giver);
    const adminCookie = await sessionCookie(ctx, admin);
    let count = 0;
    const step = async (
      method: 'GET' | 'DELETE',
      url: string,
      options: { cookie?: string; token?: string },
      expected: number,
    ) => {
      count += 1;
      const response = await ctx.app.inject({
        method,
        url,
        headers: {
          origin: ctx.config.appUrl,
          ...(options.cookie ? { cookie: options.cookie } : {}),
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        },
        remoteAddress: nextIp(),
      });
      expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(expected);
      return response.body;
    };

    const badCursor = `?cursor=${encodeURIComponent('leak-f9-cursor!')}`;
    for (const url of ['/api/shared-wishlists/archive', '/api/reservations/gifted']) {
      const shown = await step('GET', url, { cookie }, 200);
      // Контроль: названия и снимок в ответе есть.
      expect(shown).toContain(url.endsWith('gifted') ? RESERVATION_WISH_TITLE : eventTitle);
      await step('GET', `${url}${badCursor}`, { cookie }, 400);
      await step('GET', url, {}, 401);
    }
    const named = await step(
      'GET',
      `/api/shared-wishlists/${list.id}/reservations`,
      { cookie: adminCookie },
      200,
    );
    expect(named).toContain(RESERVATION_NAMES.giver);
    expect(named).toContain(RESERVATION_GUEST_NAME);
    const guestUrl = '/api/public/reservation';
    expect(await step('GET', guestUrl, { token: guest.token }, 200)).toContain(title);
    await step('DELETE', guestUrl, { token: guest.token }, 204);
    await step('DELETE', guestUrl, { token: guest.token }, 404);
    const url = `/api/reservations/${row.id}`;
    await step('DELETE', url, { cookie: adminCookie }, 404);
    await step('DELETE', url, { cookie }, 204);

    expect(loggedLines().filter(({ msg }) => msg === 'request completed')).toHaveLength(count);
    const sessionRows = await ctx.db.select({ token: session.token }).from(session);
    expectNoSecrets({
      тело: [byMember.id, byGuest.id],
      email: [RESERVATION_EMAILS.owner, RESERVATION_EMAILS.giver],
      имя: [RESERVATION_NAMES.owner, RESERVATION_NAMES.giver, RESERVATION_FAMILY_NAME],
      'имя гостя': [RESERVATION_GUEST_NAME],
      'название события': [eventTitle],
      'название желания': [RESERVATION_WISH_TITLE],
      'название вишлиста': [RESERVATION_WISHLIST_TITLE],
      'токены и хеши': [guest.token, link.token].flatMap((value) => [
        value,
        invitationTokenHash(value),
      ]),
      'cookie сессии': [cookie, adminCookie].flatMap(cookieForms),
      'токен сессии из БД': sessionRows.map((item) => item.token),
    });
  });

  it('F6 T062 RS-2, N-PRV-03, FR-031, C14: 200 (две страницы, «недоступно», «удалено»), 400, 401 — в логах и console нет имён, названий, email, cookie', async () => {
    const { family, admin: owner } = await createFamily(ctx, {
      familyName: RESERVATION_FAMILY_NAME,
      admin: { email: RESERVATION_EMAILS.owner, displayName: RESERVATION_NAMES.owner },
    });
    const giver = await addMember(ctx, family, {
      email: RESERVATION_EMAILS.giver,
      displayName: RESERVATION_NAMES.giver,
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: RESERVATION_WISHLIST_TITLE,
    });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: giver.profileId });
    for (let index = 0; index <= MY_RESERVATIONS_PAGE_SIZE; index += 1) {
      const wish = await createWish(ctx, {
        family,
        profileId: owner.profileId,
        title: `${RESERVATION_WISH_TITLE}-${index}`,
        ...(index === 1 ? { deletedAt: new Date() } : {}),
      });
      // Желание 0 — вне вишлиста: «недоступно»; желание 1 — «удалено».
      if (index > 1) {
        await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      }
      await createReservation(ctx, { wish, reserver: giver });
    }
    const cookie = await sessionCookie(ctx, giver);
    const bogusCookie = `${cookie.slice(0, cookie.indexOf('='))}=${RESERVATION_BOGUS_SESSION_TOKEN}.x`;
    const base = '/api/reservations';

    const first = await send('GET', base, { cookie });
    expect(first.statusCode, first.body).toBe(200);
    // Данные прошли через роут: без этого их отсутствие в логе ничего не доказывает.
    expect(first.body).toContain(RESERVATION_WISH_TITLE);
    expect(first.body).toContain(RESERVATION_NAMES.owner);
    const { nextCursor } = first.json<{ nextCursor: string }>();
    const nextUrl = `${base}?cursor=${nextCursor}`;
    const next = await send('GET', nextUrl, { cookie });
    expect(next.statusCode).toBe(200);
    expect(`${first.body}${next.body}`).toContain('"unavailable"');
    expect(`${first.body}${next.body}`).toContain('"deleted"');
    expect((await send('GET', `${base}?cursor=x`, { cookie })).statusCode).toBe(400);
    expect((await send('GET', base)).statusCode).toBe(401);
    expect((await send('GET', base, { cookie: bogusCookie })).statusCode).toBe(401);

    const lines = loggedLines();
    expect(lines.filter((line) => line.req !== undefined).map((line) => line.req?.url)).toEqual([
      base,
      nextUrl,
      `${base}?cursor=x`,
      base,
      base,
    ]);
    expect(lines.filter((line) => line.msg === 'request completed')).toHaveLength(5);
    const sessionRows = await ctx.db.select({ token: session.token }).from(session);
    expectNoSecrets({
      email: [RESERVATION_EMAILS.owner, RESERVATION_EMAILS.giver],
      имя: [RESERVATION_NAMES.owner, RESERVATION_NAMES.giver, RESERVATION_FAMILY_NAME],
      'название желания': [RESERVATION_WISH_TITLE],
      'название вишлиста': [RESERVATION_WISHLIST_TITLE],
      'cookie сессии': cookieForms(cookie),
      'поддельная cookie': [RESERVATION_BOGUS_SESSION_TOKEN],
      'токен сессии из БД': sessionRows.map((row) => row.token),
    });
  });

  it('F6 T069 L-16 и SH-3 admin, N-PRV-03, FR-031, C14: имена дарящих в ответах есть; 200, 401, 404 — в логах и console нет имён участников и гостя, названий, email, cookie', async () => {
    const { family, admin } = await createFamily(ctx, {
      familyName: RESERVATION_FAMILY_NAME,
      admin: { email: RESERVATION_EMAILS.owner, displayName: RESERVATION_NAMES.owner },
    });
    const manager = await addMember(ctx, family, {
      email: RESERVATION_EMAILS.second,
      displayName: RESERVATION_NAMES.second,
    });
    const giver = await addMember(ctx, family, {
      email: RESERVATION_EMAILS.giver,
      displayName: RESERVATION_NAMES.giver,
    });
    const child = await createChildProfile(ctx, family, manager, RESERVATION_NAMES.outsider);
    const list = await createWishlist(ctx, {
      family,
      profileId: child.profileId,
      title: RESERVATION_WISHLIST_TITLE,
    });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: admin.profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    const wishes = [];
    for (const suffix of ['member', 'guest']) {
      const wish = await createWish(ctx, {
        family,
        profileId: child.profileId,
        title: `${RESERVATION_WISH_TITLE}-${suffix}`,
      });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      wishes.push(wish);
    }
    await createReservation(ctx, { wish: wishes[0]!, reserver: giver });
    const guest = await createGuestReservation(ctx, {
      wish: wishes[1]!,
      link,
      guestName: RESERVATION_GUEST_NAME,
    });
    const adminCookie = await sessionCookie(ctx, admin);
    const managerCookie = await sessionCookie(ctx, manager);
    const childUrl = `/api/wishlists/${list.id}/reservations`;
    const sharedUrl = `/api/shared-wishlists/${list.id}/reservations`;

    const seen = await send('GET', childUrl, {
      cookie: managerCookie,
      profileId: child.profileId,
    });
    const shared = await send('GET', sharedUrl, { cookie: adminCookie });
    for (const response of [seen, shared]) {
      expect(response.statusCode, response.body).toBe(200);
      // Имена прошли через роут: без этого их отсутствие в логе ничего не доказывает.
      expect(response.body).toContain(RESERVATION_NAMES.giver);
      expect(response.body).toContain(RESERVATION_GUEST_NAME);
    }
    expect((await send('GET', childUrl, { cookie: managerCookie })).statusCode).toBe(404);
    expect(
      (await send('GET', childUrl, { cookie: managerCookie, profileId: 'not-a-uuid' })).statusCode,
    ).toBe(404);
    expect((await send('GET', childUrl, { profileId: child.profileId })).statusCode).toBe(401);

    const lines = loggedLines();
    expect(lines.filter((line) => line.req !== undefined).map((line) => line.req?.url)).toEqual([
      childUrl,
      sharedUrl,
      childUrl,
      childUrl,
      childUrl,
    ]);
    expect(lines.filter((line) => line.msg === 'request completed')).toHaveLength(5);
    const sessionRows = await ctx.db.select({ token: session.token }).from(session);
    expectNoSecrets({
      email: [RESERVATION_EMAILS.owner, RESERVATION_EMAILS.second, RESERVATION_EMAILS.giver],
      имя: [...Object.values(RESERVATION_NAMES), RESERVATION_FAMILY_NAME],
      'имя гостя': [RESERVATION_GUEST_NAME],
      'токен брони и его хеш': [guest.token, guest.reservation.guestTokenHash ?? ''],
      'название желания': [RESERVATION_WISH_TITLE],
      'название вишлиста': [RESERVATION_WISHLIST_TITLE],
      'cookie сессии': [adminCookie, managerCookie].flatMap(cookieForms),
      'токен сессии из БД': sessionRows.map((row) => row.token),
    });
  });
});

// F6 T048, T075 (specs/010-reservations/tasks.md; spec.md US3.10, FR-031, SC-009, AC-19; research.md
// R-14; N-PRV-03, C14). G-2…G-5, все исходы: в журнале и `console` нет имени гостя, названий, токенов
// ссылки и брони и их хешей; в адресах — только путь.
const GUEST_BOOKING_NAMES = ['leak-f6-guest-booking', 'leak-f6-guest-repeat', 'leak-f6-guest-late'];
const GUEST_OWNER_WISH_TITLE = 'leak-f6-guest-wish-title';

describe('F6 T048, T075 G-2…G-5: в логах нет имени гостя, названий, токенов и их хешей (FR-031, SC-009, AC-19, C14)', () => {
  let ctx: TestApp;
  let consoleSpies: MockInstance[];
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
    await resetDb(ctx.db);
    chunks.length = 0;
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Каждый запрос дошёл до логгера; адрес — без query и токена.
  function expectLogged(expected: string[], unhandled: number): void {
    const lines = chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { msg?: string; req?: { method?: string; url?: string } });

    expect(
      lines.filter((line) => line.req !== undefined).map((l) => `${l.req?.method} ${l.req?.url}`),
    ).toEqual(expected);
    expect(lines.filter((line) => line.msg === 'request completed')).toHaveLength(expected.length);
    expect(lines.filter((line) => line.msg === 'необработанная ошибка')).toHaveLength(unhandled);
  }

  function expectNoSecrets(secrets: Record<string, string[]>): void {
    const outputs = {
      'логгер приложения': chunks.join(''),
      console: render(consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][])),
    };

    for (const [source, output] of Object.entries(outputs)) {
      for (const [kind, values] of Object.entries(secrets)) {
        for (const [index, value] of values.entries()) {
          // Сообщение без значения: секрет в отчёт о падении не попадает.
          expect(output.includes(value), `${source}: найдено «${kind}» №${index + 1}`).toBe(false);
        }
      }
    }
  }

  it(
    'F6 T048 US3.10, FR-031, SC-009, AC-19, R-14: 200, 204, 400, 403, 404, 409, 429 (минута и час), 500 — секретов нет, адреса без query',
    { timeout: 30_000 },
    async () => {
      const f = await createGuestFixture(ctx, 0);
      const wishOf = (suffix: string) =>
        addListedWish(ctx, f, { title: `${GUEST_OWNER_WISH_TITLE}-${suffix}` });
      const [free, byMember, late] = [
        await wishOf('free'),
        await wishOf('member'),
        await wishOf('late'),
      ];
      await createReservation(ctx, { wish: byMember, reserver: f.recipient });
      const token = newReservationToken();
      const unknown = newReservationToken();
      const [name, repeatName, lateName] = GUEST_BOOKING_NAMES as [string, string, string];
      const link: GuestRequestOptions = { token: f.link.token };
      const expectedLog: string[] = [];
      const step = async (
        route: 'G-2' | 'G-3' | 'G-4',
        pending: Promise<TestResponse>,
        status: number,
      ) => {
        expectedLog.push(
          {
            'G-2': `GET ${RESERVED_URL}`,
            'G-3': `POST ${GUEST_RESERVATIONS_URL}`,
            'G-4': `GET ${GUEST_RESERVATION_URL}`,
          }[route],
        );
        const response = await pending;
        expect(response.statusCode, `${route}: ${response.body}`).toBe(status);
        return response;
      };
      const book = (wishId: string, options: GuestRequestOptions, guestName = name, own = token) =>
        guestReserve(ctx, { wishId, guestName, reservationToken: own }, options);

      // G-3: бронь, повтор, занято, не найдено, ссылка, тело, Origin.
      await step('G-3', book(free.id, link), 204);
      await step('G-3', book(free.id, link, repeatName), 204);
      await step('G-3', book(byMember.id, link), 409);
      await step('G-3', book('00000000-0000-4000-8000-000000000000', link), 404);
      await step('G-3', book(late.id, { token: unknown }), 404);
      await step('G-3', book(late.id, link, name, `${token}!`), 400);
      await step(
        'G-3',
        postGuestReservation(ctx, { guestName: `${name}\u0007`, reservationToken: token }, link),
        400,
      );
      await step('G-3', book(late.id, { ...link, origin: 'https://evil.example.com' }), 403);

      // G-2, G-4: успех и отказ.
      await step('G-2', getReservedWishes(ctx, link), 200);
      await step('G-2', getReservedWishes(ctx, { token: unknown }), 404);
      const shown = await step('G-4', getGuestReservation(ctx, { token }), 200);
      expect(shown.body).toContain(GUEST_OWNER_WISH_TITLE);
      await step('G-4', getGuestReservation(ctx, { token: unknown }), 404);
      await step('G-4', getGuestReservation(ctx, { token: f.link.token }), 404);

      // 429: 11-й G-3 в час, 61-й запрос G-4 в минуту.
      const limited = { ...link, ip: nextIp() };
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        await step('G-3', book(byMember.id, limited), 409);
      }
      await step('G-3', book(late.id, limited, lateName), 429);
      const reader = { token, ip: nextIp() };
      for (let attempt = 1; attempt <= 60; attempt += 1) {
        await step('G-4', getGuestReservation(ctx, reader), 200);
      }
      await step('G-4', getGuestReservation(ctx, reader), 429);

      // 500: ошибка БД содержит параметры запроса — имя гостя и хеши токенов.
      const lateToken = newReservationToken();
      await withoutTable(ctx, 'reservation', async () => {
        await step('G-2', getReservedWishes(ctx, link), 500);
        await step('G-3', book(late.id, link, lateName, lateToken), 500);
        await step('G-4', getGuestReservation(ctx, { token }), 500);
      });
      await withoutTable(ctx, 'share_link', async () => {
        await step('G-2', getReservedWishes(ctx, link), 500);
        await step('G-3', book(late.id, link, lateName, lateToken), 500);
      });

      // Ссылка отозвана: 404 и «недоступно».
      await revokeLink(ctx, f.link);
      await step('G-2', getReservedWishes(ctx, link), 404);
      await step('G-3', book(late.id, link), 404);
      await step('G-4', getGuestReservation(ctx, { token }), 200);

      // Ошибки 500 записаны.
      expectLogged(expectedLog, 5);
      expectNoSecrets({
        'имя гостя': GUEST_BOOKING_NAMES,
        'название желания': [GUEST_OWNER_WISH_TITLE],
        'название вишлиста': [f.list.title],
        'тело G-3': [free.id, byMember.id, late.id],
        'имя участника': [f.owner.displayName, f.recipient.displayName],
        'токен или хеш': [token, lateToken, unknown, f.link.token].flatMap((value) => [
          value,
          invitationTokenHash(value),
        ]),
      });
    },
  );

  it(
    'F6 T075 G-5 и RS-3 гостевой брони, US3.10, FR-031, FR-037, SC-009, AC-19: 204, 403, 404, 429, 500 — секретов нет, адреса без query',
    { timeout: 30_000 },
    async () => {
      const f = await createGuestFixture(ctx, 0);
      const book = async (index: number) =>
        createGuestReservation(ctx, {
          wish: await addListedWish(ctx, f, { title: `${GUEST_OWNER_WISH_TITLE}-${index}` }),
          link: f.link,
          guestName: GUEST_BOOKING_NAMES[index]!,
        });
      const [own, late, byAdmin] = [await book(0), await book(1), await book(2)];
      await shareWishlist(ctx, {
        family: f.family,
        wishlistId: f.list.id,
        profileId: f.admin.profileId,
      });
      const cookie = await sessionCookie(ctx, f.admin);
      const unknown = newReservationToken();
      const expectedLog: string[] = [];
      const cancel = async (options: GuestRequestOptions, status: number) => {
        expectedLog.push(`DELETE ${GUEST_RESERVATION_URL}`);
        const response = await cancelGuestReservation(ctx, options);
        expect(response.statusCode, `G-5: ${response.body}`).toBe(status);
      };
      const cancelByAdmin = async (status: number) => {
        const url = `/api/reservations/${byAdmin.reservation.id}`;
        expectedLog.push(`DELETE ${url}`);
        const response = await ctx.app.inject({
          method: 'DELETE',
          url,
          headers: { origin: ctx.config.appUrl, cookie },
          remoteAddress: nextIp(),
        });
        expect(response.statusCode, `RS-3: ${response.body}`).toBe(status);
      };

      await cancel({ token: own.token, origin: 'https://evil.example.com' }, 403);
      await cancel({ token: own.token }, 204);
      await cancel({ token: own.token }, 404);
      await cancel({ token: unknown }, 404);
      await cancel({ token: f.link.token }, 404);
      await cancel({ authorization: `Bearer ${late.token}!` }, 404);
      await cancelByAdmin(204);
      await cancelByAdmin(404);

      const limited = { token: unknown, ip: nextIp() };
      for (let attempt = 1; attempt <= 60; attempt += 1) await cancel(limited, 404);
      await cancel({ ...limited, token: late.token }, 429);

      // 500: ошибка БД содержит хеш токена.
      await withoutTable(ctx, 'reservation', () => cancel({ token: late.token }, 500));

      expectLogged(expectedLog, 1);
      expectNoSecrets({
        'имя гостя': GUEST_BOOKING_NAMES,
        'название желания': [GUEST_OWNER_WISH_TITLE],
        'название вишлиста': [f.list.title],
        'имя участника': [f.owner.displayName, f.admin.displayName],
        'cookie сессии': cookieForms(cookie),
        'токен или хеш': [own.token, late.token, byAdmin.token, unknown, f.link.token].flatMap(
          (value) => [value, invitationTokenHash(value)],
        ),
      });
    },
  );
});
