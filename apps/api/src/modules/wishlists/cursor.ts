// Курсор страниц желаний вишлиста (specs/003-wishlists/research.md, R-5): base64url десятичной
// строки position последнего элемента страницы. Для клиента непрозрачен.

// position — integer > 0 (data-model.md, «wishlist_item»).
const POSITION_MAX = 2_147_483_647;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const POSITION_RE = /^[1-9][0-9]*$/;

export function encodePositionCursor(position: number): string {
  return Buffer.from(String(position), 'utf8').toString('base64url');
}

// Невалидный курсор — null, а не исключение: ответ 400 формирует вызывающий.
export function decodePositionCursor(cursor: string): number | null {
  if (!BASE64URL_RE.test(cursor)) return null;

  const text = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!POSITION_RE.test(text)) return null;

  const position = Number(text);

  return position <= POSITION_MAX ? position : null;
}
