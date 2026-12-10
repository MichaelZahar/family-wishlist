import type { CurrencyCode } from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';

// Цена в валюте желания по языку интерфейса (research.md, R-7; FR-018, N-UX-05). `locale` —
// локаль `Intl` вместо языка интерфейса: гостевая страница `/s` форматирует по локали браузера
// (specs/006-wishlist-access/research.md, R-17; FR-031).

interface PriceProps {
  price: string | null;
  currency: CurrencyCode | null;
  locale?: string | undefined;
}

function formatPrice(language: string, price: string, currency: CurrencyCode): string {
  // Знаки валюты по умолчанию: без явных границ `JPY` округлился бы до целого.
  const digits =
    new Intl.NumberFormat(language, { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  return new Intl.NumberFormat(language, {
    style: 'currency',
    currency,
    minimumFractionDigits: Math.min(digits, 2),
    maximumFractionDigits: 2,
    // Строка форматируется как точная десятичная дробь, без перевода в число.
  }).format(price as `${number}`);
}

export function Price({ price, currency, locale }: PriceProps) {
  const { i18n } = useTranslation();
  if (price === null || currency === null) return null;
  return (
    <span className="wish-price">{formatPrice(locale ?? i18n.language, price, currency)}</span>
  );
}
