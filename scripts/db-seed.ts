import { randomBytes, randomUUID } from 'node:crypto';

import { accountExists, toCookieHeader } from '../apps/api/src/auth/account.js';
import { type Auth, createAuth } from '../apps/api/src/auth/auth.js';
import { runWithProfileInput } from '../apps/api/src/auth/profile-context.js';
import { loadConfig } from '../apps/api/src/config.js';
import { createDb } from '../apps/api/src/db/client.js';

// Сид локальной разработки (T078): семья с admin и member в БД из `DATABASE_URL`.
// Данные создаются теми же вызовами Better Auth, что и регистрация (E-1) и вступление (E-10):
// signUpEmail → createOrganization / addMember в `runWithProfileInput`.

const FAMILY_NAME = 'Seed Family';
// Зарезервированный домен (RFC 6761): реальных адресов в сиде нет (C14).
const ADMIN = { email: 'admin@example.test', displayName: 'Seed Admin' };
const MEMBER = { email: 'member@example.test', displayName: 'Seed Member' };
const LANGUAGE = 'ru';

// Границы длины пароля — как в `createAuth` (emailAndPassword).
const PASSWORD_MIN_LENGTH = 10;
const PASSWORD_MAX_LENGTH = 128;
const GENERATED_PASSWORD_BYTES = 18;

type SeedPassword = { value: string; generated: boolean };

class SeedError extends Error {}

// Пароль — из переменной окружения; без неё — случайный. В сообщении об ошибке — только имя
// переменной, без значения (C14).
function readPassword(name: string): SeedPassword {
  const value = process.env[name];

  if (value === undefined || value === '') {
    return { value: randomBytes(GENERATED_PASSWORD_BYTES).toString('base64url'), generated: true };
  }

  if (value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    throw new SeedError(
      `${name}: ожидается от ${PASSWORD_MIN_LENGTH} до ${PASSWORD_MAX_LENGTH} символов`,
    );
  }

  return { value, generated: false };
}

// signUpEmail создаёт сессию (autoSignIn); сиду она не нужна и сразу завершается.
async function signUp(
  auth: Auth,
  input: { email: string; displayName: string; password: string },
): Promise<string> {
  const { headers, response } = await auth.api.signUpEmail({
    body: { email: input.email, password: input.password, name: input.displayName },
    returnHeaders: true,
  });

  await auth.api.signOut({
    headers: new Headers({ cookie: toCookieHeader(headers.getSetCookie()) }),
  });

  return response.user.id;
}

function describePassword(name: string, password: SeedPassword): string {
  return password.generated
    ? `пароль (сгенерирован, показан один раз): ${password.value}`
    : `пароль: из ${name}`;
}

async function seed(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new SeedError('запуск при NODE_ENV=production запрещён');
  }

  const config = loadConfig(process.env);
  const adminPassword = readPassword('SEED_ADMIN_PASSWORD');
  const memberPassword = readPassword('SEED_MEMBER_PASSWORD');

  const { db, pool } = createDb(config.databaseUrl);

  try {
    if (await accountExists(db, ADMIN.email)) {
      console.log(`db:seed — уже есть: аккаунт ${ADMIN.email} существует, ничего не создано.`);
      return;
    }

    if (await accountExists(db, MEMBER.email)) {
      throw new SeedError(
        `аккаунт ${MEMBER.email} существует без ${ADMIN.email}; удалите его или пересоздайте БД (ADR-006)`,
      );
    }

    // Без логгера: Better Auth ничего не пишет (R-21).
    const auth = createAuth({ db, config });
    const slug = randomUUID();
    const userIds: string[] = [];

    try {
      const adminId = await signUp(auth, { ...ADMIN, password: adminPassword.value });
      userIds.push(adminId);

      // Без заголовков сессии: системный вызов при `allowUserToCreateOrganization: false` (R-4).
      const family = await runWithProfileInput(
        { displayName: ADMIN.displayName, language: LANGUAGE },
        () => auth.api.createOrganization({ body: { userId: adminId, name: FAMILY_NAME, slug } }),
      );

      const memberId = await signUp(auth, { ...MEMBER, password: memberPassword.value });
      userIds.push(memberId);

      await runWithProfileInput({ displayName: MEMBER.displayName, language: LANGUAGE }, () =>
        auth.api.addMember({
          body: { userId: memberId, organizationId: family.id, role: 'member' },
        }),
      );
    } catch (error) {
      // Компенсация, как в регистрации (I-3): повторный запуск начинает с чистого состояния.
      // Участие и профиль уходят каскадом от семьи, сессия и учётная запись — от аккаунта.
      await pool.query('DELETE FROM "organization" WHERE "slug" = $1', [slug]);
      await pool.query('DELETE FROM "user" WHERE "id" = ANY($1::uuid[])', [userIds]);

      throw error;
    }

    console.log(`db:seed — создана семья «${FAMILY_NAME}».`);
    console.log(
      `  admin:  ${ADMIN.email}, ${describePassword('SEED_ADMIN_PASSWORD', adminPassword)}`,
    );
    console.log(
      `  member: ${MEMBER.email}, ${describePassword('SEED_MEMBER_PASSWORD', memberPassword)}`,
    );
  } finally {
    await pool.end();
  }
}

try {
  await seed();
} catch (error) {
  // Текст ошибки Better Auth и БД не выводится: в нём могут быть параметры запроса (C14).
  const reason = error instanceof SeedError ? error.message : 'сбой при создании данных';
  const type = error instanceof Error ? error.constructor.name : typeof error;

  console.error(`db:seed — ошибка: ${reason}${error instanceof SeedError ? '' : ` (${type})`}`);
  process.exitCode = 1;
}
