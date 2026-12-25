import {
  membersResponseSchema,
  sharedWishlistsResponseSchema,
  wishlistAccessSchema,
  type MembersResponse,
} from '@family-wishlist/shared';
import { and, eq, inArray, notExists, or } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  account,
  event,
  familyInvitation,
  member,
  organization,
  profile,
  session,
  shareLink,
  user,
  verification,
  wish,
  wishlist,
  wishlistItem,
  wishlistShare,
} from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createEvent,
  createFamily,
  createInvitation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
  createReservation,
} from '../../test/factories.js';
import {
  acceptInvitation,
  adminProfileIds,
  betterAuthCode,
  get,
  getMe,
  issueResetToken,
  listInvitations,
  listMembers,
  lookupInvitation,
  removeMember,
  resetPassword,
  roleOf,
  signIn,
  send,
} from '../../test/family-requests.js';
import { expectEnvelope, setCookies, type TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import { createArchivedList } from '../../test/archive.js';
import {
  cancelReservation,
  expectNoContent,
  expectRefusal,
  getGiftedReservations,
  getWishlistReservations,
  reservationRows,
  reservationsFor,
  reserve,
  wishlistReservationsOf,
} from '../../test/reservation-requests.js';

// T017 · E-12 `DELETE /api/family/members/:profileId`. Источник: specs/005-admin-panel/spec.md
// US1 (сценарии 1…9), FR-009…FR-017, FR-033, FR-037, FR-038, FR-042, Edge Cases;
// contracts/api.md, «Общие правила», E-12 «Уточнения», «Изоляция»; research.md R-2, R-5;
// data-model.md I-3, I-4; бриф AC-7…AC-11; ревью плана S-1, S-2, S-8. Удаление единственного
// admin (`409 LAST_ADMIN`) — `last-admin.test.ts` (T027). Данные вымышленные (C14).
// F5 AC-12, FR-034, D-22 (specs/006-wishlist-access/spec.md, F5 US5 сценарий 4, «Допущения»): доступы
// и ссылки вишлистов удалённого участника — проверка на уровне E-12 после мержа F7.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

type Family = { family: TestFamily; admin: TestUser };

// Состав удаляемого и данные, которые остаются: подготовка AC-7.
type Fixture = Family & {
  target: TestUser;
  targetCookie: string;
  adminCookie: string;
  resetToken: string;
  authoredInvitationId: string;
  acceptedInvitationId: string;
  adminWishId: string;
};

async function countRows(ctx: TestApp, target: TestUser): Promise<Record<string, number>> {
  const wishlists = await ctx.db
    .select({ id: wishlist.id })
    .from(wishlist)
    .where(eq(wishlist.ownerProfileId, target.profileId));
  const wishes = await ctx.db
    .select({ id: wish.id })
    .from(wish)
    .where(eq(wish.ownerProfileId, target.profileId));
  const items = await ctx.db
    .select({ wishlistId: wishlistItem.wishlistId })
    .from(wishlistItem)
    .where(
      or(
        inArray(wishlistItem.wishlistId, [UNKNOWN_ID, ...wishlists.map((row) => row.id)]),
        inArray(wishlistItem.wishId, [UNKNOWN_ID, ...wishes.map((row) => row.id)]),
      ),
    );

  return {
    user: (await ctx.db.select().from(user).where(eq(user.id, target.userId))).length,
    session: (await ctx.db.select().from(session).where(eq(session.userId, target.userId))).length,
    account: (await ctx.db.select().from(account).where(eq(account.userId, target.userId))).length,
    member: (await ctx.db.select().from(member).where(eq(member.userId, target.userId))).length,
    profile: (await ctx.db.select().from(profile).where(eq(profile.id, target.profileId))).length,
    wish: wishes.length,
    wishlist: wishlists.length,
    wishlistItem: items.length,
    event: (await ctx.db.select().from(event).where(eq(event.profileId, target.profileId))).length,
    // F5 D-22: доступы к вишлистам участника и доступы, где участник — получатель. Строка без
    // вишлиста — тоже его: после удаления вишлистов участника по ним уже не найти.
    wishlistShare: (
      await ctx.db
        .select({ wishlistId: wishlistShare.wishlistId })
        .from(wishlistShare)
        .where(
          or(
            eq(wishlistShare.recipientProfileId, target.profileId),
            inArray(wishlistShare.wishlistId, [UNKNOWN_ID, ...wishlists.map((row) => row.id)]),
            notExists(
              ctx.db
                .select({ id: wishlist.id })
                .from(wishlist)
                .where(eq(wishlist.id, wishlistShare.wishlistId)),
            ),
          ),
        )
    ).length,
    shareLink: (
      await ctx.db
        .select({ id: shareLink.id })
        .from(shareLink)
        .where(
          or(
            inArray(shareLink.wishlistId, [UNKNOWN_ID, ...wishlists.map((row) => row.id)]),
            notExists(
              ctx.db
                .select({ id: wishlist.id })
                .from(wishlist)
                .where(eq(wishlist.id, shareLink.wishlistId)),
            ),
          ),
        )
    ).length,
    verification: (
      await ctx.db.select().from(verification).where(eq(verification.value, target.userId))
    ).length,
  };
}

const NO_ROWS = {
  user: 0,
  session: 0,
  account: 0,
  member: 0,
  profile: 0,
  wish: 0,
  wishlist: 0,
  wishlistItem: 0,
  event: 0,
  wishlistShare: 0,
  shareLink: 0,
  verification: 0,
};

async function invitationRow(ctx: TestApp, id: string) {
  const [row] = await ctx.db.select().from(familyInvitation).where(eq(familyInvitation.id, id));

  if (!row) throw new Error(`Нет приглашения ${id}`);
  return row;
}

async function memberIds(ctx: TestApp, cookie: string): Promise<string[]> {
  const response = await listMembers(ctx, cookie);

  expect(response.statusCode).toBe(200);
  return membersResponseSchema
    .parse(response.json<MembersResponse>())
    .members.map((row) => row.profileId);
}

function expectRemoved(response: TestResponse): void {
  expect(response.statusCode).toBe(204);
  expect(response.body).toBe('');
}

async function fixture(ctx: TestApp): Promise<Fixture> {
  const { family, admin } = await createFamily(ctx);
  const target = await addMember(ctx, family);

  const wishes = [
    await createWish(ctx, { family, profileId: target.profileId }),
    await createWish(ctx, { family, profileId: target.profileId }),
  ];
  const targetEvent = await createEvent(ctx, { family, profileId: target.profileId });
  const targetWishlist = await createWishlist(ctx, {
    family,
    profileId: target.profileId,
    eventId: targetEvent.id,
  });
  await addToWishlist(ctx, {
    wishlistId: targetWishlist.id,
    wishId: wishes[0]!.id,
    familyId: family.id,
  });
  const adminWish = await createWish(ctx, { family, profileId: admin.profileId });
  // F5: вишлист участника открыт admin и по ссылке; участник — получатель вишлиста admin.
  await shareWishlist(ctx, { family, wishlistId: targetWishlist.id, profileId: admin.profileId });
  await createShareLink(ctx, { family, wishlistId: targetWishlist.id });
  const adminWishlist = await createWishlist(ctx, { family, profileId: admin.profileId });
  await shareWishlist(ctx, { family, wishlistId: adminWishlist.id, profileId: target.profileId });

  const targetCookie = await sessionCookie(ctx, target);
  const resetToken = await issueResetToken(ctx, admin, target);
  const authored = await createInvitation(ctx, family, target);
  const accepted = await createInvitation(ctx, family, admin, { state: 'used', usedBy: target });

  return {
    family,
    admin,
    target,
    targetCookie,
    adminCookie: await sessionCookie(ctx, admin),
    resetToken,
    authoredInvitationId: authored.id,
    acceptedInvitationId: accepted.id,
    adminWishId: adminWish.id,
  };
}

// Ответ 204 без изменчивых заголовков: сравнение «одинаковый ответ» (FR-037).
function stableHeaders(response: TestResponse): Record<string, unknown> {
  return Object.fromEntries(Object.entries(response.headers).filter(([name]) => name !== 'date'));
}

describe('T017 E-12 DELETE /api/family/members/:profileId', () => {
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

  describe('удаление участника (US1 сценарий 1, AC-7)', () => {
    it('T017 AC-7, FR-011, I-3, SC-003, F5 FR-034: 204 без тела; строк участника нет в user, session, account, member, profile, wish, wishlist, wishlist_item, event, wishlist_share, share_link, verification', async () => {
      const f = await fixture(ctx);

      expect(await countRows(ctx, f.target)).toEqual({
        user: 1,
        session: 1,
        account: 1,
        member: 1,
        profile: 1,
        wish: 2,
        wishlist: 1,
        wishlistItem: 1,
        event: 1,
        wishlistShare: 2,
        shareLink: 1,
        verification: 1,
      });

      const response = await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie });

      expectRemoved(response);
      expect(await countRows(ctx, f.target)).toEqual(NO_ROWS);
    });

    it('T017 AC-7, FR-011: данные admin и строка семьи на месте', async () => {
      const f = await fixture(ctx);

      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));

      expect(
        await ctx.db.select().from(organization).where(eq(organization.id, f.family.id)),
      ).toHaveLength(1);
      expect(await ctx.db.select().from(wish).where(eq(wish.id, f.adminWishId))).toHaveLength(1);
      expect(await roleOf(ctx, f.admin)).toBe('admin');
      expect((await getMe(ctx, f.adminCookie)).statusCode).toBe(200);
    });

    it('T017 FR-015, I-4, D-20: приглашения, выпущенные и принятые участником, остаются с пустыми ссылками на профиль', async () => {
      const f = await fixture(ctx);

      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));

      const authored = await invitationRow(ctx, f.authoredInvitationId);
      const accepted = await invitationRow(ctx, f.acceptedInvitationId);

      expect(authored.familyId).toBe(f.family.id);
      expect(authored.createdByProfileId).toBeNull();
      expect(accepted.familyId).toBe(f.family.id);
      expect(accepted.usedByProfileId).toBeNull();
      expect(accepted.usedAt).not.toBeNull();
    });

    it('T017 FR-017: действовавшее приглашение с автором-участником отозвано — revoked_at задан, used_at пуст', async () => {
      const f = await fixture(ctx);

      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));

      const authored = await invitationRow(ctx, f.authoredInvitationId);

      expect(authored.revokedAt).not.toBeNull();
      expect(authored.usedAt).toBeNull();
    });

    it('T017 FR-016, AC-7: E-4 после удаления — без участника', async () => {
      const f = await fixture(ctx);

      expect(await memberIds(ctx, f.adminCookie)).toContain(f.target.profileId);
      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));

      expect(await memberIds(ctx, f.adminCookie)).toEqual([f.admin.profileId]);
    });

    it('T017 FR-012, US1 сценарий 1: следующий запрос с прежней cookie участника → 401 UNAUTHENTICATED', async () => {
      const f = await fixture(ctx);

      expect((await getMe(ctx, f.targetCookie)).statusCode).toBe(200);
      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));

      expectEnvelope(await getMe(ctx, f.targetCookie), 401, 'UNAUTHENTICATED');
      expectEnvelope(await listMembers(ctx, f.targetCookie), 401, 'UNAUTHENTICATED');
    });

    it('T017 Edge Cases, S-8: две сессии участника — после удаления обе → 401 UNAUTHENTICATED', async () => {
      const f = await fixture(ctx);
      const second = await sessionCookie(ctx, f.target);

      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));

      expectEnvelope(await getMe(ctx, f.targetCookie), 401, 'UNAUTHENTICATED');
      expectEnvelope(await getMe(ctx, second), 401, 'UNAUTHENTICATED');
    });

    it('T017 FR-013, AC-10, US1 сценарий 5: вход с прежними email и паролем → 401 INVALID_EMAIL_OR_PASSWORD, тело как у неизвестного email', async () => {
      const f = await fixture(ctx);

      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));

      const deleted = await signIn(ctx, f.target.email, f.target.password);
      const unknown = await signIn(ctx, 'nobody-f7@example.test', f.target.password);

      expect(deleted.statusCode).toBe(401);
      expect(betterAuthCode(deleted)).toBe('INVALID_EMAIL_OR_PASSWORD');
      expect(unknown.statusCode).toBe(401);
      expect(deleted.json<unknown>()).toEqual(unknown.json<unknown>());
    });

    it('T017 FR-011, Edge Cases: ссылка сброса удалённого → POST /api/auth/reset-password 400 INVALID_TOKEN', async () => {
      const f = await fixture(ctx);

      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));

      const response = await resetPassword(ctx, f.resetToken);

      expect(response.statusCode).toBe(400);
      expect(betterAuthCode(response)).toBe('INVALID_TOKEN');
    });

    it('T017 AC-11, FR-014, US1 сценарий 6: новое приглашение, E-10 с прежним email → новый аккаунт и профиль, роль member, без желаний, вишлистов и событий', async () => {
      const f = await fixture(ctx);

      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));

      const invitation = await createInvitation(ctx, f.family, f.admin);
      const accepted = await acceptInvitation(ctx, invitation.token, { email: f.target.email });

      expect(accepted.statusCode).toBe(201);

      const [created] = await ctx.db.select().from(user).where(eq(user.email, f.target.email));

      expect(created).toBeDefined();
      expect(created!.id).not.toBe(f.target.userId);

      const [createdProfile] = await ctx.db
        .select()
        .from(profile)
        .where(eq(profile.userId, created!.id));

      expect(createdProfile).toBeDefined();
      expect(createdProfile!.id).not.toBe(f.target.profileId);
      expect(createdProfile!.familyId).toBe(f.family.id);

      const [membership] = await ctx.db
        .select({ role: member.role })
        .from(member)
        .where(and(eq(member.userId, created!.id), eq(member.organizationId, f.family.id)));

      expect(membership?.role).toBe('member');
      expect(
        await countRows(ctx, {
          ...f.target,
          userId: created!.id,
          profileId: createdProfile!.id,
        }),
      ).toMatchObject({ wish: 0, wishlist: 0, wishlistItem: 0, event: 0 });
    });
  });

  describe('удаление admin (US1 сценарии 3, 4)', () => {
    it('T017 AC-8, US1 сценарий 3: два admin — А удаляет второго admin → 204; А остаётся admin', async () => {
      const { family, admin } = await createFamily(ctx);
      const second = await addMember(ctx, family, { role: 'admin' });
      const cookie = await sessionCookie(ctx, admin);

      expectRemoved(await removeMember(ctx, second.profileId, { cookie }));

      expect(await countRows(ctx, second)).toEqual(NO_ROWS);
      expect(await adminProfileIds(ctx, family)).toEqual([admin.profileId]);
      expect((await listInvitations(ctx, cookie)).statusCode).toBe(200);
    });

    it('T017 AC-9, RK-4, US1 сценарий 4: второй admin удаляет себя → 204; cookie ответом не очищается; следующий запрос с ней → 401', async () => {
      const { family, admin } = await createFamily(ctx);
      const second = await addMember(ctx, family, { role: 'admin' });
      const secondCookie = await sessionCookie(ctx, second);

      const response = await removeMember(ctx, second.profileId, { cookie: secondCookie });

      expectRemoved(response);
      expect(setCookies(response).filter((line) => line.includes('session_token'))).toEqual([]);
      expectEnvelope(await getMe(ctx, secondCookie), 401, 'UNAUTHENTICATED');
      expect(await countRows(ctx, second)).toEqual(NO_ROWS);
      expect(await adminProfileIds(ctx, family)).toEqual([admin.profileId]);
    });
  });

  describe('повтор и гонка (Edge Cases, S-8)', () => {
    it('T017 Edge Cases: повторное удаление того же profileId → 404 NOT_FOUND', async () => {
      const f = await fixture(ctx);

      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(
        await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }),
        404,
        'NOT_FOUND',
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T017 S-8: два admin одновременно удаляют одного участника — один 204 и один 404 NOT_FOUND, 500 нет; строк участника нет', async () => {
      const f = await fixture(ctx);
      const second = await addMember(ctx, f.family, { role: 'admin' });
      const secondCookie = await sessionCookie(ctx, second);

      const responses = await Promise.all([
        removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }),
        removeMember(ctx, f.target.profileId, { cookie: secondCookie }),
      ]);
      const statuses = responses.map((response) => response.statusCode).sort();

      expect(statuses).toEqual([204, 404]);
      expectEnvelope(
        responses.find((response) => response.statusCode === 404)!,
        404,
        'NOT_FOUND',
      );
      expect(await countRows(ctx, f.target)).toEqual(NO_ROWS);
      expect(await adminProfileIds(ctx, f.family)).toEqual(
        [f.admin.profileId, second.profileId].sort(),
      );
    });
  });

  describe('ссылки сброса пароля (FR-042, S-1)', () => {
    it('T017 FR-042, S-1, US1 сценарий 9: удаление admin — все ссылки сброса семьи перестают действовать, в том числе выпущенные оставшимся admin; пароли прежние; ссылка другой семьи действует', async () => {
      const { family, admin } = await createFamily(ctx);
      const second = await addMember(ctx, family, { role: 'admin' });
      const target = await addMember(ctx, family);
      const other = await addMember(ctx, family);
      const foreign = await createFamily(ctx);
      const foreignMember = await addMember(ctx, foreign.family);

      const tokens = [
        await issueResetToken(ctx, second, admin),
        await issueResetToken(ctx, second, target),
        await issueResetToken(ctx, admin, other),
      ];
      const foreignToken = await issueResetToken(ctx, foreign.admin, foreignMember);

      expectRemoved(
        await removeMember(ctx, second.profileId, { cookie: await sessionCookie(ctx, admin) }),
      );

      for (const token of tokens) {
        const response = await resetPassword(ctx, token);

        expect(response.statusCode).toBe(400);
        expect(betterAuthCode(response)).toBe('INVALID_TOKEN');
      }
      for (const person of [admin, target, other]) {
        expect((await signIn(ctx, person.email, person.password)).statusCode).toBe(200);
      }
      expect((await resetPassword(ctx, foreignToken)).statusCode).toBe(200);
    });

    it('T017 FR-042, Edge Cases: удаление member — ссылка сброса другого участника действует', async () => {
      const { family, admin } = await createFamily(ctx);
      const target = await addMember(ctx, family);
      const other = await addMember(ctx, family);
      const token = await issueResetToken(ctx, admin, other);

      expectRemoved(
        await removeMember(ctx, target.profileId, { cookie: await sessionCookie(ctx, admin) }),
      );

      expect((await resetPassword(ctx, token)).statusCode).toBe(200);
    });
  });

  describe('приглашения удалённого (FR-017, S-2)', () => {
    it('T017 FR-017, S-2, US1 сценарий 8: действующее приглашение удалённого admin отозвано, автор пуст, E-9 и E-10 по токену → 410; прочие состояния не изменены; приглашение оставшегося admin действует', async () => {
      const { family, admin } = await createFamily(ctx);
      const second = await addMember(ctx, family, { role: 'admin' });
      const joined = await addMember(ctx, family);

      const active = await createInvitation(ctx, family, second);
      const used = await createInvitation(ctx, family, second, { state: 'used', usedBy: joined });
      const revoked = await createInvitation(ctx, family, second, { state: 'revoked' });
      const expired = await createInvitation(ctx, family, second, { state: 'expired' });
      const own = await createInvitation(ctx, family, admin);

      const before = {
        used: await invitationRow(ctx, used.id),
        revoked: await invitationRow(ctx, revoked.id),
        expired: await invitationRow(ctx, expired.id),
      };

      expectRemoved(
        await removeMember(ctx, second.profileId, { cookie: await sessionCookie(ctx, admin) }),
      );

      const activeRow = await invitationRow(ctx, active.id);

      expect(activeRow.revokedAt).not.toBeNull();
      expect(activeRow.usedAt).toBeNull();
      expect(activeRow.createdByProfileId).toBeNull();
      expectEnvelope(await lookupInvitation(ctx, active.token), 410, 'INVITATION_INVALID');
      expectEnvelope(await acceptInvitation(ctx, active.token), 410, 'INVITATION_INVALID');

      for (const [name, row] of Object.entries(before)) {
        const after = await invitationRow(ctx, row.id);

        expect({ name, ...pick(after) }).toEqual({ name, ...pick(row) });
        expect(after.createdByProfileId, name).toBeNull();
      }

      const ownRow = await invitationRow(ctx, own.id);

      expect(ownRow.revokedAt).toBeNull();
      expect(ownRow.createdByProfileId).toBe(admin.profileId);
      expect((await lookupInvitation(ctx, own.token)).statusCode).toBe(200);
    });
  });

  describe('доступы и ссылки вишлистов удалённого (F5 AC-12, FR-034, D-22)', () => {
    // G-1 без сессии: токен в `Authorization`, лимит 60 / мин на IP — свой адрес (F5 R-13).
    function guestView(token: string) {
      return ctx.app.inject({
        method: 'GET',
        url: '/api/public/wishlist',
        headers: { authorization: `Bearer ${token}` },
        remoteAddress: '203.0.113.212',
      });
    }

    // SH-1 получателя: id открытых ему вишлистов первой страницы.
    async function sharedIds(cookie: string): Promise<string[]> {
      const response = await get(ctx, '/api/shared-wishlists', cookie);

      expect(response.statusCode).toBe(200);
      return sharedWishlistsResponseSchema
        .parse(response.json<unknown>())
        .wishlists.map((row) => row.id);
    }

    function getAccess(wishlistId: string, cookie: string) {
      return ctx.app.inject({
        method: 'GET',
        url: `/api/wishlists/${wishlistId}/access`,
        headers: { cookie },
      });
    }

    it('F5 AC-12, FR-034, D-22, EC-10: вишлист удалённого с получателем и ссылкой — после E-12 строк wishlist_share и share_link нет, G-1 с токеном → 404 NOT_FOUND; получатель: SH-2 → 404 NOT_FOUND, SH-1 вишлист не показывает', async () => {
      const { family, admin } = await createFamily(ctx);
      const target = await addMember(ctx, family);
      const recipient = await addMember(ctx, family);
      const list = await createWishlist(ctx, { family, profileId: target.profileId });
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
      const link = await createShareLink(ctx, { family, wishlistId: list.id });
      const recipientCookie = await sessionCookie(ctx, recipient);

      expect((await guestView(link.token)).statusCode).toBe(200);
      expect((await get(ctx, `/api/shared-wishlists/${list.id}`, recipientCookie)).statusCode).toBe(
        200,
      );
      expect(await sharedIds(recipientCookie)).toEqual([list.id]);

      expectRemoved(
        await removeMember(ctx, target.profileId, { cookie: await sessionCookie(ctx, admin) }),
      );

      // EC-10 (specs/006-wishlist-access/spec.md, Edge Cases): владелец удалён — получатель
      // получает «не найдено», в списке открытых вишлистов этого вишлиста нет.
      expectEnvelope(
        await get(ctx, `/api/shared-wishlists/${list.id}`, recipientCookie),
        404,
        'NOT_FOUND',
      );
      expect(await sharedIds(recipientCookie)).toEqual([]);

      expect(
        await ctx.db.select().from(wishlistShare).where(eq(wishlistShare.wishlistId, list.id)),
      ).toEqual([]);
      expect(
        await ctx.db
          .select()
          .from(wishlistShare)
          .where(eq(wishlistShare.recipientProfileId, recipient.profileId)),
      ).toEqual([]);
      expect(await ctx.db.select().from(shareLink).where(eq(shareLink.id, link.id))).toEqual([]);
      expectEnvelope(await guestView(link.token), 404, 'NOT_FOUND');
    });

    it('F5 AC-12, FR-034, F5 US5 сценарий 4: удалённый — получатель вишлиста другого участника; после E-12 его строки wishlist_share нет, L-11 владельца его не показывает, прочий доступ на месте', async () => {
      const { family, admin } = await createFamily(ctx);
      const owner = await addMember(ctx, family);
      const target = await addMember(ctx, family);
      const other = await addMember(ctx, family);
      const list = await createWishlist(ctx, { family, profileId: owner.profileId });
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: target.profileId });
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: other.profileId });
      const ownerCookie = await sessionCookie(ctx, owner);

      const before = await getAccess(list.id, ownerCookie);

      expect(before.statusCode).toBe(200);
      expect(
        wishlistAccessSchema.parse(before.json<unknown>()).recipients.map((row) => row.profileId),
      ).toContain(target.profileId);

      expectRemoved(
        await removeMember(ctx, target.profileId, { cookie: await sessionCookie(ctx, admin) }),
      );

      expect(
        await ctx.db
          .select()
          .from(wishlistShare)
          .where(eq(wishlistShare.recipientProfileId, target.profileId)),
      ).toEqual([]);

      const after = await getAccess(list.id, ownerCookie);

      expect(after.statusCode).toBe(200);
      expect(wishlistAccessSchema.parse(after.json<unknown>())).toEqual({
        recipients: [{ profileId: other.profileId, displayName: other.displayName }],
        link: { active: false },
      });
    });
  });

  describe('одинаковый ответ (FR-037, N-PRV-02)', () => {
    it('T017 FR-037, N-PRV-02: удаление участника без данных и с данными — тот же статус, заголовки и пустое тело', async () => {
      const f = await fixture(ctx);
      const empty = await addMember(ctx, f.family);

      const withData = await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie });
      const withoutData = await removeMember(ctx, empty.profileId, { cookie: f.adminCookie });

      expectRemoved(withData);
      expectRemoved(withoutData);
      expect(stableHeaders(withoutData)).toEqual(stableHeaders(withData));
    });
  });

  describe('изоляция и 404 (FR-033, N-SEC-02, AC-19)', () => {
    it('T017 N-SEC-02, AC-19, US4 сценарий 3: admin семьи Б удаляет участника семьи А → 404, БД без изменений; тот же запрос admin семьи А → 204', async () => {
      const f = await fixture(ctx);
      const foreign = await createFamily(ctx);

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, foreign.admin),
        request: {
          method: 'DELETE',
          url: `/api/family/members/${f.target.profileId}`,
          headers: { origin: ctx.config.appUrl },
        },
      });

      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));
    });

    it('T017 FR-033: детский профиль своей семьи, несуществующий UUID, удалённый участник и не-UUID → один и тот же 404, тело — только конверт, БД без изменений', async () => {
      const f = await fixture(ctx);
      // managedBy — участник, которого тест не удаляет: FK без каскада (R-14).
      const child = await createChildProfile(ctx, f.family, f.admin);
      const gone = await addMember(ctx, f.family);

      // Удаление реального участника — роут есть, 404 ниже даёт обработчик.
      expectRemoved(await removeMember(ctx, gone.profileId, { cookie: f.adminCookie }));

      for (const [name, id] of [
        ['детский профиль', child.profileId],
        ['несуществующий UUID', UNKNOWN_ID],
        ['удалённый участник', gone.profileId],
        ['не UUID', 'not-a-uuid'],
        ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
        ['100 символов', 'a'.repeat(100)],
      ] as const) {
        const before = await dbSnapshot(ctx.db);
        const response = await removeMember(ctx, id, { cookie: f.adminCookie });

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>(), name).toEqual({
          error: { code: 'NOT_FOUND', message: 'NOT_FOUND' },
        });
        expect(await dbSnapshot(ctx.db), name).toEqual(before);
      }
    });

    it('T017 contracts/api.md «Уточнения»: параметр длиннее 100 символов → 400 VALIDATION_ERROR, fields: []', async () => {
      const f = await fixture(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await removeMember(ctx, 'a'.repeat(101), { cookie: f.adminCookie });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<{ error: { fields?: unknown } }>().error.fields).toEqual([]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('права, сессия, Origin (FR-032, FR-038, C19)', () => {
    it('T017 FR-032, permissions «Изменить роль / удалить участника…» — member ❌: удаление admin и себя → 403 FORBIDDEN, БД без изменений', async () => {
      const f = await fixture(ctx);
      const before = await dbSnapshot(ctx.db);

      for (const id of [f.admin.profileId, f.target.profileId]) {
        expectEnvelope(await removeMember(ctx, id, { cookie: f.targetCookie }), 403, 'FORBIDDEN');
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T017 US4 сценарий 5: без сессии → 401 UNAUTHENTICATED, БД без изменений', async () => {
      const f = await fixture(ctx);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await removeMember(ctx, f.target.profileId), 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T017 FR-038: без Origin и с чужим Origin → 403 ORIGIN_NOT_ALLOWED, БД без изменений; с Origin приложения → 204', async () => {
      const f = await fixture(ctx);
      const before = await dbSnapshot(ctx.db);

      for (const origin of [null, FOREIGN_ORIGIN]) {
        expectEnvelope(
          await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);

      expectRemoved(await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie }));
    });

    it('T017 contracts/api.md F1 «Общие правила»: ответ 204 — Cache-Control: no-store', async () => {
      const f = await fixture(ctx);

      const response = await removeMember(ctx, f.target.profileId, { cookie: f.adminCookie });

      expectRemoved(response);
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  // F9 T049. Источник: specs/011-gift-history/tasks.md T049; spec.md US7.1…US7.3, US5.5, FR-034, FR-035,
  // FR-041, FR-043; research.md R-9; AC-11, D-42, D-47, N-PRV-06, SC-008.
  describe('F9 T049: брони удалённого дарящего и владельца (US7, FR-041, FR-043)', () => {
    // Борис подарил `gift` владельца и `childGift` ребёнка, `booked` забронировал. Архивные вишлисты
    // открыты Борису, Вере и admin; `gift` и `booked` — ещё и в активном вишлисте, открытом Вере.
    async function setupGifts() {
      const { family, admin } = await createFamily(ctx);
      const owner = await addMember(ctx, family, { displayName: 'Анна' });
      const giver = await addMember(ctx, family, { displayName: 'Борис Дарящий' });
      const other = await addMember(ctx, family, { displayName: 'Вера' });
      const child = await createChildProfile(ctx, family, other, 'Маша');
      const wishOf = (profileId: string) => createWish(ctx, { family, profileId });
      const gift = await wishOf(owner.profileId);
      const booked = await wishOf(owner.profileId);
      const childGift = await wishOf(child.profileId);
      const recipients = [giver, admin];
      const { list: archive } = await createArchivedList(ctx, {
        family,
        profileId: owner.profileId,
        wishes: [gift, booked],
        recipients,
      });
      const { list: childArchive } = await createArchivedList(ctx, {
        family,
        profileId: child.profileId,
        wishes: [childGift],
        recipients,
      });
      const active = await createWishlist(ctx, { family, profileId: owner.profileId });
      for (const { id } of [gift, booked]) {
        await addToWishlist(ctx, { wishlistId: active.id, wishId: id, familyId: family.id });
      }
      await shareWishlist(ctx, { family, wishlistId: active.id, profileId: other.profileId });
      const status = 'gifted' as const;
      const rows = {
        gift: await createReservation(ctx, { wish: gift, reserver: giver, status }),
        childGift: await createReservation(ctx, { wish: childGift, reserver: giver, status }),
        booked: await createReservation(ctx, { wish: booked, reserver: giver }),
      };

      return {
        owner,
        giver,
        child,
        wishes: { gift, booked, childGift },
        archive,
        childArchive,
        rows,
        cookies: {
          admin: await sessionCookie(ctx, admin),
          owner: await sessionCookie(ctx, owner),
          giver: await sessionCookie(ctx, giver),
          other: await sessionCookie(ctx, other),
        },
      };
    }

    async function giftedIds(cookie: string): Promise<string[]> {
      const response = await getGiftedReservations(ctx, { cookie });
      expect(response.statusCode, response.body).toBe(200);
      return response
        .json<{ reservations: { id: string }[] }>()
        .reservations.map(({ id }) => id)
        .sort();
    }

    it('F9 T049 US7.1, US7.2, AC-11, FR-041, D-42, D-47, N-PRV-06, SC-008: удалён дарящий — активная стёрта, желание свободно; подаренные остаются без профиля, id и имени в БД нет; владельцу gifted: true, admin и управляющему — taken без имени и id', async () => {
      const s = await setupGifts();

      const removed = await removeMember(ctx, s.giver.profileId, { cookie: s.cookies.admin });
      expect(removed.statusCode, removed.body).toBe(204);

      const nameless = { reserverProfileId: null, status: 'gifted' };
      const left = await reservationRows(ctx);
      expect(left).toHaveLength(2);
      expect(left).toEqual(
        expect.arrayContaining([
          { ...s.rows.gift, ...nameless },
          { ...s.rows.childGift, ...nameless },
        ]),
      );
      const stored = JSON.stringify(await dbSnapshot(ctx.db));
      expect(stored.includes(s.giver.profileId), 'id профиля в БД').toBe(false);
      expect(stored.includes(s.giver.displayName), 'имя в БД').toBe(false);

      const seen = await get(ctx, `/api/wishes/${s.wishes.gift.id}`, s.cookies.owner);
      expect(seen.json<{ gifted: boolean }>().gifted).toBe(true);
      expect(await reservationsFor(ctx, s.archive.id, s.cookies.admin)).toEqual([
        { wishId: s.wishes.gift.id, state: 'taken', gifted: true },
      ]);
      const ofChild = await getWishlistReservations(ctx, s.childArchive.id, {
        cookie: s.cookies.other,
        profileId: s.child.profileId,
      });
      expect(wishlistReservationsOf(ofChild)).toEqual([
        { wishId: s.wishes.childGift.id, state: 'taken', gifted: true },
      ]);

      const reserveAs = (wishId: string) => reserve(ctx, wishId, { cookie: s.cookies.other });
      expectRefusal(await reserveAs(s.wishes.gift.id), 409, 'WISH_ALREADY_RESERVED');
      expectNoContent(await reserveAs(s.wishes.booked.id));
    });

    it('F9 T049 US5.5, FR-034, FR-035, D-47: обезличенную после E-12 не снимают ни admin, ни управляющий, ни владелец → 404, строки прежние', async () => {
      const s = await setupGifts();
      await removeMember(ctx, s.giver.profileId, { cookie: s.cookies.admin });
      const before = await reservationRows(ctx);
      expect(before).toHaveLength(2);

      for (const { id } of [s.rows.gift, s.rows.childGift]) {
        for (const options of [
          { cookie: s.cookies.admin },
          { cookie: s.cookies.other },
          { cookie: s.cookies.other, profileId: s.child.profileId },
          { cookie: s.cookies.owner },
        ]) {
          expectRefusal(await cancelReservation(ctx, id, options), 404, 'NOT_FOUND');
        }
      }
      expect(await reservationRows(ctx)).toEqual(before);
    });

    it.each([
      ['владелец, E-12', 'owner', (s) => `/api/family/members/${s.owner.profileId}`],
      ['ребёнок, CH-5', 'child', (s) => `/api/family/children/${s.child.profileId}`],
    ] as const satisfies readonly (readonly [
      string,
      'owner' | 'child',
      (s: Awaited<ReturnType<typeof setupGifts>>) => string,
    ])[])(
      'F9 T049 US7.3, AC-11, FR-043, SC-008: удалён %s — подаренных и активных на его желания нет, в «Подаренных» дарящего их нет; прочие прежние',
      async (_title, who, urlOf) => {
        const s = await setupGifts();
        const { gift, booked, childGift } = s.rows;
        const response = await send(ctx, 'DELETE', urlOf(s), undefined, {
          cookie: s.cookies.admin,
        });
        expect(response.statusCode, response.body).toBe(204);

        const left = who === 'owner' ? [childGift] : [gift, booked];
        const rows = await reservationRows(ctx);
        expect(rows).toHaveLength(left.length);
        expect(rows).toEqual(expect.arrayContaining(left));
        expect(await giftedIds(s.cookies.giver)).toEqual([
          who === 'owner' ? childGift.id : gift.id,
        ]);
      },
    );
  });
});

function pick(row: { usedAt: Date | null; revokedAt: Date | null; expiresAt: Date }) {
  return { usedAt: row.usedAt, revokedAt: row.revokedAt, expiresAt: row.expiresAt };
}
