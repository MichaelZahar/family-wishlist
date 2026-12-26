import { and, eq, isNull } from 'drizzle-orm';

import type { Guest } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { shareLink, wishlist } from '../../db/schema/index.js';
import type { Archive } from '../archive/settle.js';
import { hashToken } from '../invitations/token.js';
import { bearerTokenOf } from './bearer-token.js';

// Субъект «гость» из заголовка `Authorization` G-1…G-3 (specs/006-wishlist-access/research.md, R-2,
// R-4, S-5, A1; ADR-009). Единственный конструктор брендированного `Guest` вне тестов: установление
// субъекта, как чтение сессии в `registerSession`, а не поиск ресурса (C19, R-3).
//
// Формат заголовка — bearer-token.ts. Иной формат — `null` без запроса к БД.
// Токен и его хеш не пишутся в журнал и в тексты ошибок (FR-030, R-15).

// Поиск активной ссылки по SHA-256 токена при каждом вызове, без кэша (FR-025, N-SEC-06): отзыв
// действует со следующего запроса. Отозванный и несуществующий токен — `null` (FR-024).
// Семья известна из ссылки: здесь же выполняется переход в архив (specs/011-gift-history/research.md, R-3).
// Переход мог отозвать ссылку — она ищется заново.
export async function resolveGuest(
  db: Db,
  archive: Archive,
  authorization: string | undefined,
): Promise<Guest | null> {
  const token = bearerTokenOf(authorization);
  if (token === undefined) return null;

  const tokenHash = hashToken(token);
  let link = await findActiveLink(db, tokenHash);
  if (link && (await archive.settle(link.familyId))) link = await findActiveLink(db, tokenHash);
  if (!link) return null;

  return {
    kind: 'guest',
    shareLinkId: link.id,
    wishlistId: link.wishlistId,
    familyId: link.familyId,
  } as Guest;
}

// Ссылка архивного вишлиста не действует, даже если `revoked_at` пуст (F9 R-13, S-4).
async function findActiveLink(db: Db, tokenHash: string) {
  const [link] = await db
    .select({ id: shareLink.id, wishlistId: shareLink.wishlistId, familyId: shareLink.familyId })
    .from(shareLink)
    .innerJoin(
      wishlist,
      and(eq(wishlist.id, shareLink.wishlistId), eq(wishlist.familyId, shareLink.familyId)),
    )
    .where(
      and(
        eq(shareLink.tokenHash, tokenHash),
        isNull(shareLink.revokedAt),
        eq(wishlist.status, 'active'),
      ),
    )
    .limit(1);

  return link;
}
