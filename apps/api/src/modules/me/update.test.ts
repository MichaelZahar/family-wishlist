import {
  meSchema,
  type ErrorEnvelope,
  type Me,
  type MembersResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { member, organization, profile, user } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { cookieOf, expectEnvelope, setCookies, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { BOM, MIXED_TITLE, MIXED_TITLE_CLEAN, ONLY_INVISIBLE, ZWSP } from '../../test/invisible.js';

// T065. Источник: specs/001-auth-family/tasks.md T065, T067; spec.md US5 (сценарии 1, 2, 5),
// FR-017, FR-027, FR-028, FR-031, FR-033; contracts/api.md E-3, типы `Me`, `DisplayName`,
// `Language`, «Общие правила»; research.md R-11 (`user.name` — копия `profile.display_name`);
// data-model.md, `profile`, I-5; docs/permissions.md, раздел 3 (свой `Me` — вне матрицы прав).

const FOREIGN_ORIGIN = 'https://evil.example.com';

type SendOptions = {
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
};

let sequence = 0;

// Лимит входа — 5 / мин на IP + email (R-7): запрос входа идёт с нового адреса.
function nextIp(): string {
  sequence += 1;

  return `198.51.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
}

function expectedMe(target: TestUser, family: TestFamily, changes: Partial<Me['profile']> = {}) {
  return {
    user: { id: target.userId, email: target.email },
    profile: {
      id: target.profileId,
      displayName: target.displayName,
      language: target.language,
      ...changes,
    },
    family: { id: family.id, name: family.name },
    role: target.role,
  };
}

describe('T065 E-3 PATCH /api/me', () => {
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

  function patchMe(payload: unknown, options: SendOptions = {}, url = '/api/me') {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'PATCH',
      url,
      headers,
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  }

  function getMe(cookie: string) {
    return ctx.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
  }

  function getMembers(cookie: string) {
    return ctx.app.inject({ method: 'GET', url: '/api/family/members', headers: { cookie } });
  }

  function expectMe(response: TestResponse, expected: Me) {
    expect(response.statusCode).toBe(200);
    expect(meSchema.safeParse(response.json<unknown>()).success).toBe(true);
    // Строгое равенство: в ответе нет полей сверх `Me`.
    expect(response.json<unknown>()).toEqual(expected);
  }

  async function namesOf(target: TestUser) {
    const [profileRow] = await ctx.db
      .select({ displayName: profile.displayName, language: profile.language })
      .from(profile)
      .where(eq(profile.id, target.profileId));
    const [userRow] = await ctx.db
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, target.userId));

    return { ...profileRow, userName: userRow?.name };
  }

  function fieldPaths(response: TestResponse): string[] {
    const paths = (response.json<ErrorEnvelope>().error.fields ?? []).map((field) => field.path);

    return [...new Set(paths)];
  }

  async function anna() {
    const { family, admin } = await createFamily(ctx, {
      familyName: 'Ивановы',
      admin: { email: 'anna@example.test', displayName: 'Анна', language: 'ru' },
    });

    return { family, admin, cookie: await sessionCookie(ctx, admin) };
  }

  describe('имя (FR-027, R-11)', () => {
    it('T065 US5 сценарий 2, FR-027: смена displayName → 200 Me с новым именем; остальные поля Me прежние', async () => {
      const { family, admin, cookie } = await anna();

      const response = await patchMe({ displayName: 'Анна Сергеевна' }, { cookie });

      expectMe(response, expectedMe(admin, family, { displayName: 'Анна Сергеевна' }));
    });

    it('T065 R-11: смена displayName обновляет profile.display_name и user.name; язык не меняется', async () => {
      const { admin, cookie } = await anna();

      expect((await patchMe({ displayName: 'Анна Сергеевна' }, { cookie })).statusCode).toBe(200);

      expect(await namesOf(admin)).toEqual({
        displayName: 'Анна Сергеевна',
        language: 'ru',
        userName: 'Анна Сергеевна',
      });
    });

    it('T065 US5 сценарий 2: новое имя видно самому пользователю в E-2 и другому участнику семьи в E-4', async () => {
      const { family, admin, cookie } = await anna();
      const other = await addMember(ctx, family, { displayName: 'Борис' });

      expect((await patchMe({ displayName: 'Анна Сергеевна' }, { cookie })).statusCode).toBe(200);

      const me = await getMe(cookie);
      const members = await getMembers(await sessionCookie(ctx, other));

      expectMe(me, expectedMe(admin, family, { displayName: 'Анна Сергеевна' }));
      expect(members.statusCode).toBe(200);
      expect(members.json<MembersResponse>().members).toEqual(
        expect.arrayContaining([
          { profileId: admin.profileId, displayName: 'Анна Сергеевна', role: 'admin' },
          { profileId: other.profileId, displayName: 'Борис', role: 'member' },
        ]),
      );
      expect(members.json<MembersResponse>().members).toHaveLength(2);
    });

    it('T065 E-3: member меняет своё имя → 200, роль в Me остаётся member', async () => {
      const { family } = await anna();
      const boris = await addMember(ctx, family, { displayName: 'Борис' });

      const response = await patchMe(
        { displayName: 'Борис Петров' },
        { cookie: await sessionCookie(ctx, boris) },
      );

      expectMe(response, expectedMe(boris, family, { displayName: 'Борис Петров' }));
      expect(await namesOf(boris)).toMatchObject({
        displayName: 'Борис Петров',
        userName: 'Борис Петров',
      });
    });

    it('T065 contracts «Типы», DisplayName: пробелы по краям обрезаются — в профиль и user.name идёт обрезанное имя', async () => {
      const { family, admin, cookie } = await anna();

      const response = await patchMe({ displayName: '  Анна Сергеевна  ' }, { cookie });

      expectMe(response, expectedMe(admin, family, { displayName: 'Анна Сергеевна' }));
      expect(await namesOf(admin)).toMatchObject({
        displayName: 'Анна Сергеевна',
        userName: 'Анна Сергеевна',
      });
    });

    it.each([
      ['1 символ', 'Я'],
      ['80 символов', 'я'.repeat(80)],
    ])('T065 FR-027, DisplayName: имя длиной %s принимается', async (_title, displayName) => {
      const { family, admin, cookie } = await anna();

      const response = await patchMe({ displayName }, { cookie });

      expectMe(response, expectedMe(admin, family, { displayName }));
      expect(await namesOf(admin)).toMatchObject({ displayName, userName: displayName });
    });

    it.each([
      ['пустое', '', 'too_small'],
      ['из пробелов', '   ', 'too_small'],
      ['из 81 символа', 'я'.repeat(81), 'too_big'],
    ])(
      'T065 US5 сценарий 5, FR-027: имя %s → 400 VALIDATION_ERROR (displayName, %s); имя не изменено',
      async (_title, displayName, code) => {
        const { admin, cookie } = await anna();
        const before = await dbSnapshot(ctx.db);

        const response = await patchMe({ displayName }, { cookie });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<ErrorEnvelope>().error.fields).toEqual([
          { path: 'displayName', code },
        ]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await namesOf(admin)).toEqual({
          displayName: 'Анна',
          language: 'ru',
          userName: 'Анна',
        });
      },
    );

    it.each([
      ['число', 12345],
      ['null', null],
      ['объект', { value: 'Анна' }],
    ])(
      'T065 E-3: displayName — %s → 400 VALIDATION_ERROR, имя не изменено',
      async (_title, displayName) => {
        const { cookie } = await anna();
        const before = await dbSnapshot(ctx.db);

        const response = await patchMe({ displayName }, { cookie });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(fieldPaths(response)).toEqual(['displayName']);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });

  describe('язык (FR-028, AC-10)', () => {
    it('T065 AC-10, FR-028: смена language на en → 200 Me с language = en; имя и user.name прежние', async () => {
      const { family, admin, cookie } = await anna();

      const response = await patchMe({ language: 'en' }, { cookie });

      expectMe(response, expectedMe(admin, family, { language: 'en' }));
      expect(await namesOf(admin)).toEqual({
        displayName: 'Анна',
        language: 'en',
        userName: 'Анна',
      });
    });

    it('T065 AC-10, US5 сценарий 1: язык en сохраняется между сессиями — после выхода и нового входа E-2 возвращает language = en', async () => {
      const { family, admin, cookie } = await anna();

      expect((await patchMe({ language: 'en' }, { cookie })).statusCode).toBe(200);
      // Смена видна сразу, в той же сессии.
      expectMe(await getMe(cookie), expectedMe(admin, family, { language: 'en' }));

      await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/sign-out',
        headers: { origin: ctx.config.appUrl, cookie },
      });
      expectEnvelope(await getMe(cookie), 401, 'UNAUTHENTICATED');

      // Новый вход — как с другого устройства: через B-1, без прежней cookie.
      const login = await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: { origin: ctx.config.appUrl },
        remoteAddress: nextIp(),
        payload: { email: admin.email, password: admin.password },
      });

      expect(login.statusCode).toBe(200);
      expectMe(await getMe(cookieOf(login)), expectedMe(admin, family, { language: 'en' }));
    });

    it('T065 AC-10: смена языка видна во второй, уже открытой сессии того же пользователя', async () => {
      const { family, admin, cookie } = await anna();
      const otherDevice = await sessionCookie(ctx, admin);

      expect((await patchMe({ language: 'en' }, { cookie })).statusCode).toBe(200);

      expectMe(await getMe(otherDevice), expectedMe(admin, family, { language: 'en' }));
    });

    it('T065 FR-028: язык меняется в обе стороны — en → ru', async () => {
      const { family, admin } = await createFamily(ctx, { admin: { language: 'en' } });
      const cookie = await sessionCookie(ctx, admin);

      const response = await patchMe({ language: 'ru' }, { cookie });

      expectMe(response, expectedMe(admin, family, { language: 'ru' }));
    });

    it.each([
      ['«de»', 'de'],
      ['«RU» в верхнем регистре', 'RU'],
      ['пустая строка', ''],
      ['null', null],
      ['число', 1],
    ])(
      'T065 FR-028: language — %s → 400 VALIDATION_ERROR (language); язык не изменён',
      async (_title, language) => {
        const { admin, cookie } = await anna();
        const before = await dbSnapshot(ctx.db);

        const response = await patchMe({ language }, { cookie });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(fieldPaths(response)).toEqual(['language']);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect((await namesOf(admin)).language).toBe('ru');
      },
    );
  });

  describe('частичное обновление (E-3: хотя бы одно поле)', () => {
    it('T065 E-3: оба поля сразу → 200, имя, user.name и язык обновлены', async () => {
      const { family, admin, cookie } = await anna();

      const response = await patchMe({ displayName: 'Anna', language: 'en' }, { cookie });

      expectMe(response, expectedMe(admin, family, { displayName: 'Anna', language: 'en' }));
      expect(await namesOf(admin)).toEqual({
        displayName: 'Anna',
        language: 'en',
        userName: 'Anna',
      });
    });

    it('T065 E-3: два запроса по одному полю — второй не откатывает первый', async () => {
      const { family, admin, cookie } = await anna();

      expect((await patchMe({ displayName: 'Anna' }, { cookie })).statusCode).toBe(200);

      const response = await patchMe({ language: 'en' }, { cookie });

      expectMe(response, expectedMe(admin, family, { displayName: 'Anna', language: 'en' }));
    });

    it('T065 E-3: годное имя с негодным языком → 400, не изменено ни одно поле', async () => {
      const { admin, cookie } = await anna();
      const before = await dbSnapshot(ctx.db);

      const response = await patchMe({ displayName: 'Anna', language: 'de' }, { cookie });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldPaths(response)).toEqual(['language']);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await namesOf(admin)).toEqual({
        displayName: 'Анна',
        language: 'ru',
        userName: 'Анна',
      });
    });

    it.each([
      ['пустой объект', {}],
      ['только неизвестные поля', { nickname: 'Аня' }],
      ['только идентификаторы', { profileId: '00000000-0000-4000-8000-000000000000' }],
    ])(
      'T065 E-3: тело без полей (%s) → 400 VALIDATION_ERROR, профиль не изменён',
      async (_title, payload) => {
        const { cookie } = await anna();
        const before = await dbSnapshot(ctx.db);

        const response = await patchMe(payload, { cookie });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('T065 E-3: запрос без тела → 400 VALIDATION_ERROR, профиль не изменён', async () => {
      const { cookie } = await anna();
      const before = await dbSnapshot(ctx.db);

      const response = await patchMe(undefined, { cookie });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T065 E-3: повторная отправка тех же значений → 200 с тем же Me', async () => {
      const { family, admin, cookie } = await anna();

      const response = await patchMe({ displayName: 'Анна', language: 'ru' }, { cookie });

      expectMe(response, expectedMe(admin, family));
    });
  });

  describe('без сессии и проверка Origin (FR-017, FR-033)', () => {
    it('T065 FR-017: без сессии → 401 UNAUTHENTICATED, профиль не изменён', async () => {
      const { admin } = await anna();
      const before = await namesOf(admin);

      const response = await patchMe({ displayName: 'Чужой', language: 'en' });

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' },
      });
      expect(await namesOf(admin)).toEqual(before);
    });

    it('T065 FR-017: мусорное значение cookie сессии → 401, профиль не изменён', async () => {
      const { admin, cookie } = await anna();
      const name = cookie.slice(0, cookie.indexOf('='));
      const before = await namesOf(admin);

      const response = await patchMe(
        { displayName: 'Чужой' },
        { cookie: `${name}=not-a-session-token` },
      );

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await namesOf(admin)).toEqual(before);
    });

    it('T065 FR-016, FR-017: после выхода cookie завершённой сессии → 401, профиль не изменён', async () => {
      const { admin, cookie } = await anna();

      await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/sign-out',
        headers: { origin: ctx.config.appUrl, cookie },
      });

      const response = await patchMe({ displayName: 'После выхода' }, { cookie });

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect((await namesOf(admin)).displayName).toBe('Анна');
    });

    it.each([
      ['с чужим Origin', FOREIGN_ORIGIN],
      ['без Origin', null],
    ])(
      'T065 FR-033: PATCH %s → 403 ORIGIN_NOT_ALLOWED, профиль не изменён; с Origin приложения → 200',
      async (_title, origin) => {
        const { admin, cookie } = await anna();
        const before = await dbSnapshot(ctx.db);

        const rejected = await patchMe(
          { displayName: 'Чужой', language: 'en' },
          { cookie, origin },
        );

        expectEnvelope(rejected, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        // Причина отказа — только Origin.
        expect((await patchMe({ language: 'en' }, { cookie })).statusCode).toBe(200);
        expect((await namesOf(admin)).language).toBe('en');
      },
    );
  });

  // E-3 параметра пути не имеет: профиль берётся только из актора, `expectIsolated` неприменим.
  describe('только свой профиль (FR-031, N-SEC-02, I-5)', () => {
    type Side = { family: TestFamily; admin: TestUser; member: TestUser };

    async function othersSnapshot(actor: TestUser) {
      const profiles = await ctx.db.select().from(profile);
      const users = await ctx.db.select().from(user);

      return {
        profiles: profiles.filter((row) => row.id !== actor.profileId),
        users: users.filter((row) => row.id !== actor.userId),
        members: await ctx.db.select().from(member),
        families: await ctx.db.select().from(organization),
      };
    }

    it.each([
      ['admin семьи А', 'a', 'admin'],
      ['member семьи А', 'a', 'member'],
      ['admin семьи Б', 'b', 'admin'],
      ['member семьи Б', 'b', 'member'],
    ] as const)(
      'T065 N-SEC-02: %s меняет имя и язык — меняются только его профиль и его user.name',
      async (_title, side, role) => {
        const families = await createTwoFamilies(ctx);
        const actor = families[side][role];
        const cookie = await sessionCookie(ctx, actor);
        const before = await othersSnapshot(actor);

        const response = await patchMe({ displayName: 'Новое имя', language: 'en' }, { cookie });

        expectMe(
          response,
          expectedMe(actor, families[side].family, { displayName: 'Новое имя', language: 'en' }),
        );
        expect(await othersSnapshot(actor)).toEqual(before);
        expect(await namesOf(actor)).toEqual({
          displayName: 'Новое имя',
          language: 'en',
          userName: 'Новое имя',
        });
      },
    );

    // Контракт: тело — `{ displayName?, language? }`. Лишние поля игнорируются (200) либо
    // отклоняются (400); в обоих случаях чужой профиль, роль, email и семья не меняются.
    it.each([
      ['profileId участника чужой семьи', (b: Side) => ({ profileId: b.member.profileId })],
      ['id профиля admin своей семьи', (_b: Side, a: Side) => ({ id: a.admin.profileId })],
      ['userId участника чужой семьи', (b: Side) => ({ userId: b.member.userId })],
      ['familyId чужой семьи', (b: Side) => ({ familyId: b.family.id, family_id: b.family.id })],
      ['role = admin', () => ({ role: 'admin' })],
      ['email', () => ({ email: 'hijack@example.test' })],
      [
        'user.email и profile.id вложенно',
        (b: Side) => ({
          user: { email: 'hijack@example.test' },
          profile: { id: b.member.profileId, displayName: 'Взлом' },
        }),
      ],
    ])(
      'T065 N-SEC-01, N-SEC-02: поле %s в теле не меняет чужой профиль, роль, email и семью',
      async (_title, extra) => {
        const { a, b } = await createTwoFamilies(ctx);
        const cookie = await sessionCookie(ctx, a.member);
        const before = await othersSnapshot(a.member);
        const [ownUser] = await ctx.db.select().from(user).where(eq(user.id, a.member.userId));
        const [ownProfile] = await ctx.db
          .select()
          .from(profile)
          .where(eq(profile.id, a.member.profileId));

        const response = await patchMe({ displayName: 'Новое имя', ...extra(b, a) }, { cookie });

        expect([200, 400]).toContain(response.statusCode);
        expect(await othersSnapshot(a.member)).toEqual(before);

        const [userAfter] = await ctx.db.select().from(user).where(eq(user.id, a.member.userId));
        const [profileAfter] = await ctx.db
          .select()
          .from(profile)
          .where(eq(profile.id, a.member.profileId));

        // У самого актора меняется не больше, чем имя.
        expect(userAfter!.email).toBe(ownUser!.email);
        expect(profileAfter).toMatchObject({
          id: ownProfile!.id,
          familyId: a.family.id,
          userId: a.member.userId,
          language: ownProfile!.language,
        });

        if (response.statusCode === 200) {
          expectMe(response, expectedMe(a.member, a.family, { displayName: 'Новое имя' }));
        } else {
          expectEnvelope(response, 400, 'VALIDATION_ERROR');
          expect(profileAfter!.displayName).toBe(ownProfile!.displayName);
        }
      },
    );

    it('T065 N-SEC-02: идентификаторы чужого профиля в query-строке и заголовках не меняют, чей профиль обновляется', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const cookie = await sessionCookie(ctx, a.admin);
      const before = await othersSnapshot(a.admin);
      const query = new URLSearchParams({
        profileId: b.admin.profileId,
        userId: b.admin.userId,
        familyId: b.family.id,
      });

      const response = await ctx.app.inject({
        method: 'PATCH',
        url: `/api/me?${query.toString()}`,
        headers: {
          origin: ctx.config.appUrl,
          cookie,
          'x-profile-id': b.admin.profileId,
          'x-user-id': b.admin.userId,
        },
        payload: { displayName: 'Новое имя' },
      });

      expectMe(response, expectedMe(a.admin, a.family, { displayName: 'Новое имя' }));
      expect(await othersSnapshot(a.admin)).toEqual(before);
    });

    it('T065 FR-027: одинаковые имена у двух участников допустимы — каждый хранит своё', async () => {
      const { a } = await createTwoFamilies(ctx);

      const first = await patchMe(
        { displayName: 'Саша' },
        { cookie: await sessionCookie(ctx, a.admin) },
      );
      const second = await patchMe(
        { displayName: 'Саша' },
        { cookie: await sessionCookie(ctx, a.member) },
      );

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect((await namesOf(a.admin)).displayName).toBe('Саша');
      expect((await namesOf(a.member)).displayName).toBe('Саша');
    });
  });

  describe('ответ и сессия', () => {
    it('T065 C14: в ответе нет полей сверх Me — пароля, токена сессии, дат', async () => {
      const { admin, cookie } = await anna();
      const sessionToken = cookie.slice(cookie.indexOf('=') + 1);

      const response = await patchMe({ displayName: 'Anna' }, { cookie });

      expect(response.statusCode).toBe(200);
      expect(Object.keys(response.json<Me>()).sort()).toEqual([
        'family',
        'profile',
        'role',
        'user',
      ]);
      expect(response.body).not.toContain(admin.password);
      expect(response.body).not.toContain(sessionToken);
      expect(response.body).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    });

    it('T065 R-8: сессия моложе суток — PATCH её не заменяет и Set-Cookie не выставляет; cookie продолжает работать', async () => {
      const { cookie } = await anna();

      const response = await patchMe({ language: 'en' }, { cookie });

      expect(response.statusCode).toBe(200);
      expect(setCookies(response)).toEqual([]);
      expect((await getMe(cookie)).statusCode).toBe(200);
    });
  });

  // F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md US6 (сценарии 3, 5),
  // Clarifications, FR-043…FR-045, AC-18; contracts/api.md, «Невидимые символы» (`displayName`,
  // E-3), «Примеры ошибок валидации» (E-3 `{ "displayName": "U+FEFF " }`); research.md R-16.
  describe('F5 T059: невидимые символы в отображаемом имени (FR-043…FR-045, AC-18)', () => {
    it('F5 T059 AC-18, US6 сценарий 3, FR-043: displayName "А U+202E Б U+200B В" → "АБВ" в Me, profile.display_name и user.name', async () => {
      const { family, admin, cookie } = await anna();

      const response = await patchMe({ displayName: MIXED_TITLE }, { cookie });

      expectMe(response, expectedMe(admin, family, { displayName: MIXED_TITLE_CLEAN }));
      expect(await namesOf(admin)).toMatchObject({
        displayName: MIXED_TITLE_CLEAN,
        userName: MIXED_TITLE_CLEAN,
      });
    });

    it('F5 T059 FR-045: длина — после удаления: 80 видимых символов с U+200B внутри → 200', async () => {
      const { family, admin, cookie } = await anna();

      const response = await patchMe(
        { displayName: `${'я'.repeat(40)}${ZWSP}${'я'.repeat(40)}` },
        { cookie },
      );

      expectMe(response, expectedMe(admin, family, { displayName: 'я'.repeat(80) }));
    });

    it('F5 T059 contracts «Примеры ошибок валидации»: E-3 { displayName: "U+FEFF " } → 400 [{ displayName, too_small }]', async () => {
      const { cookie } = await anna();
      const before = await dbSnapshot(ctx.db);

      const response = await patchMe({ displayName: `${BOM} ` }, { cookie });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<ErrorEnvelope>().error.fields).toEqual([
        { path: 'displayName', code: 'too_small' },
      ]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it.each(ONLY_INVISIBLE)(
      'F5 T059 US6 сценарий 5, FR-045: displayName — %s → 400 [{ displayName, too_small }]; имя не изменено',
      async (_title, displayName) => {
        const { admin, cookie } = await anna();
        const before = await dbSnapshot(ctx.db);

        const response = await patchMe({ displayName }, { cookie });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<ErrorEnvelope>().error.fields).toEqual([
          { path: 'displayName', code: 'too_small' },
        ]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await namesOf(admin)).toMatchObject({ displayName: 'Анна', userName: 'Анна' });
      },
    );
  });
});

// T067. Источник: specs/005-admin-panel/spec.md FR-044, SC-012, Edge Cases («ответа „ошибка
// сервера“ нет»); contracts/api.md, «Имена на входе», «Примеры ошибок валидации» (E-3);
// research.md R-19 (L-3: NUL в имени — `500` от Postgres `22021` и событие Sentry).
describe('T067 E-3: управляющие символы в отображаемом имени (FR-044, R-19)', () => {
  let ctx: TestApp;
  const reportError = vi.fn<(error: unknown) => void>();

  beforeAll(async () => {
    ctx = await createTestApp({}, { reportError });
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    reportError.mockClear();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it.each([
    ['U+0000', 'a\u0000b'],
    ['ESC-последовательность', 'Имя\u001B[31m'],
  ])(
    'T067 FR-044, SC-012: displayName %s → 400 [{ displayName, invalid_format }], не 500; имя не изменено, reportError не вызван',
    async (_title, displayName) => {
      const { admin } = await createFamily(ctx, { admin: { displayName: 'Анна' } });
      const cookie = await sessionCookie(ctx, admin);
      const before = await dbSnapshot(ctx.db);

      const response = await ctx.app.inject({
        method: 'PATCH',
        url: '/api/me',
        headers: { origin: ctx.config.appUrl, cookie },
        payload: { displayName },
      });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<ErrorEnvelope>().error.fields).toEqual([
        { path: 'displayName', code: 'invalid_format' },
      ]);
      expect(reportError).not.toHaveBeenCalled();
      expect(await dbSnapshot(ctx.db)).toEqual(before);

      const [row] = await ctx.db
        .select({ displayName: profile.displayName })
        .from(profile)
        .where(eq(profile.id, admin.profileId));

      expect(row?.displayName).toBe('Анна');
    },
  );
});
