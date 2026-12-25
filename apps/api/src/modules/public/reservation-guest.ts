import { eq } from 'drizzle-orm';

import type { ReservationGuest } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { reservation } from '../../db/schema/index.js';
import type { Archive } from '../archive/settle.js';
import { hashToken } from '../invitations/token.js';
import { bearerTokenOf } from './bearer-token.js';

// Субъект «гость по токену брони» из заголовка `Authorization` (specs/010-reservations/research.md,
// R-3, R-7; FR-034). Единственный конструктор брендированного `ReservationGuest` вне тестов:
// установление субъекта, как в `resolveGuest`, а не поиск ресурса (C19).
//
// Неверный формат — `null` без запроса к БД. Поиск — по SHA-256 токена (D-08, N-SEC-05) при каждом
// вызове, без кэша: отменённая или стёртая бронь — `null`. От ссылки вишлиста субъект не зависит.
// Токен и его хеш не пишутся в журнал и в тексты ошибок (FR-031, C14).
// Переход семьи в архив — здесь же (specs/011-gift-history/research.md, R-3). Бронь он не удаляет: повторный
// поиск не нужен.
export async function resolveReservationGuest(
  db: Db,
  archive: Archive,
  authorization: string | undefined,
): Promise<ReservationGuest | null> {
  const token = bearerTokenOf(authorization);
  if (token === undefined) return null;

  const [row] = await db
    .select({ id: reservation.id, familyId: reservation.familyId })
    .from(reservation)
    .where(eq(reservation.guestTokenHash, hashToken(token)))
    .limit(1);
  if (!row) return null;

  await archive.settle(row.familyId);

  return {
    kind: 'reservationGuest',
    reservationId: row.id,
    familyId: row.familyId,
  } as ReservationGuest;
}
