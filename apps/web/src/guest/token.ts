// Токен гостевой страницы — весь фрагмент адреса (ADR-009): ссылка вишлиста `/s`, личная ссылка
// брони `/s/reservation`. Формат R-4 F5 и R-3 F6 — 43 символа base64url. Фрагмент не декодируется:
// `%`-последовательность — просто не токен, исключения разбора нет (S-11).
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function tokenFromHash(hash: string): string | null {
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  return TOKEN_PATTERN.test(fragment) ? fragment : null;
}
