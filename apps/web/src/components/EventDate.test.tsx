import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import { eventDateText, text, visibleText, type Language } from '../test/page';
import { renderWithProviders } from '../test/render';
import { EventDate } from './EventDate';

// F4 T063 · FR-038; research.md R-18; contracts/api.md, «Страницы web» (`EventDate`), «Ключи i18n»
// (`events.yearly`). Контракт компонента, зафиксированный тестом: `EventDate({ date, yearly })`,
// `date` — `YYYY-MM-DD`. Разовое — полная дата; ежегодное — день, месяц и `events.yearly`.

const ONE_TIME = '2027-03-01';

function renderDate(date: string, yearly: boolean) {
  const { container } = renderWithProviders(
    <div data-testid="event-date">
      <EventDate date={date} yearly={yearly} />
    </div>,
  );
  return container;
}

function shown(): string {
  return visibleText(screen.getByTestId('event-date').textContent);
}

describe('EventDate', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(['ru', 'en'] as const)(
    'F4 T063 FR-038, R-18: разовое 2027-03-01 — полная дата по локали %s, без events.yearly',
    async (language: Language) => {
      await i18n.changeLanguage(language);
      renderDate(ONE_TIME, false);

      const expected = eventDateText(language, ONE_TIME, false);
      expect(expected).toContain('2027');
      expect(shown()).toContain(expected);
      expect(shown()).not.toContain(text(language, 'events.yearly'));
    },
  );

  it('F4 T063 R-18: даты ru и en различаются', () => {
    expect(eventDateText('ru', ONE_TIME, false)).not.toBe(eventDateText('en', ONE_TIME, false));
  });

  it.each(['ru', 'en'] as const)(
    'F4 T063 FR-038, R-18: ежегодное — день и месяц и events.yearly, без года (%s)',
    async (language: Language) => {
      await i18n.changeLanguage(language);
      renderDate('1990-06-15', true);

      expect(shown()).toContain(eventDateText(language, '1990-06-15', true));
      expect(shown()).toContain(text(language, 'events.yearly'));
      expect(shown()).not.toContain('1990');
    },
  );

  it.each([
    ['America/Los_Angeles', ONE_TIME],
    ['America/Los_Angeles', '2027-01-01'],
    ['Pacific/Pago_Pago', '2027-12-31'],
  ])(
    'F4 T063 R-18: часовой пояс процесса %s (западнее UTC) — дата %s не сдвигается на сутки',
    async (zone, date) => {
      vi.stubEnv('TZ', zone);
      // Предусловие: пояс действует — локальная полночь позже полуночи UTC.
      expect(new Date(Date.UTC(2027, 0, 1)).getTimezoneOffset()).toBeGreaterThan(0);
      const [year, month, day] = date.split('-').map(Number) as [number, number, number];
      // Наивный вывод: та же дата как полночь UTC в местном поясе — предыдущие сутки.
      const shifted = visibleText(
        new Intl.DateTimeFormat('ru', { dateStyle: 'long' }).format(Date.UTC(year, month - 1, day)),
      );

      await i18n.changeLanguage('ru');
      renderDate(date, false);

      const expected = eventDateText('ru', date, false);
      expect(shifted).not.toBe(expected);
      expect(shown()).toContain(expected);
      expect(shown()).not.toContain(shifted);
    },
  );
});
