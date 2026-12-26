import { meSchema, type Me, type UpdateMeBody } from '@family-wishlist/shared';
import { and, asc, eq } from 'drizzle-orm';

import type { Actor } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { member, organization, profile, user } from '../../db/schema/index.js';

// Сборка `Me` (contracts/api.md, «Типы») для E-1, E-2, E-3 и E-10.
// Семья и аккаунт берутся только из актора; `profile` фильтруется по `family_id` (I-5, N-SEC-02).
export type MeSubject = Pick<Actor, 'userId' | 'familyId'>;

export async function findMe(db: Db, subject: MeSubject): Promise<Me | null> {
  const [row] = await db
    .select({
      userId: user.id,
      email: user.email,
      profileId: profile.id,
      displayName: profile.displayName,
      language: profile.language,
      familyId: organization.id,
      familyName: organization.name,
      role: member.role,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .innerJoin(
      profile,
      and(eq(profile.userId, member.userId), eq(profile.familyId, member.organizationId)),
    )
    .where(
      and(
        eq(member.userId, subject.userId),
        eq(member.organizationId, subject.familyId),
        eq(profile.familyId, subject.familyId),
      ),
    )
    .limit(1);

  if (!row) return null;

  // Разбор схемой контракта: роль и язык в БД — text, в ответ уходят только поля `Me`.
  return meSchema.parse({
    user: { id: row.userId, email: row.email },
    profile: { id: row.profileId, displayName: row.displayName, language: row.language },
    family: { id: row.familyId, name: row.familyName },
    role: row.role,
  });
}

// Участие или профиль исчезли между определением актора и выборкой: ответ — `500 INTERNAL_ERROR`.
export async function getMe(db: Db, subject: MeSubject): Promise<Me> {
  const me = await findMe(db, subject);

  if (!me) {
    throw new Error('me: участие или профиль актора не найдены');
  }

  return me;
}

// E-3 (R-11): `profile` — источник истины имени и языка, `user.name` — копия имени; обе строки
// меняются в одной транзакции. Профиль и аккаунт — только из актора (N-SEC-02, I-5).
export async function updateMe(db: Db, actor: Actor, changes: UpdateMeBody): Promise<void> {
  const { displayName, language } = changes;

  await db.transaction(async (tx) => {
    // F12: язык меняется во всех профилях аккаунта. Порядок один у всех запросов: иначе два запроса из
    // разных семей заблокировали бы друг друга.
    if (language !== undefined) {
      await tx
        .select({ id: profile.id })
        .from(profile)
        .where(eq(profile.userId, actor.userId))
        .orderBy(asc(profile.id))
        .for('update');
    }

    const updated = await tx
      .update(profile)
      .set({
        ...(displayName === undefined ? {} : { displayName }),
        ...(language === undefined ? {} : { language }),
      })
      .where(
        and(
          eq(profile.id, actor.profileId),
          eq(profile.familyId, actor.familyId),
          eq(profile.userId, actor.userId),
        ),
      )
      .returning({ id: profile.id });

    if (updated.length === 0) {
      throw new Error('me: профиль актора не найден');
    }

    // F12 (Q-146): язык один на аккаунт — и в профилях других его семей (исключение ADR-017).
    if (language !== undefined) {
      await tx.update(profile).set({ language }).where(eq(profile.userId, actor.userId));
    }

    if (displayName !== undefined) {
      await tx.update(user).set({ name: displayName }).where(eq(user.id, actor.userId));
    }
  });
}
