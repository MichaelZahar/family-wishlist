import { describe, expect, it } from 'vitest';

import { decodeHtml, detectEncoding } from './charset.js';

// F3 T029: кодировка страницы (specs/004-link-parsing/research.md, R-13).
//
// Интерфейс модуля (реализует T041):
//   detectEncoding(body: Uint8Array, contentType: string | undefined): string
//     — имя кодировки, которое принимает `TextDecoder` Node: `html-encoding-sniffer` по первым
//       ≤ 1024 байтам, `transportLayerEncodingLabel` — `charset` из `Content-Type`,
//       `defaultEncoding: 'UTF-8'`; кодировка, которую `TextDecoder` не поддерживает, — `UTF-8`.
//   decodeHtml(body: Uint8Array, contentType: string | undefined, chunkSize?: number): Iterable<string>
//     — текст страницы кусками: тело режется на куски по `chunkSize` байт, каждый кусок —
//       `TextDecoder.decode(кусок, { stream: true })`, последний — без `stream`. Неверные байты —
//       U+FFFD, исключений нет.
//
// Страницы — байты в тесте, сети нет. Данные вымышленные (C14).

// windows-1251: А–я → 0xC0–0xFF, Ё → 0xA8, ё → 0xB8; ASCII — как есть.
function cp1251(text: string): Buffer {
  return Buffer.from(
    [...text].map((char) => {
      const code = char.codePointAt(0) ?? 0;
      if (code < 0x80) return code;
      if (code >= 0x410 && code <= 0x44f) return code - 0x410 + 0xc0;
      if (code === 0x401) return 0xa8;
      if (code === 0x451) return 0xb8;
      throw new Error(`символ вне windows-1251: U+${code.toString(16)}`);
    }),
  );
}

const utf8 = (text: string): Buffer => Buffer.from(text, 'utf8');
const BOM_UTF8 = Buffer.from([0xef, 0xbb, 0xbf]);
// U+FEFF кодом: в исходнике символ не виден. Снимается только в начале текста.
const BOM_CHAR = new RegExp(`^${String.fromCodePoint(0xfeff)}`);

const WORD = 'Чайник Ёлка';

function decode(body: Uint8Array, contentType?: string, chunkSize?: number): string {
  return [...decodeHtml(body, contentType, chunkSize)].join('');
}

describe('F3 T029 R-13: определение кодировки', () => {
  it('R-13: BOM UTF-8 важнее charset из Content-Type', () => {
    const body = Buffer.concat([BOM_UTF8, utf8(`<p>${WORD}</p>`)]);

    expect(detectEncoding(body, 'text/html; charset=windows-1251')).toBe('UTF-8');
    expect(decode(body, 'text/html; charset=windows-1251').replace(BOM_CHAR, '')).toBe(
      `<p>${WORD}</p>`,
    );
  });

  it('R-13: charset из Content-Type важнее <meta charset>', () => {
    const body = cp1251(`<meta charset="utf-8"><p>${WORD}</p>`);

    expect(detectEncoding(body, 'text/html; charset=windows-1251')).toBe('windows-1251');
    expect(decode(body, 'text/html; charset=windows-1251')).toContain(WORD);
  });

  it('R-13: charset в кавычках и без пробела после «;» в Content-Type', () => {
    const body = cp1251(`<p>${WORD}</p>`);

    expect(decode(body, 'text/html;charset="windows-1251"')).toContain(WORD);
  });

  it('R-13: <meta charset="windows-1251"> в первых 1024 байтах', () => {
    const body = cp1251(`<!doctype html><html><head><meta charset="windows-1251"></head>${WORD}`);

    expect(detectEncoding(body, 'text/html')).toBe('windows-1251');
    expect(decode(body, 'text/html')).toContain(WORD);
  });

  it('R-13: <meta http-equiv="Content-Type" content="…; charset=windows-1251"> в первых 1024 байтах', () => {
    const body = cp1251(
      `<html><head><meta http-equiv="Content-Type" content="text/html; charset=windows-1251"></head>${WORD}`,
    );

    expect(detectEncoding(body, undefined)).toBe('windows-1251');
    expect(decode(body, undefined)).toContain(WORD);
  });

  it('R-13: <meta charset> после первых 1024 байт не учитывается — UTF-8', () => {
    const body = Buffer.concat([
      Buffer.from(`<!--${' '.repeat(1100)}-->`),
      cp1251(`<meta charset="windows-1251">${WORD}`),
    ]);

    expect(detectEncoding(body, 'text/html')).toBe('UTF-8');
  });

  it('R-13: без объявления — UTF-8, а не windows-1252', () => {
    const body = Buffer.concat([utf8('<p>'), Buffer.from([0xc0]), utf8(`</p>${WORD}`)]);

    expect(detectEncoding(utf8(`<p>${WORD}</p>`), undefined)).toBe('UTF-8');
    expect(detectEncoding(utf8(`<p>${WORD}</p>`), 'text/html')).toBe('UTF-8');
    // В windows-1252 байт 0xC0 — «À»; в UTF-8 одиночный 0xC0 — U+FFFD.
    const text = decode(body, 'text/html');
    expect(text).not.toContain('À');
    expect(text).toContain('�');
    expect(text).toContain(WORD);
  });

  it('R-13: кодировка, которую TextDecoder не поддерживает, — UTF-8 с U+FFFD, сбоя нет', () => {
    // Метка iso-2022-kr по WHATWG Encoding — кодировка `replacement`: TextDecoder её не создаёт.
    const body = Buffer.concat([utf8(`A${WORD}`), Buffer.from([0xff]), utf8('B')]);

    expect(detectEncoding(body, 'text/html; charset=iso-2022-kr')).toBe('UTF-8');
    expect(() => decode(body, 'text/html; charset=iso-2022-kr')).not.toThrow();
    expect(decode(body, 'text/html; charset=iso-2022-kr')).toBe(`A${WORD}�B`);
  });

  it('R-13: неизвестная метка в Content-Type — по умолчанию UTF-8, сбоя нет', () => {
    const body = utf8(`<p>${WORD}</p>`);

    expect(decode(body, 'text/html; charset=no-such-encoding')).toBe(`<p>${WORD}</p>`);
  });
});

describe('F3 T029 R-13: декодирование кусками', () => {
  it.each([1, 2, 3, 5, 7])(
    'R-13: многобайтовый символ на границе кусков по %i байт декодируется целым',
    (chunkSize) => {
      const source = `<p>${WORD} — 😀 €</p>`;
      const chunks = [...decodeHtml(utf8(source), 'text/html; charset=utf-8', chunkSize)];

      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.join('')).toBe(source);
      expect(chunks.join('')).not.toContain('�');
    },
  );

  it('R-13: windows-1251 кусками по 1 байту — кириллица без искажений', () => {
    const chunks = [...decodeHtml(cp1251(`<meta charset="windows-1251">${WORD}`), 'text/html', 1)];

    expect(chunks.join('')).toBe(`<meta charset="windows-1251">${WORD}`);
  });

  it('R-13: обрезанный в конце многобайтовый символ — U+FFFD, сбоя нет', () => {
    const body = utf8(`${WORD}€`).subarray(0, -1);

    expect(decode(body, 'text/html', 4)).toBe(`${WORD}�`);
  });

  it('R-13: пустое тело — пустой текст', () => {
    expect(decode(Buffer.alloc(0), 'text/html')).toBe('');
  });
});
