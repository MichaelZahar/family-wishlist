import { wishUrlSchema } from '@family-wishlist/shared';

// Ссылка в формах желания (F2, F3) и идеи (F16).

// Ссылка без схемы (FR-046, R-26): обрезка пробелов, затем `https://` + значение,
// `//…` → `https:` + значение. Не дополняются: значение со схемой; значение с ведущим `/` или `\`,
// кроме `//` и третьего символа не `/` и не `\` (WHATWG URL пропускает лишние `/` и `\` перед
// хостом); значение с `@` до начала пути (имя пользователя на чужом хосте). Страховка: дополненное
// значение, которое `new URL` не разбирает или разбирает с именем пользователя или паролем, не
// дополняется. Остальное проверяет `wishUrlSchema`.
const SCHEME = /^[a-z][a-z0-9+-]*:/i;
const SLASH = /^[/\\]/;
const PROTOCOL_RELATIVE = /^\/\/[^/\\]/;

export function completeUrl(value: string): string {
  const url = value.trim();
  if (url === '' || SCHEME.test(url)) return url;
  const relative = PROTOCOL_RELATIVE.test(url);
  if (!relative && SLASH.test(url)) return url;
  const authority = (relative ? url.slice(2) : url).split(/[/?#]/, 1)[0] ?? '';
  if (authority.includes('@')) return url;
  const completed = relative ? `https:${url}` : `https://${url}`;
  let parsed: URL;
  try {
    parsed = new URL(completed);
  } catch {
    return url;
  }
  if (parsed.username !== '' || parsed.password !== '') return url;
  return completed;
}

// Ссылка, для которой запускается W-6: не пуста и проходит `wishUrlSchema` (R-21).
export function isParsableUrl(url: string): boolean {
  return url !== '' && wishUrlSchema.safeParse(url).success;
}
