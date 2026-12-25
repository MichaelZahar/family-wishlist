import { createDb } from '../../apps/api/src/db/client.js';
import { addDays } from '../../apps/api/src/modules/events/occurrence.js';

// `age-wishlist.ts <wishlistId> <дни>` (specs/011-gift-history/research.md, R-15): сдвигает данные
// вишлиста на N дней назад, чтобы e2e не ждали дня архива. Сдвиг досрочно раскрывает брони, поэтому
// скрипт работает только с локальной БД (S-9).

const DAY_MS = 86_400_000;
const MAX_DAYS = 3650;
const LOCAL_HOSTS = ['127.0.0.1', 'localhost'];
// БД проекта и worktree (ADR-006): на локальном порту может быть туннель к чужой БД.
const DB_PATH_RE = /^\/wishlist(_[a-z0-9_]+)?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AgeWishlistError extends Error {}

export type AgeWishlistArguments = { wishlistId: string; days: number };

// Возвращает проверенный `DATABASE_URL`. Значение в сообщения не попадает: в нём пароль (C14).
export function assertAllowedEnvironment(env: NodeJS.ProcessEnv): string {
  if (env.NODE_ENV === 'production') {
    throw new AgeWishlistError('запуск при NODE_ENV=production запрещён');
  }
  if (env.RAILWAY_ENVIRONMENT_ID) {
    throw new AgeWishlistError('задан RAILWAY_ENVIRONMENT_ID: запуск на Railway запрещён');
  }

  const value = env.DATABASE_URL ?? '';
  const url = URL.canParse(value) ? new URL(value) : null;
  const local =
    url !== null &&
    ['postgres:', 'postgresql:'].includes(url.protocol) &&
    LOCAL_HOSTS.includes(url.hostname) &&
    DB_PATH_RE.test(url.pathname) &&
    // `pg` предпочитает параметр `host` хосту адреса.
    !url.searchParams.has('host');

  if (!local) {
    throw new AgeWishlistError(
      `DATABASE_URL: ожидается postgres:// с хостом ${LOCAL_HOSTS.join(' или ')} и БД wishlist или wishlist_*`,
    );
  }

  return value;
}

export function parseArguments(args: readonly string[]): AgeWishlistArguments {
  const [wishlistId, days] = args;

  if (args.length !== 2 || wishlistId === undefined || days === undefined) {
    throw new AgeWishlistError('ожидается: age-wishlist.ts <wishlistId> <число дней>');
  }
  if (!UUID_RE.test(wishlistId)) {
    throw new AgeWishlistError('wishlistId: ожидается UUID');
  }
  if (!/^[1-9]\d*$/.test(days) || Number(days) > MAX_DAYS) {
    throw new AgeWishlistError(`число дней: ожидается целое от 1 до ${MAX_DAYS}`);
  }

  return { wishlistId, days: Number(days) };
}

export function shiftDate(date: string, days: number): string {
  return addDays(date, -days);
}

// Ровно по 24 часа: день открытия считается в UTC−12, перевода часов там нет.
export function shiftTimestamp(value: Date, days: number): Date {
  return new Date(value.getTime() - days * DAY_MS);
}

type WishlistRow = {
  family_id: string;
  owner_profile_id: string;
  event_id: string | null;
  count_from: string;
  archive_on: string | null;
};

// Даты читаются как текст: `pg` переводит `date` в `Date` по местному поясу.
async function ageWishlist(
  databaseUrl: string,
  { wishlistId, days }: AgeWishlistArguments,
): Promise<void> {
  const { pool } = createDb(databaseUrl);

  try {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      // Первым — профиль владельца, как у приложения (R-5): переход и изменения ждут сдвига.
      await client.query(
        `SELECT id FROM profile
          WHERE id = (SELECT owner_profile_id FROM wishlist WHERE id = $1)
          FOR NO KEY UPDATE`,
        [wishlistId],
      );
      const { rows } = await client.query<WishlistRow>(
        `SELECT family_id, owner_profile_id, event_id,
                count_from::text AS count_from, archive_on::text AS archive_on
           FROM wishlist WHERE id = $1 FOR NO KEY UPDATE`,
        [wishlistId],
      );
      const list = rows[0];
      if (!list) throw new AgeWishlistError(`вишлист ${wishlistId} не найден`);
      const scope = [wishlistId, list.family_id];

      await client.query(
        'UPDATE wishlist SET count_from = $3, archive_on = $4 WHERE id = $1 AND family_id = $2',
        [
          ...scope,
          shiftDate(list.count_from, days),
          list.archive_on === null ? null : shiftDate(list.archive_on, days),
        ],
      );

      const eventScope = [list.event_id, list.family_id, list.owner_profile_id];
      const events = await client.query<{ date: string }>(
        `SELECT date::text AS date FROM event
          WHERE id = $1 AND family_id = $2 AND profile_id = $3 FOR NO KEY UPDATE`,
        eventScope,
      );
      for (const { date } of events.rows) {
        await client.query(
          'UPDATE event SET date = $4 WHERE id = $1 AND family_id = $2 AND profile_id = $3',
          [...eventScope, shiftDate(date, days)],
        );
      }

      const items = await client.query<{ wish_id: string; added_on: string }>(
        `SELECT wish_id, added_on::text AS added_on FROM wishlist_item
          WHERE wishlist_id = $1 AND family_id = $2 FOR NO KEY UPDATE`,
        scope,
      );
      for (const item of items.rows) {
        await client.query(
          `UPDATE wishlist_item SET added_on = $4
            WHERE wishlist_id = $1 AND family_id = $2 AND wish_id = $3`,
          [...scope, item.wish_id, shiftDate(item.added_on, days)],
        );
      }

      const shares = await client.query<{ recipient_profile_id: string; created_at: Date }>(
        `SELECT recipient_profile_id, created_at FROM wishlist_share
          WHERE wishlist_id = $1 AND family_id = $2 FOR NO KEY UPDATE`,
        scope,
      );
      for (const share of shares.rows) {
        await client.query(
          `UPDATE wishlist_share SET created_at = $4
            WHERE wishlist_id = $1 AND family_id = $2 AND recipient_profile_id = $3`,
          [...scope, share.recipient_profile_id, shiftTimestamp(share.created_at, days)],
        );
      }

      const links = await client.query<{ id: string; created_at: Date }>(
        `SELECT id, created_at FROM share_link
          WHERE wishlist_id = $1 AND family_id = $2 FOR NO KEY UPDATE`,
        scope,
      );
      for (const link of links.rows) {
        await client.query(
          `UPDATE share_link SET created_at = $4
            WHERE wishlist_id = $1 AND family_id = $2 AND id = $3`,
          [...scope, link.id, shiftTimestamp(link.created_at, days)],
        );
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  try {
    const databaseUrl = assertAllowedEnvironment(process.env);
    const input = parseArguments(process.argv.slice(2));

    await ageWishlist(databaseUrl, input);
    console.log(`age-wishlist — вишлист ${input.wishlistId} сдвинут на ${input.days} дн. назад.`);
  } catch (error) {
    // Текст ошибки БД не выводится: в нём могут быть параметры подключения (C14).
    const known = error instanceof AgeWishlistError;
    const type = error instanceof Error ? error.constructor.name : typeof error;

    console.error(
      `age-wishlist — ошибка: ${known ? error.message : `сбой при сдвиге данных (${type})`}`,
    );
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
