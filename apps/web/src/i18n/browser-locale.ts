// Локаль дат и цен гостевых страниц — первая локаль браузера (F5 FR-031, R-17;
// specs/010-reservations/research.md, R-12). Недопустимая или пустая — `undefined`: язык интерфейса.
export function browserLocale(): string | undefined {
  const [first] = navigator.languages;
  if (!first) return undefined;
  try {
    return Intl.getCanonicalLocales(first)[0];
  } catch {
    return undefined;
  }
}
