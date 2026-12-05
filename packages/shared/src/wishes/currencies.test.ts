import { describe, expect, it } from 'vitest';

import { CURRENCY_CODES, currencyCodeSchema } from './currencies.js';

// T002: список ISO 4217 и схема CurrencyCode (research.md, R-6; FR-011).

describe('T002 CURRENCY_CODES (R-6)', () => {
  it('T002, R-6: каждый код — три латинские заглавные буквы', () => {
    for (const code of CURRENCY_CODES) {
      expect(code).toMatch(/^[A-Z]{3}$/);
    }
  });

  it('T002, R-6: список упорядочен по алфавиту', () => {
    const sorted = [...CURRENCY_CODES].sort();

    expect(CURRENCY_CODES).toEqual(sorted);
  });

  it('T002, R-6: в списке нет повторов', () => {
    expect(new Set(CURRENCY_CODES).size).toBe(CURRENCY_CODES.length);
  });

  it.each(['EUR', 'RUB', 'USD', 'XAU', 'XDR'])('T002, R-6: список содержит %s', (code) => {
    expect(CURRENCY_CODES).toContain(code);
  });

  it.each(['RUR', 'XTS', 'XXX'])('T002, R-6: список не содержит %s', (code) => {
    expect(CURRENCY_CODES).not.toContain(code);
  });
});

describe('T002 currencyCodeSchema (FR-011)', () => {
  it('T002, FR-011: USD принимается', () => {
    expect(currencyCodeSchema.parse('USD')).toBe('USD');
  });

  it.each(['usd', 'XTS', 'ABC', ''])(
    'T002, FR-011: "%s" отклоняется с кодом invalid_value',
    (value) => {
      const result = currencyCodeSchema.safeParse(value);

      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => issue.code)).toEqual(['invalid_value']);
    },
  );
});
