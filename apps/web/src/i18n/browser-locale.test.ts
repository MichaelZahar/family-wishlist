import { afterEach, describe, expect, it, vi } from 'vitest';

import { browserLocale } from './browser-locale';

// F6 T054 · локаль дат и цен гостевых страниц (specs/010-reservations/research.md, R-12; N-UX-05;
// F5 FR-031, R-17). Интерфейс (реализует T058, перенос из `GuestWishlistPage.tsx`):
// `browserLocale(): string | undefined` — `undefined` означает язык интерфейса.
describe('F6 T054 browserLocale', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each<[string, string[], string | undefined]>([
    ['первая из нескольких', ['de-DE', 'ru'], 'de-DE'],
    ['приведена к каноническому виду', ['DE-de'], 'de-DE'],
    ['список пуст', [], undefined],
    ['первая пустая', ['', 'ru'], undefined],
    ['первая недопустима', ['de_DE!', 'ru'], undefined],
  ])('F6 T054 R-12, N-UX-05: %s', (_title, languages, expected) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);

    expect(browserLocale()).toBe(expected);
  });
});
