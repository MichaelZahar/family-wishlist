import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  familyInvitation,
  member,
  organization,
  profile,
  session,
  user,
  wish,
} from '../db/schema/index.js';
import {
  addMember,
  createFamily,
  createInvitation,
  createTestContext,
  createTwoFamilies,
  createWish,
  INVITATION_TTL_MS,
  invitationTokenHash,
  resetDb,
  sessionCookie,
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
});
