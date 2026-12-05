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
