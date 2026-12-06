import sniffHtmlEncoding from 'html-encoding-sniffer';

// F3: кодировка страницы (specs/004-link-parsing/research.md, R-13). Алгоритм HTML Standard
// «encoding sniffing»: BOM → `charset` из `Content-Type` → `<meta>` в первых 1024 байтах →
// UTF-8. Декодирование — `TextDecoder` Node кусками из готового буфера (изменение в implement,
// T028): куски ограничивают размер строки за один вызов, а не память под тело.

const PRESCAN_BYTES = 1024;
const DEFAULT_ENCODING = 'UTF-8';
const DEFAULT_CHUNK_BYTES = 64 * 1024;

// `charset` параметра `Content-Type`: в кавычках или без, пробелы вокруг `=` и после `;` — любые.
const CHARSET_PARAMETER = /;\s*charset\s*=\s*(?:"([^"]*)"|([^;\s]*))/i;

function charsetOf(contentType: string | undefined): string | undefined {
  if (contentType === undefined) return undefined;
  const match = CHARSET_PARAMETER.exec(contentType);
  const label = (match?.[1] ?? match?.[2] ?? '').trim();
  return label === '' ? undefined : label;
}

// Кодировку, которую `TextDecoder` не создаёт (`replacement` и прочие), заменяет UTF-8: неверные
// байты станут U+FFFD, сбоя нет (R-13).
function isDecodable(encoding: string): boolean {
  if (encoding.toLowerCase() === 'replacement') return false;
  try {
    new TextDecoder(encoding);
    return true;
  } catch {
    return false;
  }
}

/** Имя кодировки для `TextDecoder` по алгоритму R-13. */
export function detectEncoding(body: Uint8Array, contentType: string | undefined): string {
  const transportLayerEncodingLabel = charsetOf(contentType);
  const encoding = sniffHtmlEncoding(body.subarray(0, PRESCAN_BYTES), {
    defaultEncoding: DEFAULT_ENCODING,
    ...(transportLayerEncodingLabel === undefined ? {} : { transportLayerEncodingLabel }),
  });

  return isDecodable(encoding) ? encoding : DEFAULT_ENCODING;
}

/**
 * Текст страницы кусками: каждый кусок тела по `chunkSize` байт — `decode(…, { stream: true })`,
 * в конце — завершающий `decode()`. Многобайтовый символ на границе кусков декодируется целым.
 */
export function* decodeHtml(
  body: Uint8Array,
  contentType: string | undefined,
  chunkSize: number = DEFAULT_CHUNK_BYTES,
): Iterable<string> {
  const decoder = new TextDecoder(detectEncoding(body, contentType));
  const step = Math.max(1, Math.floor(chunkSize));

  for (let offset = 0; offset < body.byteLength; offset += step) {
    const text = decoder.decode(body.subarray(offset, offset + step), { stream: true });
    if (text !== '') yield text;
  }

  const tail = decoder.decode();
  if (tail !== '') yield tail;
}
