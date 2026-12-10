import { and, eq, isNull } from 'drizzle-orm';

import type { Guest } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { shareLink } from '../../db/schema/index.js';
import { hashToken } from '../invitations/token.js';

// Субъект «гость» из заголовка `Authorization` G-1 (specs/006-wishlist-access/research.md, R-2,
// R-4, S-5, A1; ADR-009). Единственный конструктор брендированного `Guest` вне тестов: установление
// субъекта, как чтение сессии в `registerSession`, а не поиск ресурса (C19, R-3).
//
// Заголовок — ровно `Bearer <43 символа [A-Za-z0-9_-]>`: схема без учёта регистра (RFC 9110, 11.1),
// между схемой и токеном один пробел. Иное — `null` без запроса к БД. Токен чувствителен к регистру.
// Токен и его хеш не пишутся в журнал и в тексты ошибок (FR-030, R-15).
const BEARER_TOKEN = /^[Bb][Ee][Aa][Rr][Ee][Rr] ([A-Za-z0-9_-]{43})$/;

function tokenOf(authorization: string | undefined): string | undefined {
  if (authorization === undefined) return undefined;

  return BEARER_TOKEN.exec(authorization)?.[1];
}

// Поиск активной ссылки по SHA-256 токена при каждом вызове, без кэша (FR-025, N-SEC-06): отзыв
// действует со следующего запроса. Отозванный и несуществующий токен — `null` (FR-024).
export async function resolveGuest(
  db: Db,
  authorization: string | undefined,
): Promise<Guest | null> {
  const token = tokenOf(authorization);
  if (token === undefined) return null;

  const [link] = await db
    .select({ id: shareLink.id, wishlistId: shareLink.wishlistId, familyId: shareLink.familyId })
    .from(shareLink)
    .where(and(eq(shareLink.tokenHash, hashToken(token)), isNull(shareLink.revokedAt)))
    .limit(1);
  if (!link) return null;

  return {
    kind: 'guest',
    shareLinkId: link.id,
    wishlistId: link.wishlistId,
    familyId: link.familyId,
  } as Guest;
}
