// Ссылка желания (research.md, R-8): `href` — только для схемы `http:`/`https:`,
// иначе значение показывается текстом. Значение не меняется (FR-008).

function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

interface WishUrlProps {
  url: string | null;
  // Текст ссылки вместо адреса; класс — вместо `wish-url`.
  label?: string;
  className?: string;
}

export function WishUrl({ url, label, className = 'wish-url' }: WishUrlProps) {
  if (url === null) return null;
  if (!isHttpUrl(url)) return <span className={className}>{label ?? url}</span>;
  return (
    <a className={className} href={url} target="_blank" rel="noopener noreferrer">
      {label ?? url}
    </a>
  );
}
