import { FAMILIES_MAX, type FamiliesResponse, type Me } from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  account,
  familyInvitation,
  member,
  organization,
  profile,
  reservation,
  session,
  user,
  verification,
  wish,
} from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addMembership,
  createChildProfile,
  createFamily,
  createInvitation,
  createReservation,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import {
  acceptInvitation,
  changeRole,
  get,
  getMe,
  issueResetToken,
  removeMember,
  resetPassword,
  send,
  signIn,
} from '../../test/family-requests.js';
import { cookieOf, expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { pauseTransaction } from '../../test/tx-gate.js';

// F12 (specs/015-multiple-families/spec.md, US1…US5): FM-1…FM-4, E-5 и E-12 участника нескольких
// семей. Данные вымышленные (C14).

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

describe('F12 несколько семей на аккаунт', () => {
  let ctx: TestApp;
  let home: TestFamily;
  let homeAdmin: TestUser;
  // Участник семьи `home`; в `other` вступает по ходу тестов.
  let person: TestUser;
  let other: TestFamily;
  let otherAdmin: TestUser;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ({ family: home, admin: homeAdmin } = await createFamily(ctx, { familyName: 'Дом' }));
    person = await addMember(ctx, home, { displayName: 'Борис', language: 'en' });
    ({ family: other, admin: otherAdmin } = await createFamily(ctx, { familyName: 'Дача' }));
    cookie = await sessionCookie(ctx, person);
  });

  const join = (token: string, by = cookie, displayName = 'Боря') =>
    send(ctx, 'POST', '/api/families/join', { token, displayName }, { cookie: by });
  const create = (name: string, by = cookie) =>
    send(ctx, 'POST', '/api/families', { name, displayName: 'Боря' }, { cookie: by });
  const open = (familyId: string, by = cookie) =>
    send(ctx, 'PUT', '/api/families/open', { familyId }, { cookie: by });
  const familyIds = async (by = cookie) =>
    (await get(ctx, '/api/families', by)).json<FamiliesResponse>().families.map(({ id }) => id);
  const openFamilyId = async (by = cookie) => (await getMe(ctx, by)).json<Me>().family.id;
  const issueReset = async (admin: TestUser, target: TestUser) =>
    send(ctx, 'POST', `/api/family/members/${target.profileId}/password-reset`, undefined, {
      cookie: await sessionCookie(ctx, admin),
    });
  const rowsOf = (userId: string) =>
    Promise.all([
      ctx.db.select().from(member).where(eq(member.userId, userId)),
      ctx.db.select().from(profile).where(eq(profile.userId, userId)),
    ]);
  const usedAtOf = async (id: string) =>
    (await ctx.db.select().from(familyInvitation).where(eq(familyInvitation.id, id)))[0]!.usedAt;

  describe('US1: вступить с существующим аккаунтом', () => {
    it('AC-1: 201, семья приглашения открыта, роль member; прежний профиль и пул целы', async () => {
      const invitation = await createInvitation(ctx, other, otherAdmin);
      await createWish(ctx, { family: home, profileId: person.profileId, title: 'Атлас' });

      const response = await join(invitation.token);

      expect(response.statusCode).toBe(201);
      const me = response.json<Me>();
      expect(me).toEqual({
        user: { id: person.userId, email: person.email },
        profile: { id: expect.any(String) as string, displayName: 'Боря', language: 'en' },
        family: { id: other.id, name: 'Дача' },
        role: 'member',
      });
      expect((await getMe(ctx, cookie)).json()).toEqual(me);
      expect(await familyIds()).toEqual([home.id, other.id]);
      const [used] = await ctx.db
        .select()
        .from(familyInvitation)
        .where(eq(familyInvitation.id, invitation.id));
      expect(used).toMatchObject({ usedByProfileId: me.profile.id });
      expect(used!.usedAt).not.toBeNull();

      // Пул новой семьи пуст, прежний — на месте.
      expect((await get(ctx, '/api/wishes', cookie)).json<{ wishes: unknown[] }>().wishes).toEqual(
        [],
      );
      await open(home.id);
      expect(
        (await get(ctx, '/api/wishes', cookie)).json<{ wishes: unknown[] }>().wishes,
      ).toHaveLength(1);
      expect((await getMe(ctx, cookie)).json<Me>().profile).toMatchObject({
        id: person.profileId,
        displayName: 'Борис',
      });
    });

    it('US1.3: уже в этой семье → 409, приглашение не израсходовано', async () => {
      const invitation = await createInvitation(ctx, home, homeAdmin);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await join(invitation.token), 409, 'ALREADY_IN_FAMILY');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('US1.3: приглашение в свою, но не открытую семью → 409 у E-9 и FM-4', async () => {
      await addMembership(ctx, other, person);
      const { token } = await createInvitation(ctx, other, otherAdmin);

      expectEnvelope(await join(token), 409, 'ALREADY_IN_FAMILY');
      expectEnvelope(
        await send(ctx, 'POST', '/api/invitations/lookup', { token }, { cookie }),
        409,
        'ALREADY_IN_FAMILY',
      );
    });

    it.each(['expired', 'used', 'revoked'] as const)(
      'US1.5: приглашение %s → 410, участие не создано',
      async (state) => {
        const { token } = await createInvitation(ctx, other, otherAdmin, { state });

        expectEnvelope(await join(token), 410, 'INVITATION_INVALID');
        expect(await familyIds()).toEqual([home.id]);
      },
    );

    it('без сессии → 401, приглашение действует', async () => {
      const invitation = await createInvitation(ctx, other, otherAdmin);

      expectEnvelope(await join(invitation.token, ''), 401, 'UNAUTHENTICATED');
      expect(await usedAtOf(invitation.id)).toBeNull();
    });

    it('Edge: два аккаунта по одному приглашению одновременно — вступает один', async () => {
      const { token } = await createInvitation(ctx, other, otherAdmin);
      const second = await sessionCookie(ctx, homeAdmin);

      const statuses = (await Promise.all([join(token), join(token, second)])).map(
        ({ statusCode }) => statusCode,
      );

      expect(statuses.sort()).toEqual([201, 410]);
      expect(
        await ctx.db.select().from(member).where(eq(member.organizationId, other.id)),
      ).toHaveLength(2);
    });

    it('Edge: один аккаунт по двум приглашениям одновременно — одно участие, второе приглашение действует', async () => {
      const invitations = [
        await createInvitation(ctx, other, otherAdmin),
        await createInvitation(ctx, other, otherAdmin),
      ];

      const responses = await Promise.all(invitations.map(({ token }) => join(token)));

      expect(responses.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409]);
      const [members, profiles] = await rowsOf(person.userId);
      expect([members.length, profiles.length]).toEqual([2, 2]);
      const used = await Promise.all(invitations.map(({ id }) => usedAtOf(id)));
      expect(used.filter((value) => value === null)).toHaveLength(1);
    });
  });

  describe('US2: создать ещё одну семью', () => {
    it('AC-3: 201, создатель — admin, семья открыта', async () => {
      const response = await create('  Новая  ');

      expect(response.statusCode).toBe(201);
      expect(response.json<Me>()).toMatchObject({ role: 'admin', family: { name: 'Новая' } });
      expect(await openFamilyId()).toBe(response.json<Me>().family.id);
      expect(await familyIds()).toHaveLength(2);
    });

    it('R-FAM-07: одиннадцатая семья → 409 у FM-2 и FM-4, приглашение не израсходовано', async () => {
      for (let index = 1; index < FAMILIES_MAX; index += 1) {
        const [family] = await ctx.db
          .insert(organization)
          .values({ name: `Семья ${index}`, slug: `limit-${index}`, createdAt: new Date() })
          .returning();
        await addMembership(ctx, family!, person);
      }
      const invitation = await createInvitation(ctx, other, otherAdmin);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await create('Лишняя'), 409, 'FAMILY_LIMIT_REACHED');
      expectEnvelope(await join(invitation.token), 409, 'FAMILY_LIMIT_REACHED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('пустое название → 400', async () => {
      expectEnvelope(await create(' '), 400, 'VALIDATION_ERROR');
    });
  });

  describe('US3: переключиться', () => {
    it('AC-4, AC-5: данные — только открытой семьи; ресурс другой своей семьи — 404', async () => {
      const inOther = await addMembership(ctx, other, person, { role: 'admin' });
      const atHome = await createWish(ctx, { family: home, profileId: person.profileId });
      const away = await createWish(ctx, { family: other, profileId: inOther.profileId });
      const list = await createWishlist(ctx, { family: home, profileId: homeAdmin.profileId });
      await shareWishlist(ctx, { family: home, wishlistId: list.id, profileId: person.profileId });

      expect((await get(ctx, `/api/wishes/${atHome.id}`, cookie)).statusCode).toBe(200);
      expectEnvelope(await get(ctx, `/api/wishes/${away.id}`, cookie), 404, 'NOT_FOUND');
      // Роль — открытой семьи: admin в `other` дома приглашений не видит.
      expectEnvelope(await get(ctx, '/api/invitations', cookie), 403, 'FORBIDDEN');

      const opened = await open(other.id);
      expect(opened.statusCode).toBe(200);
      expect(opened.json<Me>()).toMatchObject({ family: { id: other.id }, role: 'admin' });

      expectEnvelope(await get(ctx, `/api/wishes/${atHome.id}`, cookie), 404, 'NOT_FOUND');
      expect((await get(ctx, `/api/wishes/${away.id}`, cookie)).statusCode).toBe(200);
      expectEnvelope(await get(ctx, `/api/shared-wishlists/${list.id}`, cookie), 404, 'NOT_FOUND');
      expect((await get(ctx, '/api/invitations', cookie)).statusCode).toBe(200);
    });

    it('US3.4: новый вход открывает последнюю открытую; другая сессия не меняется (Q-147)', async () => {
      await addMembership(ctx, other, person);
      const phone = await sessionCookie(ctx, person);

      await open(other.id);

      expect(await openFamilyId(phone)).toBe(home.id);
      expect(await openFamilyId(await sessionCookie(ctx, person))).toBe(other.id);
      await open(home.id);
      expect(await openFamilyId(await sessionCookie(ctx, person))).toBe(home.id);
    });

    it.each([
      ['чужая', () => other.id],
      ['несуществующая', () => UNKNOWN_ID],
    ])('US3.5: %s семья → 404, открытая прежняя', async (_title, familyId) => {
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await open(familyId()), 404, 'NOT_FOUND');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await openFamilyId()).toBe(home.id);
    });

    it('без сессии: FM-1…FM-3 → 401', async () => {
      expectEnvelope(await get(ctx, '/api/families', ''), 401, 'UNAUTHENTICATED');
      expectEnvelope(await create('Новая', ''), 401, 'UNAUTHENTICATED');
      expectEnvelope(await open(home.id, ''), 401, 'UNAUTHENTICATED');
    });

    it('FR-004: язык меняется во всех своих профилях, имя — в открытой; чужие профили целы', async () => {
      const inOther = await addMembership(ctx, other, person);

      await send(ctx, 'PATCH', '/api/me', { language: 'ru', displayName: 'Б.' }, { cookie });

      const rows = await ctx.db.select().from(profile);
      const view = (id: string) => {
        const { displayName, language } = rows.find((row) => row.id === id)!;
        return [displayName, language];
      };
      expect(view(person.profileId)).toEqual(['Б.', 'ru']);
      expect(view(inOther.profileId)).toEqual(['Борис', 'ru']);
      expect(view(otherAdmin.profileId)).toEqual([otherAdmin.displayName, otherAdmin.language]);
    });
  });

  describe('US4: удаление из одной семьи', () => {
    it('AC-6: аккаунт, пароль, привязка Google и другая семья целы; данные этой семьи стёрты', async () => {
      const inOther = await addMembership(ctx, other, person);
      await ctx.db.insert(account).values({
        accountId: 'google-sub',
        providerId: 'google',
        userId: person.userId,
      });
      const atHome = await createWish(ctx, { family: home, profileId: person.profileId });
      await createWish(ctx, { family: other, profileId: inOther.profileId });
      const wanted = await createWish(ctx, { family: other, profileId: otherAdmin.profileId });
      await createReservation(ctx, { wish: wanted, reserver: inOther });
      const away = await sessionCookie(ctx, person);
      await open(other.id, away);

      const response = await removeMember(ctx, inOther.profileId, {
        cookie: await sessionCookie(ctx, otherAdmin),
      });

      expect(response.statusCode).toBe(204);
      const [members, profiles] = await rowsOf(person.userId);
      expect(members.map(({ organizationId }) => organizationId)).toEqual([home.id]);
      expect(profiles.map(({ id }) => id)).toEqual([person.profileId]);
      expect(
        await ctx.db
          .select({ id: wish.id })
          .from(wish)
          .where(eq(wish.ownerProfileId, person.profileId)),
      ).toEqual([{ id: atHome.id }]);
      expect(await ctx.db.select().from(wish).where(eq(wish.familyId, other.id))).toHaveLength(1);
      expect(await ctx.db.select().from(reservation)).toEqual([]);
      expect(
        await ctx.db.select().from(account).where(eq(account.userId, person.userId)),
      ).toHaveLength(2);

      // US4.2: сессия с открытой `other` завершена, с открытой `home` — действует.
      expect((await getMe(ctx, away)).statusCode).toBe(401);
      expect(await openFamilyId()).toBe(home.id);
      expect(
        await ctx.db
          .select()
          .from(session)
          .where(
            and(eq(session.userId, person.userId), eq(session.activeOrganizationId, other.id)),
          ),
      ).toEqual([]);
      const again = await signIn(ctx, person.email, person.password);
      expect(again.statusCode).toBe(200);
      expect(await openFamilyId(cookieOf(again))).toBe(home.id);
    });

    it('AC-7: единственная семья — аккаунт удалён', async () => {
      await removeMember(ctx, person.profileId, { cookie: await sessionCookie(ctx, homeAdmin) });

      expect(await ctx.db.select().from(user).where(eq(user.id, person.userId))).toEqual([]);
    });

    it('FR-005: последний admin и управляющий ребёнком в другой семье не удаляются', async () => {
      await addMembership(ctx, home, otherAdmin);
      const inOther = await addMembership(ctx, other, person);
      await createChildProfile(ctx, other, inOther);
      const by = { cookie: await sessionCookie(ctx, otherAdmin) };

      expectEnvelope(await removeMember(ctx, otherAdmin.profileId, by), 409, 'LAST_ADMIN');
      expectEnvelope(await removeMember(ctx, inOther.profileId, by), 409, 'MANAGES_CHILD_PROFILE');
    });

    it('Edge: удаление из обеих семей одновременно — аккаунта не остаётся', async () => {
      const inOther = await addMembership(ctx, other, person);
      const cookies = [await sessionCookie(ctx, homeAdmin), await sessionCookie(ctx, otherAdmin)];
      const gate = pauseTransaction(ctx.db, { at: 'commit', match: /delete from "profile"/ });

      try {
        const first = removeMember(ctx, person.profileId, { cookie: cookies[0]! });
        await gate.paused;
        const second = removeMember(ctx, inOther.profileId, { cookie: cookies[1]! });
        await waitUntilBlockedBy(ctx, await gate.client);
        gate.release();

        expect((await first).statusCode).toBe(204);
        expect((await second).statusCode).toBe(204);
      } finally {
        gate.release();
        gate.restore();
      }
      expect(await ctx.db.select().from(user).where(eq(user.id, person.userId))).toEqual([]);
    });

    it('Edge: удаление ждёт вступление в другую семью — аккаунт остаётся в новой', async () => {
      const { token } = await createInvitation(ctx, other, otherAdmin);
      const adminCookie = await sessionCookie(ctx, homeAdmin);
      const gate = pauseTransaction(ctx.db, { at: 'commit', match: /insert into "member"/ });

      try {
        const joining = join(token);
        await gate.paused;
        const removing = removeMember(ctx, person.profileId, { cookie: adminCookie });
        await waitUntilBlockedBy(ctx, await gate.client);
        gate.release();

        await joining;
        expect((await removing).statusCode).toBe(204);
      } finally {
        gate.release();
        gate.restore();
      }
      const again = await signIn(ctx, person.email, person.password);
      expect(await openFamilyId(cookieOf(again))).toBe(other.id);
    });

    it('после удаления из всех семей email свободен: вступление по приглашению → 201', async () => {
      await removeMember(ctx, person.profileId, { cookie: await sessionCookie(ctx, homeAdmin) });
      const { token } = await createInvitation(ctx, other, otherAdmin);

      expect((await acceptInvitation(ctx, token, { email: person.email })).statusCode).toBe(201);
    });
  });

  describe('US5: защита пароля', () => {
    it('US5.1: admin любой из семей — 409, действующие ссылки и сессии целы', async () => {
      const inOther = await addMembership(ctx, other, person);
      await ctx.db.insert(verification).values({
        identifier: 'by-email',
        value: person.userId,
        expiresAt: new Date(Date.now() + 60_000),
      });

      expectEnvelope(await issueReset(homeAdmin, person), 409, 'MEMBER_IN_OTHER_FAMILY');
      expectEnvelope(await issueReset(otherAdmin, inOther), 409, 'MEMBER_IN_OTHER_FAMILY');
      expect(await ctx.db.select().from(verification)).toHaveLength(1);
      expect(await openFamilyId()).toBe(home.id);
    });

    it.each([
      ['вступления', async () => join((await createInvitation(ctx, other, otherAdmin)).token)],
      ['создания семьи', async () => create('Новая')],
    ])('US5.2: ссылка, выпущенная до %s, не действует', async (_title, act) => {
      const token = await issueResetToken(ctx, homeAdmin, person);

      expect((await act()).statusCode).toBe(201);

      expect((await resetPassword(ctx, token)).statusCode).toBe(400);
      expect((await signIn(ctx, person.email, person.password)).statusCode).toBe(200);
    });

    it.each([
      ['вступления', async () => join((await createInvitation(ctx, other, otherAdmin)).token)],
      ['создания семьи', async () => create('Новая')],
    ])('R-12: после %s другие сессии аккаунта завершены, чужие — нет', async (_title, act) => {
      const older = await sessionCookie(ctx, person);
      const adminCookie = await sessionCookie(ctx, homeAdmin);

      expect((await act()).statusCode).toBe(201);

      expectEnvelope(await getMe(ctx, older), 401, 'UNAUTHENTICATED');
      expect(await familyIds()).toHaveLength(2);
      expect((await getMe(ctx, adminCookie)).statusCode).toBe(200);
    });

    it('US5.3, R-MAIL-09: снятие и удаление admin не отменяют ссылку из письма участника двух семей', async () => {
      const second = await addMember(ctx, home, { displayName: 'Вера', role: 'admin' });
      const third = await addMember(ctx, home, { displayName: 'Глеб', role: 'admin' });
      const single = await addMember(ctx, home, { displayName: 'Дина' });
      await addMembership(ctx, other, person);
      for (const { userId } of [person, single]) {
        await ctx.db.insert(verification).values({
          identifier: `link-${userId}`,
          value: userId,
          expiresAt: new Date(Date.now() + 60_000),
        });
      }
      const by = await sessionCookie(ctx, homeAdmin);
      const left = async () => (await ctx.db.select().from(verification)).map((row) => row.value);

      expect(
        (await changeRole(ctx, second.profileId, { role: 'member' }, { cookie: by })).statusCode,
      ).toBe(200);
      expect(await left()).toEqual([person.userId]);
      expect((await removeMember(ctx, third.profileId, { cookie: by })).statusCode).toBe(204);
      expect((await removeMember(ctx, person.profileId, { cookie: by })).statusCode).toBe(204);
      expect(await left()).toEqual([person.userId]);
    });

    it('R-7: участник вступил во время выпуска → 409, ссылки нет', async () => {
      const adminCookie = await sessionCookie(ctx, homeAdmin);
      const request = ctx.auth.api.requestPasswordReset;
      const auth = ctx.auth.api as unknown as Record<string, unknown>;
      auth.requestPasswordReset = async (input: Parameters<typeof request>[0]) => {
        const result = await request(input);
        // Вступление завершилось раньше второй проверки; его очистку ссылок обходим.
        await addMembership(ctx, other, person);
        return result;
      };

      try {
        expectEnvelope(
          await send(
            ctx,
            'POST',
            `/api/family/members/${person.profileId}/password-reset`,
            undefined,
            { cookie: adminCookie },
          ),
          409,
          'MEMBER_IN_OTHER_FAMILY',
        );
      } finally {
        auth.requestPasswordReset = request;
      }
      expect(await ctx.db.select().from(verification)).toEqual([]);
    });
  });

  it('US4.2: участника удалили, пока семья открывалась → 404, прежняя семья открыта', async () => {
    await addMembership(ctx, other, person);
    const auth = ctx.auth.api as unknown as Record<string, unknown>;
    const activate = ctx.auth.api.setActiveOrganization;
    auth.setActiveOrganization = async (input: Parameters<typeof activate>[0]) => {
      await ctx.db
        .delete(member)
        .where(and(eq(member.userId, person.userId), eq(member.organizationId, other.id)));
      return activate(input);
    };

    try {
      expectEnvelope(await open(other.id), 404, 'NOT_FOUND');
    } finally {
      auth.setActiveOrganization = activate;
    }
    expect(await openFamilyId()).toBe(home.id);
  });

  it('FR-004: одновременная смена языка из двух семей — оба ответа 200', async () => {
    await addMembership(ctx, other, person);
    const second = await sessionCookie(ctx, person);
    await open(other.id, second);

    for (let round = 0; round < 10; round += 1) {
      const answers = await Promise.all(
        [cookie, second].map((by, index) =>
          send(ctx, 'PATCH', '/api/me', { language: index ? 'ru' : 'en' }, { cookie: by }),
        ),
      );
      expect(answers.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
    }
    const [, profiles] = await rowsOf(person.userId);
    expect(new Set(profiles.map(({ language }) => language)).size).toBe(1);
  });

  it.each([
    ['FM-2', () => create('Новая'), [...Array<number>(9).fill(201), 409, 429]],
    ['FM-4', () => join('A'.repeat(43)), [...Array<number>(10).fill(410), 429]],
  ])('FR-006: %s — не больше 10 в час на пользователя', async (_title, act, expected) => {
    const statuses = [];
    for (let index = 0; index < 11; index += 1) statuses.push((await act()).statusCode);

    expect(statuses).toEqual(expected);
  });

  it('FR-006: FM-3 — не больше 60 в минуту на пользователя', async () => {
    let last = await open(home.id);
    for (let index = 0; index < 60; index += 1) last = await open(home.id);

    expectEnvelope(last, 429, 'RATE_LIMITED');
  });
});
