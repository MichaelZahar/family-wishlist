import { useTranslation } from 'react-i18next';

interface DateTimeProps {
  // Дата из контракта: ISO 8601, UTC.
  value: string;
  // Локаль `Intl` гостевых страниц (F6 R-12); без неё — язык интерфейса.
  locale?: string | undefined;
}

// Дата и время по языку интерфейса (N-UX-05); машинное значение — в `dateTime`.
export function DateTime({ value, locale }: DateTimeProps) {
  const { i18n } = useTranslation();
  const formatted = new Intl.DateTimeFormat(locale ?? i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));

  return <time dateTime={value}>{formatted}</time>;
}
