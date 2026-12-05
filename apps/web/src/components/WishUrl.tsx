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
}

export function WishUrl({ url }: WishUrlProps) {
  if (url === null) return null;
  if (!isHttpUrl(url)) return <span className="wish-url">{url}</span>;
  return (
    <a className="wish-url" href={url} target="_blank" rel="noopener noreferrer">
      {url}
    </a>
  );
}
