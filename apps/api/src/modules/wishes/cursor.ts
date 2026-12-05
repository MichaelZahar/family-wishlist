import { isUuid } from '../../db/uuid.js';

// Курсор пула (specs/002-wish-pool/research.md, R-3, R-4): base64url без padding от строки
// `<created_at, ISO 8601 с миллисекундами и Z>|<id>` последнего желания страницы.

export type WishCursor = { createdAt: Date; id: string };

const SEPARATOR = '|';
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
// Формат Date.prototype.toISOString только с четырёхзначным годом 0001…9999. Расширенный
// (`+275760-…`, `+010000-…`) и отрицательный (`-000001-…`) годы допустимы для Date, но не для
// timestamptz Postgres либо за пределом Date: курсор с ними отклоняет схема, а не БД (S-3).
const ISO_RE = /^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function encodeCursor(cursor: WishCursor): string {
  return Buffer.from(`${cursor.createdAt.toISOString()}${SEPARATOR}${cursor.id}`, 'utf8').toString(
    'base64url',
  );
}

// Невалидный курсор — null, не исключение.
export function decodeCursor(value: string): WishCursor | null {
  if (!BASE64URL_RE.test(value)) {
    return null;
  }

  const parts = Buffer.from(value, 'base64url').toString('utf8').split(SEPARATOR);
  if (parts.length !== 2) {
    return null;
  }

  const [iso, id] = parts as [string, string];
  if (!ISO_RE.test(iso) || !isUuid(id)) {
    return null;
  }

  const createdAt = new Date(iso);
  // Дата вне календаря (2026-13-45) даёт Invalid Date или иное ISO-представление.
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== iso) {
    return null;
  }

  return { createdAt, id };
}
