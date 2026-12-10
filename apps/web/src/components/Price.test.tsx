import { currencyCodeSchema } from '@family-wishlist/shared';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { Price } from './Price';

// T018 · R-7, FR-018, N-UX-05: цена в валюте желания по языку интерфейса, без округления.
// Данные вымышленные (C14).

afterEach(() => {
  cleanup();
});

// `Intl` разделяет число и символ неразрывными пробелами (U+00A0, U+202F): сравнение — по видимому тексту.
function visible(value: string | null | undefined): string {
  return (value ?? '').replace(/[\u00A0\u202F]/g, ' ');
}

async function renderPrice(
  language: 'ru' | 'en',
  price: string | null,
  currency: string | null,
): Promise<HTMLElement> {
  await i18n.changeLanguage(language);
  // Тип пропса — `CurrencyCode | null` или шире: код проходит схему контракта.
  const code = currency === null ? null : currencyCodeSchema.parse(currency);
  const { container } = render(<Price price={price} currency={code} />);
  return container;
}

describe('Price', () => {
  it.each([
    ['15.00', 'USD', '$15.00'],
    // Без явных границ знаков форматтер округлил бы до `¥1,501` (R-7).
    ['1500.50', 'JPY', '¥1,500.5'],
    ['1.00', 'KWD', 'KWD 1.00'],
    ['999999999.99', 'EUR', '€999,999,999.99'],
    ['0.00', 'USD', '$0.00'],
  ])('T018, R-7, FR-018: en — %s %s показано как %s', async (price, currency, expected) => {
    const container = await renderPrice('en', price, currency);
    expect(visible(container.textContent)).toBe(expected);
  });

  it.each([
    ['1500.50', 'USD', '1 500,50 $'],
    ['1500.50', 'RUB', '1 500,50 ₽'],
    ['15.00', 'EUR', '15,00 €'],
    ['1500.50', 'JPY', '1 500,5 ¥'],
    ['1.00', 'KWD', '1,00 KWD'],
  ])(
    'T018, R-7, N-UX-05: ru — %s %s показано с разделителями и символом по локали: %s',
    async (price, currency, expected) => {
      const container = await renderPrice('ru', price, currency);
      expect(visible(container.textContent)).toBe(expected);
    },
  );

  it('T018, R-7: значение не округляется — копейки у верхней границы цены сохраняются', async () => {
    const container = await renderPrice('en', '999999999.01', 'USD');
    expect(visible(container.textContent)).toBe('$999,999,999.01');
  });

  it.each(['ru', 'en'] as const)(
    'T018, FR-014: без цены компонент ничего не выводит (%s)',
    async (language) => {
      const container = await renderPrice(language, null, null);
      expect(container.innerHTML).toBe('');
    },
  );
});

// F5 T046 · FR-031, R-17 (✅ подтверждено человеком 2026-12-07): гостевая страница `/s`
// форматирует цену по первой локали браузера — необязательный проп `locale` (T049). Без пропа —
// язык интерфейса, как F2. Проп передаётся разворотом объекта: до T049 его нет в `PriceProps`,
// а лишнее свойство разворота TypeScript не проверяет.
describe('Price: проп locale', () => {
  async function renderWithLocale(
    language: 'ru' | 'en',
    price: string,
    currency: string,
    locale: string,
  ): Promise<HTMLElement> {
    await i18n.changeLanguage(language);
    const props = { price, currency: currencyCodeSchema.parse(currency), locale };
    const { container } = render(<Price {...props} />);
    return container;
  }

  it.each([
    ['ru', '1500.50', 'EUR', '1.500,50 €'],
    ['en', '1500.50', 'EUR', '1.500,50 €'],
    ['en', '15.00', 'USD', '15,00 $'],
    ['ru', '1500.50', 'JPY', '1.500,5 ¥'],
    ['en', '12990.00', 'RUB', '12.990,00 RUB'],
  ] as const)(
    'F5 T046 FR-031, R-17: интерфейс %s, locale="de-DE" — %s %s показано по de-DE: %s',
    async (language, price, currency, expected) => {
      const container = await renderWithLocale(language, price, currency, 'de-DE');
      expect(visible(container.textContent)).toBe(expected);
    },
  );

  it('F5 T046 R-17: locale="de-DE" и без пропа при одном языке интерфейса дают разный текст; без пропа — по языку интерфейса', async () => {
    await i18n.changeLanguage('en');
    const code = currencyCodeSchema.parse('EUR');
    const plain = render(<Price price="1500.50" currency={code} />);
    expect(visible(plain.container.textContent)).toBe('€1,500.50');
    cleanup();

    const container = await renderWithLocale('en', '1500.50', 'EUR', 'de-DE');
    expect(visible(container.textContent)).toBe('1.500,50 €');
  });

  it('F5 T046 R-7: locale="de-DE" не округляет значение', async () => {
    const container = await renderWithLocale('en', '999999999.01', 'USD', 'de-DE');
    expect(visible(container.textContent)).toBe('999.999.999,01 $');
  });
});
