// Токен гостя из заголовка `Authorization`: токен ссылки (specs/006-wishlist-access/research.md, R-4)
// и токен брони (specs/010-reservations/research.md, R-7) имеют один формат.
//
// Заголовок — ровно `Bearer <43 символа [A-Za-z0-9_-]>`: схема без учёта регистра (RFC 9110, 11.1),
// между схемой и токеном один пробел. Иное — `undefined`. Токен чувствителен к регистру.
const BEARER_TOKEN = /^[Bb][Ee][Aa][Rr][Ee][Rr] ([A-Za-z0-9_-]{43})$/;

export function bearerTokenOf(authorization: string | undefined): string | undefined {
  if (authorization === undefined) return undefined;

  return BEARER_TOKEN.exec(authorization)?.[1];
}
