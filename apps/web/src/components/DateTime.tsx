import { useTranslation } from 'react-i18next';

interface DateTimeProps {
  // Дата из контракта: ISO 8601, UTC.
  value: string;
}

// Дата и время по языку интерфейса (N-UX-05); машинное значение — в `dateTime`.
export function DateTime({ value }: DateTimeProps) {
  const { i18n } = useTranslation();
  const formatted = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));

  return <time dateTime={value}>{formatted}</time>;
}
