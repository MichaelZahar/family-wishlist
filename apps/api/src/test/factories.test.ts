import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  event,
  familyInvitation,
  feedEntry,
  feedMark,
  hiddenReminder,
  member,
  organization,
  profile,
  reservation,
  session,
  shareLink,
  user,
  wish,
  wishlist,
  wishlistItem,
  wishlistShare,
} from '../db/schema/index.js';
import { archiveDay } from '../modules/archive/day.js';
import { todayUtcMinus12 } from '../modules/events/dates.js';
import { hashToken } from '../modules/invitations/token.js';
import { wishFingerprint } from '../modules/reservations/fingerprint.js';
import {
  addMember,
  addToWishlist,
  ageFeed,
  createChildProfile,
  createEvent,
  createFamily,
  createFeedEntry,
  createGuestReservation,
  createInvitation,
  createReservation,
  createShareLink,
  createTestContext,
  createTwoFamilies,
  createWish,
  createWishlist,
  hideReminder,
  INVITATION_TTL_MS,
  invitationTokenHash,
  resetDb,
  sessionCookie,
  setFeedMark,
  shareWishlist,
  type TestContext,
} from './factories.js';

describe('T013 тестовые фабрики', () => {
  let ctx: TestContext;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('T013 createFamily: согласованные user, member (admin) и profile (I-1, I-2)', async () => {
    const { family, admin } = await createFamily(ctx, {
      familyName: 'Ивановы',
      admin: { displayName: 'Анна', language: 'en' },
    });

    const users = await ctx.db.select().from(user);
    const members = await ctx.db.select().from(member);
    const profiles = await ctx.db.select().from(profile);
    const families = await ctx.db.select().from(organization);

    expect(families).toEqual([expect.objectContaining({ id: family.id, name: 'Ивановы' })]);
    expect(users).toEqual([expect.objectContaining({ id: admin.userId, email: admin.email })]);
    expect(members).toEqual([
      expect.objectContaining({ userId: admin.userId, organizationId: family.id, role: 'admin' }),
    ]);
    expect(profiles).toEqual([
      expect.objectContaining({
        id: admin.profileId,
        userId: admin.userId,
        familyId: family.id,
        displayName: 'Анна',
        language: 'en',
        managedByProfileId: null,
      }),
    ]);
    expect(admin).toMatchObject({ role: 'admin', displayName: 'Анна', language: 'en' });
    expect(admin.email).toMatch(/^user-\d+@example\.test$/);
    expect(admin.password.length).toBeGreaterThanOrEqual(10);
  });

  it('T013 addMember: участие с ролью member и профиль в той же семье (I-1, I-2)', async () => {
    const { family } = await createFamily(ctx);
    const added = await addMember(ctx, family, { displayName: 'Пётр', language: 'ru' });

    const [memberRow] = await ctx.db.select().from(member).where(eq(member.userId, added.userId));
    const profiles = await ctx.db.select().from(profile).where(eq(profile.userId, added.userId));

    expect(memberRow).toMatchObject({ organizationId: family.id, role: 'member' });
    expect(profiles).toEqual([
      expect.objectContaining({
        id: added.profileId,
        familyId: family.id,
        displayName: 'Пётр',
        language: 'ru',
      }),
    ]);
    expect(added.role).toBe('member');
  });

  it('T013 sessionCookie: действующая сессия с активной семьёй пользователя', async () => {
    const { family, admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);

    const current = await ctx.auth.api.getSession({ headers: new Headers({ cookie }) });

    expect(current?.user.id).toBe(admin.userId);
    expect(current?.session.activeOrganizationId).toBe(family.id);
  });

  it('T013 createTwoFamilies: две семьи, в каждой admin и member, без пересечений', async () => {
    const { a, b } = await createTwoFamilies(ctx);

    expect(a.family.id).not.toBe(b.family.id);

    for (const side of [a, b]) {
      const rows = await ctx.db
        .select({ userId: member.userId, role: member.role })
        .from(member)
        .where(eq(member.organizationId, side.family.id));
      const profiles = await ctx.db
        .select({ id: profile.id })
        .from(profile)
        .where(eq(profile.familyId, side.family.id));

      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          { userId: side.admin.userId, role: 'admin' },
          { userId: side.member.userId, role: 'member' },
        ]),
      );
      expect(profiles.map((row) => row.id).sort()).toEqual(
        [side.admin.profileId, side.member.profileId].sort(),
      );
    }

    const cookieB = await sessionCookie(ctx, b.member);
    const sessionB = await ctx.auth.api.getSession({ headers: new Headers({ cookie: cookieB }) });

    expect(sessionB?.session.activeOrganizationId).toBe(b.family.id);
  });

  it('T048 createInvitation: действующее приглашение — в БД только SHA-256 токена (hex), срок 7 дней (R-2, D-08)', async () => {
    const { family, admin } = await createFamily(ctx);

    const invitation = await createInvitation(ctx, family, admin);
    const rows = await ctx.db.select().from(familyInvitation);

    expect(invitation.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(invitation.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(invitation.tokenHash).toBe(invitationTokenHash(invitation.token));
    expect(rows).toEqual([
      {
        id: invitation.id,
        familyId: family.id,
        tokenHash: invitation.tokenHash,
        createdByProfileId: admin.profileId,
        createdAt: invitation.createdAt,
        expiresAt: new Date(invitation.createdAt.getTime() + INVITATION_TTL_MS),
        usedAt: null,
        usedByProfileId: null,
        revokedAt: null,
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain(invitation.token);
  });

  it('T048 createInvitation: состояния expired, used, revoked по data-model.md', async () => {
    const { family, admin } = await createFamily(ctx);
    const joined = await addMember(ctx, family);

    const expired = await createInvitation(ctx, family, admin, { state: 'expired' });
    const used = await createInvitation(ctx, family, admin, { state: 'used', usedBy: joined });
    const revoked = await createInvitation(ctx, family, admin, { state: 'revoked' });
    const rows = await ctx.db.select().from(familyInvitation);
    const byId = new Map(rows.map((row) => [row.id, row]));

    expect(byId.get(expired.id)).toMatchObject({ usedAt: null, revokedAt: null });
    expect(byId.get(expired.id)!.expiresAt.getTime()).toBeLessThan(Date.now());
    expect(byId.get(used.id)).toMatchObject({
      usedAt: expect.any(Date) as Date,
      usedByProfileId: joined.profileId,
      revokedAt: null,
    });
    expect(byId.get(used.id)!.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(byId.get(revoked.id)).toMatchObject({
      usedAt: null,
      usedByProfileId: null,
      revokedAt: expect.any(Date) as Date,
    });
  });

  it('T011 createWish: без переопределений — валидное желание в пуле профиля своей семьи; F3: imageUrl, store — null, parseStatus — not_parsed (D-01, FR-020)', async () => {
    const { family, admin } = await createFamily(ctx);

    const created = await createWish(ctx, { family, profileId: admin.profileId });
    const rows = await ctx.db.select().from(wish);

    expect(rows).toEqual([created]);
    expect(created).toMatchObject({
      familyId: family.id,
      ownerProfileId: admin.profileId,
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      deletedAt: null,
    });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.title.length).toBeGreaterThan(0);
    expect(created.title).toBe(created.title.trim());
    expect(created.createdAt).toBeInstanceOf(Date);
  });

  it('T011 createWish: поля переопределяются, включая imageUrl, store, parseStatus F3; цена — строка numeric(11, 2) (R-5, D-09, F3 R-5, R-17)', async () => {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const createdAt = new Date('2026-01-02T03:04:05.678Z');
    const deletedAt = new Date('2026-02-03T04:05:06.000Z');

    const created = await createWish(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Велосипед',
      description: 'Горный, 26 дюймов',
      url: 'https://shop.example.test/bike',
      price: '1500.5',
      currency: 'EUR',
      imageUrl: 'HTTPS://Img.example.test/Bike.png',
      store: 'Bike Shop',
      parseStatus: 'partial',
      createdAt,
      deletedAt,
    });
    const [row] = await ctx.db.select().from(wish).where(eq(wish.id, created.id));

    expect(row).toEqual({
      id: created.id,
      familyId: family.id,
      ownerProfileId: owner.profileId,
      title: 'Велосипед',
      description: 'Горный, 26 дюймов',
      url: 'https://shop.example.test/bike',
      price: '1500.50',
      currency: 'EUR',
      imageUrl: 'HTTPS://Img.example.test/Bike.png',
      store: 'Bike Shop',
      parseStatus: 'partial',
      createdAt,
      deletedAt,
    });
  });

  it('T011 createWish: два вызова — разные желания с разными названиями', async () => {
    const { family, admin } = await createFamily(ctx);

    const first = await createWish(ctx, { family, profileId: admin.profileId });
    const second = await createWish(ctx, { family, profileId: admin.profileId });

    expect(first.id).not.toBe(second.id);
    expect(first.title).not.toBe(second.title);
  });

  it('F4 T016 createEvent: без переопределений — валидное событие профиля своей семьи (D-01, FR-031)', async () => {
    const { family, admin } = await createFamily(ctx);

    const created = await createEvent(ctx, { family, profileId: admin.profileId });
    const rows = await ctx.db.select().from(event);

    expect(rows).toEqual([created]);
    expect(created).toMatchObject({ familyId: family.id, profileId: admin.profileId });
    expect(['birthday', 'anniversary', 'custom']).toContain(created.type);
    expect(created.title.length).toBeGreaterThan(0);
    expect(created.title).toBe(created.title.trim());
    expect(created.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof created.yearly).toBe('boolean');
    expect(created.createdAt).toBeInstanceOf(Date);
  });

  it('F4 T016 createEvent: поля переопределяются', async () => {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const createdAt = new Date('2026-01-02T03:04:05.678Z');

    const created = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      type: 'custom',
      title: 'Выпускной',
      date: '2027-06-20',
      yearly: false,
      createdAt,
    });
    const [row] = await ctx.db.select().from(event).where(eq(event.id, created.id));

    expect(row).toEqual({
      id: created.id,
      familyId: family.id,
      profileId: owner.profileId,
      type: 'custom',
      title: 'Выпускной',
      date: '2027-06-20',
      yearly: false,
      createdAt,
    });
  });

  it('F4 T016 createWishlist: без переопределений — валидный вишлист без события (D-01, FR-005)', async () => {
    const { family, admin } = await createFamily(ctx);

    const created = await createWishlist(ctx, { family, profileId: admin.profileId });
    const rows = await ctx.db.select().from(wishlist);

    expect(rows).toEqual([created]);
    expect(created).toMatchObject({
      familyId: family.id,
      ownerProfileId: admin.profileId,
      eventId: null,
    });
    expect(created.title.length).toBeGreaterThan(0);
    expect(created.title).toBe(created.title.trim());
    expect(created.createdAt).toBeInstanceOf(Date);
  });

  it('F4 T016 createWishlist: eventId, title и createdAt переопределяются', async () => {
    const { family, admin } = await createFamily(ctx);
    const linked = await createEvent(ctx, { family, profileId: admin.profileId });
    const createdAt = new Date('2026-03-04T05:06:07.890Z');

    const created = await createWishlist(ctx, {
      family,
      profileId: admin.profileId,
      eventId: linked.id,
      title: 'На юбилей',
      createdAt,
    });
    const [row] = await ctx.db.select().from(wishlist).where(eq(wishlist.id, created.id));

    expect(row).toEqual({
      id: created.id,
      familyId: family.id,
      ownerProfileId: admin.profileId,
      title: 'На юбилей',
      eventId: linked.id,
      createdAt,
      // F9 T006, T017: активный, отсчёт — «сегодня», день архива рассчитан, как в L-2 (R-1).
      status: 'active',
      countFrom: todayUtcMinus12(new Date()),
      archiveOn: archiveDay(linked, todayUtcMinus12(new Date())),
      archivedEventTitle: null,
      archivedEventDate: null,
    });
  });

  it('F4 T016 createEvent, createWishlist: два вызова — разные строки с разными названиями', async () => {
    const { family, admin } = await createFamily(ctx);
    const opts = { family, profileId: admin.profileId };

    const [firstEvent, secondEvent] = [await createEvent(ctx, opts), await createEvent(ctx, opts)];
    const [firstList, secondList] = [
      await createWishlist(ctx, opts),
      await createWishlist(ctx, opts),
    ];

    expect(firstEvent.id).not.toBe(secondEvent.id);
    expect(firstEvent.title).not.toBe(secondEvent.title);
    expect(firstList.id).not.toBe(secondList.id);
    expect(firstList.title).not.toBe(secondList.title);
  });

  it('F4 T016 addToWishlist: без position — следующий номер в вишлисте (R-6, I-6)', async () => {
    const { family, admin } = await createFamily(ctx);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    const other = await createWishlist(ctx, { family, profileId: admin.profileId });
    const first = await createWish(ctx, { family, profileId: admin.profileId });
    const second = await createWish(ctx, { family, profileId: admin.profileId });

    const a = await addToWishlist(ctx, {
      wishlistId: list.id,
      wishId: first.id,
      familyId: family.id,
    });
    const b = await addToWishlist(ctx, {
      wishlistId: list.id,
      wishId: second.id,
      familyId: family.id,
    });
    const c = await addToWishlist(ctx, {
      wishlistId: other.id,
      wishId: first.id,
      familyId: family.id,
    });

    // F9 T006: день добавления — «сегодня» (R-15).
    const common = { familyId: family.id, addedOn: todayUtcMinus12(new Date()) };
    expect(a).toEqual({ ...common, wishlistId: list.id, wishId: first.id, position: 1 });
    expect(b).toEqual({ ...common, wishlistId: list.id, wishId: second.id, position: 2 });
    expect(c).toEqual({ ...common, wishlistId: other.id, wishId: first.id, position: 1 });
    expect(await ctx.db.select().from(wishlistItem)).toHaveLength(3);
  });

  it('F4 T016 addToWishlist: position переопределяется; следующий номер — после максимума', async () => {
    const { family, admin } = await createFamily(ctx);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    const first = await createWish(ctx, { family, profileId: admin.profileId });
    const second = await createWish(ctx, { family, profileId: admin.profileId });

    const a = await addToWishlist(ctx, {
      wishlistId: list.id,
      wishId: first.id,
      familyId: family.id,
      position: 7,
    });
    const b = await addToWishlist(ctx, {
      wishlistId: list.id,
      wishId: second.id,
      familyId: family.id,
    });

    expect(a.position).toBe(7);
    expect(b.position).toBe(8);
  });

  it('F5 T014 shareWishlist: доступ профиля к вишлисту с family_id семьи; created_at задаёт БД (D-07, I-1, I-6)', async () => {
    const { family, admin } = await createFamily(ctx);
    const recipient = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    const before = Date.now();

    const created = await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: recipient.profileId,
    });
    const rows = await ctx.db.select().from(wishlistShare);

    expect(rows).toEqual([created]);
    expect(created).toEqual({
      wishlistId: list.id,
      recipientProfileId: recipient.profileId,
      familyId: family.id,
      createdAt: expect.any(Date) as Date,
    });
    expect(created.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('F5 T014 shareWishlist: createdAt переопределяется; один вишлист — несколько получателей (✅ Q-58)', async () => {
    const { family, admin } = await createFamily(ctx);
    const first = await addMember(ctx, family);
    const second = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    const createdAt = new Date('2026-04-05T06:07:08.901Z');

    await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: first.profileId,
      createdAt,
    });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: second.profileId });
    const [row] = await ctx.db
      .select()
      .from(wishlistShare)
      .where(eq(wishlistShare.recipientProfileId, first.profileId));

    expect(row).toEqual({
      wishlistId: list.id,
      recipientProfileId: first.profileId,
      familyId: family.id,
      createdAt,
    });
    expect(await ctx.db.select().from(wishlistShare)).toHaveLength(2);
  });

  it('F5 T014 createShareLink: активная ссылка — токен base64url 43 символа, в БД только SHA-256 hex (R-4, D-08, I-4)', async () => {
    const { family, admin } = await createFamily(ctx);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    const before = Date.now();

    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    const rows = await ctx.db.select().from(shareLink);

    expect(Object.keys(link).sort()).toEqual(['id', 'token']);
    expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rows).toEqual([
      {
        id: link.id,
        wishlistId: list.id,
        familyId: family.id,
        tokenHash: hashToken(link.token),
        createdAt: expect.any(Date) as Date,
        revokedAt: null,
      },
    ]);
    expect(rows[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    // Открытый токен в БД не хранится (I-4).
    expect(JSON.stringify(rows)).not.toContain(link.token);
  });

  it('F5 T014 createShareLink: revokedAt без createdAt — createdAt = revokedAt, share_link_revoked_check выполнен (R-9)', async () => {
    const { family, admin } = await createFamily(ctx);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    // revokedAt раньше часов Postgres: при DEFAULT now() для created_at строка нарушила бы CHECK.
    const past = new Date('2026-01-02T03:04:05.678Z');
    const future = new Date(Date.now() + 60_000);

    const before = await createShareLink(ctx, { family, wishlistId: list.id, revokedAt: past });
    const ahead = await createShareLink(ctx, { family, wishlistId: list.id, revokedAt: future });
    const [beforeRow] = await ctx.db.select().from(shareLink).where(eq(shareLink.id, before.id));
    const [aheadRow] = await ctx.db.select().from(shareLink).where(eq(shareLink.id, ahead.id));

    expect(beforeRow).toMatchObject({ createdAt: past, revokedAt: past });
    expect(aheadRow).toMatchObject({ createdAt: future, revokedAt: future });
  });

  it('F5 T014 createShareLink: createdAt и revokedAt переопределяются; отозванная и активная ссылки вишлиста вместе (D-21)', async () => {
    const { family, admin } = await createFamily(ctx);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    const createdAt = new Date('2026-04-05T06:07:08.901Z');
    const revokedAt = new Date('2026-04-06T06:07:08.901Z');

    const revoked = await createShareLink(ctx, {
      family,
      wishlistId: list.id,
      createdAt,
      revokedAt,
    });
    const active = await createShareLink(ctx, { family, wishlistId: list.id });
    const [revokedRow] = await ctx.db.select().from(shareLink).where(eq(shareLink.id, revoked.id));
    const [activeRow] = await ctx.db.select().from(shareLink).where(eq(shareLink.id, active.id));

    expect(revokedRow).toMatchObject({ createdAt, revokedAt, tokenHash: hashToken(revoked.token) });
    expect(activeRow).toMatchObject({ revokedAt: null, tokenHash: hashToken(active.token) });
    expect(revoked.id).not.toBe(active.id);
    expect(revoked.token).not.toBe(active.token);
  });

  it('T013 resetDb: очищает таблицы схемы, миграции остаются', async () => {
    const { admin } = await createFamily(ctx);
    await sessionCookie(ctx, admin);

    await resetDb(ctx.db);

    for (const table of [user, session, member, organization, profile]) {
      expect(await ctx.db.select().from(table)).toEqual([]);
    }

    // Схема на месте: после очистки фабрика снова работает.
    await expect(createFamily(ctx)).resolves.toBeDefined();
  });

  // F7 T008: помощники specs/005-admin-panel/tasks.md T008, plan.md «test/factories.ts».

  it('F7 T008 addMember: role по умолчанию — member, прежние поля UserOptions сохраняются', async () => {
    const { family } = await createFamily(ctx);
    const added = await addMember(ctx, family, { displayName: 'Пётр', language: 'en' });

    const [memberRow] = await ctx.db.select().from(member).where(eq(member.userId, added.userId));

    expect(memberRow).toMatchObject({ organizationId: family.id, role: 'member' });
    expect(added).toMatchObject({ role: 'member', displayName: 'Пётр', language: 'en' });
  });

  it('F7 T008 addMember: role admin — второй admin семьи; TestUser.role совпадает с ролью в member', async () => {
    const { family, admin } = await createFamily(ctx);
    const second = await addMember(ctx, family, { role: 'admin', displayName: 'Вера' });

    const rows = await ctx.db
      .select({ userId: member.userId, role: member.role })
      .from(member)
      .where(eq(member.organizationId, family.id));
    const profiles = await ctx.db.select().from(profile).where(eq(profile.userId, second.userId));

    expect(rows).toEqual(
      expect.arrayContaining([
        { userId: admin.userId, role: 'admin' },
        { userId: second.userId, role: 'admin' },
      ]),
    );
    expect(rows).toHaveLength(2);
    expect(second.role).toBe('admin');
    expect(profiles).toEqual([
      expect.objectContaining({ id: second.profileId, familyId: family.id, displayName: 'Вера' }),
    ]);
  });

  it('F7 T008 createInvitation: createdBy = null пишет created_by_profile_id = NULL (автор удалён)', async () => {
    const { family } = await createFamily(ctx);

    const invitation = await createInvitation(ctx, family, null);
    const [row] = await ctx.db
      .select()
      .from(familyInvitation)
      .where(eq(familyInvitation.id, invitation.id));

    expect(row).toMatchObject({ familyId: family.id, createdByProfileId: null });
  });

  it('F7 T008 createInvitation: usedAt и revokedAt переопределяют даты состояния', async () => {
    const { family, admin } = await createFamily(ctx);
    const joined = await addMember(ctx, family);
    const usedAt = new Date('2026-12-01T08:00:00.000Z');
    const revokedAt = new Date('2026-12-02T09:30:00.000Z');

    const used = await createInvitation(ctx, family, admin, {
      state: 'used',
      usedBy: joined,
      usedAt,
    });
    const revoked = await createInvitation(ctx, family, admin, { state: 'revoked', revokedAt });
    const rows = await ctx.db.select().from(familyInvitation);
    const byId = new Map(rows.map((row) => [row.id, row]));

    expect(byId.get(used.id)).toMatchObject({
      usedAt,
      usedByProfileId: joined.profileId,
      revokedAt: null,
    });
    expect(byId.get(revoked.id)).toMatchObject({ usedAt: null, revokedAt });
  });

  it('F7 T008 createInvitation: без usedAt и revokedAt даты состояния прежние', async () => {
    const { family, admin } = await createFamily(ctx);
    const before = Date.now();

    const used = await createInvitation(ctx, family, admin, { state: 'used' });
    const revoked = await createInvitation(ctx, family, admin, { state: 'revoked' });
    const active = await createInvitation(ctx, family, admin);
    const rows = await ctx.db.select().from(familyInvitation);
    const byId = new Map(rows.map((row) => [row.id, row]));

    expect(byId.get(used.id)!.usedAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(byId.get(revoked.id)!.revokedAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(byId.get(active.id)).toMatchObject({ usedAt: null, revokedAt: null });
  });

  it('F7 T008 createChildProfile: профиль без user_id с managed_by_profile_id в семье; участником не становится (FR-033)', async () => {
    const { family, admin } = await createFamily(ctx);

    const child = await createChildProfile(ctx, family, admin, 'Ребёнок');
    const profiles = await ctx.db.select().from(profile).where(eq(profile.id, child.profileId));
    const members = await ctx.db.select().from(member).where(eq(member.organizationId, family.id));

    expect(profiles).toEqual([
      expect.objectContaining({
        id: child.profileId,
        familyId: family.id,
        userId: null,
        managedByProfileId: admin.profileId,
        displayName: 'Ребёнок',
      }),
    ]);
    expect(child.displayName).toBe('Ребёнок');
    expect(members).toHaveLength(1);
  });

  it('F7 T008 createChildProfile: без displayName — имя по умолчанию, два вызова — разные профили', async () => {
    const { family, admin } = await createFamily(ctx);

    const first = await createChildProfile(ctx, family, admin);
    const second = await createChildProfile(ctx, family, admin);

    expect(first.profileId).not.toBe(second.profileId);
    expect(first.displayName).not.toBe(second.displayName);
    expect(first.displayName.length).toBeGreaterThan(0);
  });

  // F15 T012: specs/008-event-reminders/tasks.md T012; research.md R-2, R-13.

  it('F15 T012 hideReminder: строка hidden_reminder с семьёй события; hidden_at задаёт БД (R-2, D-26)', async () => {
    const { family, admin } = await createFamily(ctx);
    const recipient = await addMember(ctx, family);
    const created = await createEvent(ctx, { family, profileId: admin.profileId });

    const hidden = await hideReminder(ctx, {
      event: created,
      recipient,
      occurrenceDate: '2027-06-15',
      offsetDays: 14,
    });
    const rows = await ctx.db.select().from(hiddenReminder);

    expect(rows).toEqual([hidden]);
    expect(hidden).toEqual({
      eventId: created.id,
      familyId: family.id,
      recipientProfileId: recipient.profileId,
      occurrenceDate: '2027-06-15',
      offsetDays: 14,
      hiddenAt: expect.any(Date) as Date,
    });
  });

  it('F15 T012 hideReminder: сроки 14 и 3 дня одного наступления — разные строки; resetDb очищает таблицу (D-26)', async () => {
    const { family, admin } = await createFamily(ctx);
    const recipient = await addMember(ctx, family);
    const created = await createEvent(ctx, { family, profileId: admin.profileId });
    const key = { event: created, recipient, occurrenceDate: '2027-06-15' };

    await hideReminder(ctx, { ...key, offsetDays: 14 });
    await hideReminder(ctx, { ...key, offsetDays: 3 });
    expect(await ctx.db.select().from(hiddenReminder)).toHaveLength(2);

    await resetDb(ctx.db);
    expect(await ctx.db.select().from(hiddenReminder)).toEqual([]);
  });

  it('F15 T012 createEvent, createWishlist: владелец — детский профиль; вишлист привязан к его событию (R-13, D-13)', async () => {
    const { family, admin } = await createFamily(ctx);
    const child = await createChildProfile(ctx, family, admin);

    const childEvent = await createEvent(ctx, { family, profileId: child.profileId });
    const childList = await createWishlist(ctx, {
      family,
      profileId: child.profileId,
      eventId: childEvent.id,
    });

    expect(childEvent).toMatchObject({ familyId: family.id, profileId: child.profileId });
    expect(childList).toMatchObject({
      familyId: family.id,
      ownerProfileId: child.profileId,
      eventId: childEvent.id,
    });
  });

  // F14 T015: specs/009-updates-feed/research.md R-16; data-model.md, «feed_entry», «feed_mark».
  describe('F14 T015 лента обновлений', () => {
    const AT = new Date('2027-02-14T09:00:00.000Z');
    const LATER = new Date('2027-02-14T10:00:00.123Z');

    async function sharedWish(createdAt?: Date) {
      const { family, admin } = await createFamily(ctx);
      const recipient = await addMember(ctx, family);
      const list = await createWishlist(ctx, { family, profileId: admin.profileId });
      const item = await createWish(ctx, { family, profileId: admin.profileId });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: family.id });
      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: recipient.profileId,
        ...(createdAt ? { createdAt } : {}),
      });

      return { family, wishlistId: list.id, wishId: item.id, profileId: recipient.profileId };
    }

    it('F14 T015 createFeedEntry: без переопределений — «изменена цена» сейчас, желание в вишлисте', async () => {
      const target = await sharedWish();
      const before = Date.now();

      const entry = await createFeedEntry(ctx, target);
      const second = await createFeedEntry(ctx, target);

      expect(entry).toMatchObject({
        wishlistId: target.wishlistId,
        wishId: target.wishId,
        recipientProfileId: target.profileId,
        familyId: target.family.id,
        type: 'wish_updated',
        changedFields: ['price'],
        position: null,
        liveWishId: target.wishId,
        wishTitle: null,
        titleFrozenAt: null,
      });
      expect(entry.createdAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(entry.occurredAt).toEqual(entry.createdAt);
      expect(second.entryId).not.toBe(entry.entryId);
      expect(await ctx.db.select().from(feedEntry)).toHaveLength(2);
    });

    it('F14 T015 createFeedEntry: wish_added — position; wish_removed — зафиксированное название', async () => {
      const target = await sharedWish();

      const added = await createFeedEntry(ctx, { ...target, type: 'wish_added', createdAt: AT });
      const removed = await createFeedEntry(ctx, {
        ...target,
        type: 'wish_removed',
        occurredAt: AT,
      });

      expect(added).toMatchObject({
        changedFields: null,
        position: 1,
        liveWishId: target.wishId,
        createdAt: AT,
        occurredAt: AT,
      });
      expect(removed).toMatchObject({
        changedFields: null,
        position: null,
        liveWishId: null,
        wishTitle: expect.any(String) as string,
        titleFrozenAt: AT,
        createdAt: AT,
        occurredAt: AT,
      });
    });

    it('F14 T015 createFeedEntry: поля переопределяются; wishTitle фиксирует строку любого вида (R-7)', async () => {
      const target = await sharedWish();
      const fields = {
        entryId: '00000000-0000-4000-8000-0000000000e1',
        createdAt: AT,
        occurredAt: LATER,
      };

      const updated = await createFeedEntry(ctx, {
        ...target,
        ...fields,
        changedFields: ['title', 'url'],
        wishTitle: 'Атлас',
        titleFrozenAt: LATER,
      });
      const added = await createFeedEntry(ctx, { ...target, type: 'wish_added', position: 7 });

      expect(updated).toMatchObject({
        ...fields,
        changedFields: ['title', 'url'],
        liveWishId: null,
        wishTitle: 'Атлас',
        titleFrozenAt: LATER,
      });
      expect(added.position).toBe(7);
    });

    it('F14 T015 setFeedMark: создаёт отметку и заменяет её, в том числе на более раннюю', async () => {
      const { family, profileId } = await sharedWish();
      await ctx.db.delete(feedMark);
      const before = Date.now();

      const first = await setFeedMark(ctx, { family, profileId });
      const second = await setFeedMark(ctx, { family, profileId, viewedAt: AT });

      expect(first.viewedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(second).toEqual({ recipientProfileId: profileId, familyId: family.id, viewedAt: AT });
      expect(await ctx.db.select().from(feedMark)).toEqual([second]);
    });

    it('F14 T015 ageFeed: сдвигает время ленты и доступов ровно на ms; отметка — только с marks', async () => {
      const ageMs = 24 * 3_600_000 + 1;
      const target = await sharedWish(LATER);
      const { family, profileId } = target;
      await createFeedEntry(ctx, { ...target, createdAt: AT, occurredAt: LATER });
      await createFeedEntry(ctx, { ...target, type: 'wish_removed', createdAt: LATER });
      await setFeedMark(ctx, { family, profileId, viewedAt: LATER });

      await ageFeed(ctx, ageMs);

      const back = (date: Date, times = 1) => new Date(date.getTime() - times * ageMs);
      const rows = await ctx.db.select().from(feedEntry);
      const updated = rows.find(({ type }) => type === 'wish_updated');
      const removed = rows.find(({ type }) => type === 'wish_removed');
      expect(updated).toMatchObject({
        createdAt: back(AT),
        occurredAt: back(LATER),
        titleFrozenAt: null,
      });
      expect(removed).toMatchObject({
        createdAt: back(LATER),
        occurredAt: back(LATER),
        titleFrozenAt: back(LATER),
      });
      const [share] = await ctx.db.select().from(wishlistShare);
      expect(share!.createdAt).toEqual(back(LATER));
      const [mark] = await ctx.db.select().from(feedMark);
      expect(mark!.viewedAt).toEqual(LATER);

      await ageFeed(ctx, ageMs, { marks: true });

      const [agedMark] = await ctx.db.select().from(feedMark);
      const [agedShare] = await ctx.db.select().from(wishlistShare);
      expect(agedMark!.viewedAt).toEqual(back(LATER));
      expect(agedShare!.createdAt).toEqual(back(LATER, 2));
    });
  });

  // F6 T011: specs/010-reservations/tasks.md T011; data-model.md, «reservation».

  it('F6 T011 createReservation: бронь участника — семья, название и отпечаток из желания; полей гостя нет (D-01, D-04, R-2)', async () => {
    const { family, admin } = await createFamily(ctx);
    const reserver = await addMember(ctx, family);
    const target = await createWish(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Велосипед',
      description: 'Горный',
      url: 'https://shop.example.test/bike',
      price: '1500.5',
      currency: 'EUR',
    });

    const created = await createReservation(ctx, { wish: target, reserver });
    const rows = await ctx.db.select().from(reservation);

    expect(rows).toEqual([created]);
    expect(created).toEqual({
      id: expect.any(String) as string,
      familyId: family.id,
      wishId: target.id,
      reserverProfileId: reserver.profileId,
      guestName: null,
      guestTokenHash: null,
      shareLinkId: null,
      wishTitle: 'Велосипед',
      wishFingerprint: wishFingerprint(target),
      createdAt: expect.any(Date) as Date,
      status: 'active',
    });
  });

  it('F6 T011 createReservation: createdAt переопределяется с точностью до миллисекунды; resetDb очищает таблицу', async () => {
    const { family, admin } = await createFamily(ctx);
    const reserver = await addMember(ctx, family);
    const target = await createWish(ctx, { family, profileId: admin.profileId });
    const createdAt = new Date('2026-04-05T06:07:08.901Z');

    await createReservation(ctx, { wish: target, reserver, createdAt });
    expect(await ctx.db.select().from(reservation)).toEqual([
      expect.objectContaining({ wishId: target.id, createdAt }),
    ]);

    await resetDb(ctx.db);
    expect(await ctx.db.select().from(reservation)).toEqual([]);
  });

  it('F6 T011 createGuestReservation: бронь гостя — имя, ссылка и токен; в БД только SHA-256 токена (D-04, D-08)', async () => {
    const { family, admin } = await createFamily(ctx);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    const first = await createWish(ctx, { family, profileId: admin.profileId });
    const second = await createWish(ctx, { family, profileId: admin.profileId });

    const created = await createGuestReservation(ctx, { wish: first, link, guestName: 'Гость' });
    const rows = await ctx.db.select().from(reservation);
    const other = await createGuestReservation(ctx, { wish: second, link, guestName: 'Гость' });

    expect(rows).toEqual([created.reservation]);
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.reservation).toEqual({
      id: expect.any(String) as string,
      familyId: family.id,
      wishId: first.id,
      reserverProfileId: null,
      guestName: 'Гость',
      guestTokenHash: hashToken(created.token),
      shareLinkId: link.id,
      wishTitle: first.title,
      wishFingerprint: wishFingerprint(first),
      createdAt: expect.any(Date) as Date,
      status: 'active',
    });
    // Токен брони — свой у каждой брони и не равен токену ссылки.
    expect(new Set([created.token, other.token, link.token]).size).toBe(3);
    // Открытый токен в БД не хранится (D-08).
    expect(JSON.stringify(rows)).not.toContain(created.token);
  });

  // F9 T006: specs/011-gift-history/research.md, R-2, R-9, R-15; data-model.md, «Изменения таблиц».
  describe('F9 T006 архив и «подарено»', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      ['2030-06-10T11:59:59.000Z', '2030-06-09'],
      ['2030-06-10T12:00:00.000Z', '2030-06-10'],
    ])(
      'F9 T006 R-15: часы процесса %s — countFrom и addedOn = %s, часы БД не используются',
      async (now, expected) => {
        const { family, admin } = await createFamily(ctx);
        const wanted = await createWish(ctx, { family, profileId: admin.profileId });
        vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });

        const list = await createWishlist(ctx, { family, profileId: admin.profileId });
        const item = await addToWishlist(ctx, {
          wishlistId: list.id,
          wishId: wanted.id,
          familyId: family.id,
        });

        expect(list.countFrom).toBe(expected);
        expect(item.addedOn).toBe(expected);
      },
    );

    it('F9 T006 R-15: countFrom, archiveOn и addedOn переопределяются', async () => {
      const { family, admin } = await createFamily(ctx);
      const linked = await createEvent(ctx, { family, profileId: admin.profileId });
      const wanted = await createWish(ctx, { family, profileId: admin.profileId });

      const list = await createWishlist(ctx, {
        family,
        profileId: admin.profileId,
        eventId: linked.id,
        countFrom: '2027-01-10',
        archiveOn: '2027-03-22',
      });
      const item = await addToWishlist(ctx, {
        wishlistId: list.id,
        wishId: wanted.id,
        familyId: family.id,
        addedOn: '2027-03-15',
      });

      expect(list).toMatchObject({
        status: 'active',
        eventId: linked.id,
        countFrom: '2027-01-10',
        archiveOn: '2027-03-22',
        archivedEventTitle: null,
        archivedEventDate: null,
      });
      expect(item.addedOn).toBe('2027-03-15');
    });

    it('F9 T017 R-1, R-2: archiveOn по умолчанию — день архива события от countFrom; null — не рассчитан; без события — пусто', async () => {
      const { family, admin } = await createFamily(ctx);
      const owner = { family, profileId: admin.profileId };
      const linked = await createEvent(ctx, { ...owner, date: '1990-03-15', yearly: true });
      const opts = { ...owner, eventId: linked.id, countFrom: '2027-04-01' };

      expect((await createWishlist(ctx, opts)).archiveOn).toBe('2028-03-22');
      expect((await createWishlist(ctx, { ...opts, archiveOn: null })).archiveOn).toBeNull();
      expect((await createWishlist(ctx, owner)).archiveOn).toBeNull();
    });

    it('F9 T006 D-44, R-HIS-01: archived — без события, со снимком; день архива — наступление + 7 дней или заданный', async () => {
      const { family, admin } = await createFamily(ctx);
      const opts = {
        family,
        profileId: admin.profileId,
        archived: { eventTitle: 'День рождения', eventDate: '2027-02-26' },
      };

      const list = await createWishlist(ctx, opts);
      const later = await createWishlist(ctx, { ...opts, archiveOn: '2027-04-01' });

      expect(list).toMatchObject({
        status: 'archived',
        eventId: null,
        countFrom: '2027-02-26',
        archiveOn: '2027-03-05',
        archivedEventTitle: 'День рождения',
        archivedEventDate: '2027-02-26',
      });
      expect(later).toMatchObject({ status: 'archived', archiveOn: '2027-04-01' });
    });

    it('F9 T006 D-46, FR-041: createReservation — status gifted с дарящим и без дарящего', async () => {
      const { family, admin } = await createFamily(ctx);
      const reserver = await addMember(ctx, family);
      const first = await createWish(ctx, { family, profileId: admin.profileId });
      const second = await createWish(ctx, { family, profileId: admin.profileId });

      const named = await createReservation(ctx, { wish: first, reserver, status: 'gifted' });
      const anonymous = await createReservation(ctx, {
        wish: second,
        reserver: null,
        status: 'gifted',
      });

      expect(named).toMatchObject({ status: 'gifted', reserverProfileId: reserver.profileId });
      expect(anonymous).toMatchObject({
        status: 'gifted',
        reserverProfileId: null,
        guestName: null,
        guestTokenHash: null,
        shareLinkId: null,
        wishTitle: second.title,
      });
    });

    it('F9 T006 D-43, P-49: createGuestReservation — status gifted и createdAt', async () => {
      const { family, admin } = await createFamily(ctx);
      const list = await createWishlist(ctx, { family, profileId: admin.profileId });
      const link = await createShareLink(ctx, { family, wishlistId: list.id });
      const wanted = await createWish(ctx, { family, profileId: admin.profileId });
      const createdAt = new Date('2026-04-05T06:07:08.901Z');

      const created = await createGuestReservation(ctx, {
        wish: wanted,
        link,
        guestName: 'Гость',
        createdAt,
        status: 'gifted',
      });

      expect(created.reservation).toMatchObject({
        status: 'gifted',
        guestName: 'Гость',
        reserverProfileId: null,
        createdAt,
      });
    });
  });
});
