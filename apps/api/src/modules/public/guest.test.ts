import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../db/client.js';
import { shareLink } from '../../db/schema/index.js';
import {
  createFamily,
  createShareLink,
  createTestContext,
  createTwoFamilies,
  createWishlist,
  resetDb,
  type TestContext,
} from '../../test/factories.js';
import { createArchive } from '../archive/settle.js';
import { hashToken } from '../invitations/token.js';
import { resolveGuest } from './guest.js';

// F5 T036, R-4. Источник: specs/006-wishlist-access/tasks.md T036; research.md R-2, R-4 (A1, A2),
// S-5; contracts/api.md, «Гостевой просмотр»; ADR-009; FR-024, FR-025; N-SEC-05, N-SEC-06.
// `resolveGuest(db, authorization)` — разбор заголовка `Authorization` G-1 и поиск активной
// ссылки по хешу токена. Единственный конструктор субъекта «гость» вне тестов (S-5).
// Токены — случайные значения фабрики, не настоящие (C14).

const SRC_DIR = join(import.meta.dirname, '..', '..');
const GUEST_FILE = join('modules', 'public', 'guest.ts');
const POLICY_FILE = join('authz', 'policy.ts');

// БД, к которой нельзя обратиться: любое обращение — ошибка, `resolveGuest` отклоняется.
// Разбор заголовка ДОЛЖЕН отказать до запроса к БД (R-4).
const NO_DB = new Proxy(
  {},
  {
    get(_target, property) {
      throw new Error(`resolveGuest обратился к БД (${String(property)}) до разбора заголовка`);
    },
  },
) as Db;

// Токен формата R-4: 43 символа base64url. Вымышленный, в БД его нет.
const SAMPLE_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';

function replaceAt(token: string, index: number, char: string): string {
  return `${token.slice(0, index)}${char}${token.slice(index + 1)}`;
}

// Значения заголовка, которые не дают субъекта без запроса к БД (R-4).
const MALFORMED: [string, (token: string) => string | undefined][] = [
  ['нет заголовка', () => undefined],
  ['пустой заголовок', () => ''],
  ['схема Basic', (token) => `Basic ${token}`],
  ['схема без токена', () => 'Bearer'],
  ['пустой токен', () => 'Bearer '],
  ['токен без схемы', (token) => token],
  ['42 символа', (token) => `Bearer ${token.slice(0, 42)}`],
  ['44 символа', (token) => `Bearer ${token}A`],
  ['символ =', (token) => `Bearer ${replaceAt(token, 42, '=')}`],
  ['символ +', (token) => `Bearer ${replaceAt(token, 10, '+')}`],
  ['символ /', (token) => `Bearer ${replaceAt(token, 10, '/')}`],
  ['пробел внутри токена', (token) => `Bearer ${replaceAt(token, 20, ' ')}`],
  ['два пробела после схемы', (token) => `Bearer  ${token}`],
  ['табуляция вместо пробела', (token) => `Bearer\t${token}`],
  ['схема Bearer с лишней буквой', (token) => `Bearerr ${token}`],
];

function productFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);

    if (statSync(path).isDirectory()) {
      return name === 'test' ? [] : productFiles(path);
    }
    return name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')
      ? [path]
      : [];
  });
}

