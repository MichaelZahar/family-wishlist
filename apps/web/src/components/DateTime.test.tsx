import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { dateTimeText } from '../test/guest-reservations';
import { visibleText } from '../test/page';
import { renderWithProviders } from '../test/render';
import { DateTime } from './DateTime';

// F6 T054 · `DateTime` с `locale?` (specs/010-reservations/research.md, R-12; N-UX-05). Реализует
// T058. Без `locale` вывод прежний — этот тест зелёный и до T058.
const VALUE = '2027-03-14T09:26:00.000Z';

function shown(): HTMLElement {
  return screen.getByText((_text, element) => element?.tagName === 'TIME');
}

describe('F6 T054 DateTime', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F6 T054 N-UX-05: без locale — по языку интерфейса %s; dateTime — исходное значение',
    async (language) => {
      await i18n.changeLanguage(language);
      renderWithProviders(<DateTime value={VALUE} />);

      expect(visibleText(shown().textContent)).toBe(dateTimeText(language, VALUE));
      expect(shown().getAttribute('datetime')).toBe(VALUE);
    },
  );

  it('F6 T054 R-12, N-UX-05: locale de-DE при интерфейсе ru — формат de-DE', () => {
    const expected = dateTimeText('de-DE', VALUE);
    expect(expected).not.toBe(dateTimeText('ru', VALUE));

    renderWithProviders(<DateTime value={VALUE} locale="de-DE" />);

    expect(visibleText(shown().textContent)).toBe(expected);
    expect(shown().getAttribute('datetime')).toBe(VALUE);
  });

  it('F6 T054 R-12: locale undefined — по языку интерфейса', () => {
    renderWithProviders(<DateTime value={VALUE} locale={undefined} />);

    expect(visibleText(shown().textContent)).toBe(dateTimeText('ru', VALUE));
  });
});