describe('F5 T036 R-4: resolveGuest — разбор Authorization и поиск ссылки', () => {
  let ctx: TestContext;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function activeLink() {
    const { family, admin } = await createFamily(ctx);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });

    return { family, list, link };
  }

  describe('заголовок не в формате Bearer <43 символа [A-Za-z0-9_-]> — нет субъекта без запроса к БД', () => {
    it.each(MALFORMED)(
      'F5 T036 R-4, FR-024: %s → null, к БД не обращается',
      async (_title, header) => {
        await expect(
          resolveGuest(NO_DB, createArchive(NO_DB), header(SAMPLE_TOKEN)),
        ).resolves.toBeNull();
      },
    );

    it('F5 T036 R-4: повреждённый вариант действующего токена → null; сам токен даёт субъекта', async () => {
      const { link } = await activeLink();

      for (const [title, header] of MALFORMED) {
        expect(
          await resolveGuest(ctx.db, createArchive(ctx.db), header(link.token)),
          title,
        ).toBeNull();
      }
      expect(
        await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${link.token}`),
      ).not.toBeNull();
    });
  });

  describe('действующий токен (R-2, R-4)', () => {
    it('F5 T036 R-2, R-4: Bearer <токен> активной ссылки → Guest с shareLinkId, wishlistId, familyId ссылки', async () => {
      const { family, list, link } = await activeLink();

      const guest = await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${link.token}`);

      expect(guest).toEqual({
        kind: 'guest',
        shareLinkId: link.id,
        wishlistId: list.id,
        familyId: family.id,
      });
    });

    it.each(['bearer', 'BEARER', 'bEaReR'])(
      'F5 T036 A1, RFC 9110 11.1: схема %s без учёта регистра → тот же субъект, что Bearer',
      async (scheme) => {
        const { link } = await activeLink();

        const expected = await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${link.token}`);
        const guest = await resolveGuest(ctx.db, createArchive(ctx.db), `${scheme} ${link.token}`);

        expect(expected).not.toBeNull();
        expect(guest).toEqual(expected);
      },
    );

    it('F5 T036 R-4, N-SEC-05: токен чувствителен к регистру — тот же токен в другом регистре → null', async () => {
      const { link } = await activeLink();
      const swapped = [...link.token]
        .map((char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase()))
        .join('');

      expect(swapped).not.toBe(link.token);
      expect(
        await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${link.token}`),
      ).not.toBeNull();
      expect(await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${swapped}`)).toBeNull();
    });

    it('F5 T036 AC-16: токены двух семей дают субъекты своих ссылок', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const listA = await createWishlist(ctx, { family: a.family, profileId: a.member.profileId });
      const listB = await createWishlist(ctx, { family: b.family, profileId: b.member.profileId });
      const linkA = await createShareLink(ctx, { family: a.family, wishlistId: listA.id });
      const linkB = await createShareLink(ctx, { family: b.family, wishlistId: listB.id });

      expect(await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${linkA.token}`)).toEqual({
        kind: 'guest',
        shareLinkId: linkA.id,
        wishlistId: listA.id,
        familyId: a.family.id,
      });
      expect(await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${linkB.token}`)).toEqual({
        kind: 'guest',
        shareLinkId: linkB.id,
        wishlistId: listB.id,
        familyId: b.family.id,
      });
    });
  });

  describe('недействительный токен (FR-024)', () => {
    it('F5 T036 FR-024: отозванная ссылка → null', async () => {
      const { family, admin } = await createFamily(ctx);
      const list = await createWishlist(ctx, { family, profileId: admin.profileId });
      const revoked = await createShareLink(ctx, {
        family,
        wishlistId: list.id,
        revokedAt: new Date(),
      });
      // Активная ссылка того же вишлиста не делает отозванный токен действующим.
      const active = await createShareLink(ctx, { family, wishlistId: list.id });

      expect(
        await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${revoked.token}`),
      ).toBeNull();
      expect(
        await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${active.token}`),
      ).not.toBeNull();
    });

    it('F5 T036 FR-024: несуществующий токен верного формата → null', async () => {
      await activeLink();

      expect(
        await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${SAMPLE_TOKEN}`),
      ).toBeNull();
    });
  });

  describe('поиск по хешу при каждом вызове, без кэша (FR-025, N-SEC-06, I-4)', () => {
    it('F5 T036 FR-025: ссылка отозвана после первого вызова → второй вызов даёт null', async () => {
      const { link } = await activeLink();

      expect(
        await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${link.token}`),
      ).not.toBeNull();

      await ctx.db
        .update(shareLink)
        .set({ revokedAt: new Date(Date.now() + 1000) })
        .where(eq(shareLink.id, link.id));

      expect(await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${link.token}`)).toBeNull();
    });

    it('F5 T036 R-4, I-4: каждый вызов — запрос к БД с hashToken(token) в параметрах; токена нет ни в тексте, ни в параметрах запроса', async () => {
      const { link } = await activeLink();
      const pool = ctx.db.$client;
      const query = vi.spyOn(pool, 'query');
      const connect = vi.spyOn(pool, 'connect');

      await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${link.token}`);
      const afterFirst = query.mock.calls.length + connect.mock.calls.length;
      await resolveGuest(ctx.db, createArchive(ctx.db), `Bearer ${link.token}`);
      const afterSecond = query.mock.calls.length + connect.mock.calls.length;

      expect(afterFirst).toBeGreaterThan(0);
      expect(afterSecond).toBeGreaterThan(afterFirst);

      const sent = JSON.stringify(query.mock.calls);
      expect(sent).toContain(hashToken(link.token));
      expect(sent.includes(link.token), 'токен в запросе к БД').toBe(false);
      // Текст SQL каждого вызова — напрямую, без JSON-экранирования кавычек идентификаторов.
      const texts = query.mock.calls.map((args: unknown[]) => {
        const config = args[0];
        if (typeof config === 'string') return config;
        const text: unknown = (config as { text?: unknown } | undefined)?.text;
        return typeof text === 'string' ? text : '';
      });
      const lookups = texts.filter((text) => /share_link/i.test(text));
      // Оба вызова resolveGuest ищут ссылку в БД.
      expect(lookups.length).toBeGreaterThanOrEqual(2);
      for (const text of lookups) expect(text).toMatch(/"?revoked_at"? is null/i);
    });
  });

  describe('единственный конструктор субъекта (S-5)', () => {
    it('F5 T036 S-5: литерал kind: "guest" и приведение as Guest в коде продукта — только в modules/public/guest.ts', () => {
      const files = productFiles(SRC_DIR).map((path) => relative(SRC_DIR, path));

      expect(files).toContain(GUEST_FILE);

      const casts = files.filter(
        (file) =>
          file !== GUEST_FILE &&
          /\bas\s+Guest\b|<Guest>/.test(readFileSync(join(SRC_DIR, file), 'utf8')),
      );
      // Объектный литерал с полем kind: 'guest' (объявление типа в authz/policy.ts — не литерал).
      const literals = files.filter(
        (file) =>
          file !== GUEST_FILE &&
          file !== POLICY_FILE &&
          /kind\s*:\s*['"]guest['"]/.test(readFileSync(join(SRC_DIR, file), 'utf8')),
      );

      expect(casts.map((file) => file.split(sep).join('/'))).toEqual([]);
      expect(literals.map((file) => file.split(sep).join('/'))).toEqual([]);
    });
  });
});
