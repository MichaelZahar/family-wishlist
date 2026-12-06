import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';

// F3 T019: сервер страниц для тестов разбора ссылок (specs/004-link-parsing/research.md, R-23;
// quickstart.md, «Правила e2e F3»). `node:http` на `127.0.0.1:0` внутри теста: порт выбирает ОС,
// интернета нет. Набор страниц quickstart.md + страницы устойчивости (M-2, R-9, R-10, L-4).
// Счётчик запросов по пути, заголовки каждого запроса, счётчик соединений.
//
// Данные страниц фиктивные (C14): домены `*.test`, `*.example.test`.

export const LINK_PAGE_IMAGE_ORIGIN = 'https://images.example.test';

// Предел тела R-10 и FR-034: 2 МБ после распаковки.
const TWO_MB = 2_097_152;

// Ожидаемые значения страниц — для проверок разбора (T033).
export const FULL_PAGE = {
  title: 'Наушники Sony WH-1000XM6',
  price: '34990',
  currency: 'RUB',
  imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/full.jpg`,
  siteName: 'Shop',
} as const;

export const JSONLD_PAGE = {
  title: 'Кофемолка Bork J700',
  price: '12990.50',
  currency: 'RUB',
  imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/jsonld.jpg`,
  siteName: 'Shop',
} as const;

export const TITLE_ONLY_PAGE = { title: 'Только название' } as const;

// `og:title` с разметкой и скриптом (AC-7): после очистки остаётся `title`.
export const XSS_PAGE = {
  rawTitle: '<b>Наушники</b><script>alert(1)</script>',
  title: 'Наушники',
} as const;

export const CP1251_PAGE = { title: 'Чайник электрический Ёлка' } as const;

// Ресурсы страницы `/full`: разбор их не загружает (FR-035).
export const FULL_PAGE_ASSETS = ['/assets/img.png', '/assets/style.css', '/assets/app.js'] as const;

export type LinkPageRequest = {
  method: string;
  // Путь без query.
  path: string;
  // Путь с query, как пришёл.
  url: string;
  headers: http.IncomingHttpHeaders;
  bodyBytes: number;
  localAddress: string;
};

export interface LinkPages {
  readonly port: number;
  // `http://127.0.0.1:<port>`
  readonly origin: string;
  // Адрес страницы на этом сервере; `host` — имя вместо `127.0.0.1` (DNS подменяет тест).
  url(path: string, host?: string): string;
  readonly requests: readonly LinkPageRequest[];
  // Число запросов к пути без query.
  count(path: string): number;
  // Число принятых TCP-соединений.
  readonly connections: number;
  reset(): void;
  close(): Promise<void>;
}

export interface LinkPagesOptions {
  // Задержка `/slow` и длительность `/slow-body`; по умолчанию 7 с (quickstart.md).
  slowMs?: number;
}

const escapeAttr = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

const meta = (property: string, content: string): string =>
  `<meta property="${property}" content="${escapeAttr(content)}">`;

const page = (head: string, body = '<p>Страница</p>'): string =>
  `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;

export const FULL_HTML = page(
  [
    meta('og:title', FULL_PAGE.title),
    meta('og:image', FULL_PAGE.imageUrl),
    meta('og:site_name', FULL_PAGE.siteName),
    meta('product:price:amount', FULL_PAGE.price),
    meta('product:price:currency', FULL_PAGE.currency),
    '<link rel="stylesheet" href="/assets/style.css">',
    '<script src="/assets/app.js"></script>',
  ].join(''),
  '<img src="/assets/img.png" alt=""><p>Товар</p>',
);

const JSONLD_HTML = page(
  [
    meta('og:site_name', JSONLD_PAGE.siteName),
    '<script type="application/ld+json">',
    JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: JSONLD_PAGE.title,
      image: JSONLD_PAGE.imageUrl,
      offers: {
        '@type': 'Offer',
        price: JSONLD_PAGE.price,
        priceCurrency: JSONLD_PAGE.currency,
      },
    }),
    '</script>',
  ].join(''),
);

const TITLE_ONLY_HTML = page(meta('og:title', TITLE_ONLY_PAGE.title));
const TITLE_TAG_ONLY_HTML = page('<title>Только тег title</title>');
const NO_META_HTML = page('', '<h1>Без метаданных</h1>');
const XSS_HTML = page(
  meta('og:title', XSS_PAGE.rawTitle),
  '<script>alert(1)</script><p>Страница</p>',
);

// windows-1251: А–я → 0xC0–0xFF, Ё → 0xA8, ё → 0xB8; ASCII — как есть.
function encodeCp1251(text: string): Buffer {
  return Buffer.from(
    [...text].map((char) => {
      const code = char.codePointAt(0) ?? 0;
      if (code < 0x80) return code;
      if (code >= 0x410 && code <= 0x44f) return code - 0x410 + 0xc0;
      if (code === 0x401) return 0xa8;
      if (code === 0x451) return 0xb8;
      throw new Error(`символ вне windows-1251 в тестовой странице: U+${code.toString(16)}`);
    }),
  );
}

const CP1251_BODY = encodeCp1251(
  `<!doctype html><html><head><meta charset="windows-1251">${meta('og:title', CP1251_PAGE.title)}</head><body><p>Страница</p></body></html>`,
);

// HTML ровно `size` байт.
function htmlOfSize(size: number): Buffer {
  const head = Buffer.from('<!doctype html><html><body>');
  const tail = Buffer.from('</body></html>');
  const fill = Math.max(0, size - head.length - tail.length);
  return Buffer.concat([head, Buffer.alloc(fill, 'a'), tail]).subarray(0, size);
}

// Сжатое тело < 2 МБ, распакованное > 2 МБ (Edge Cases, R-10).
const BOMB_PLAIN_BYTES = 8 * 1024 * 1024;
const GZIP_BOMB = gzipSync(htmlOfSize(BOMB_PLAIN_BYTES));

const ENCODERS: Record<string, (body: Buffer) => Buffer> = {
  gzip: (body) => gzipSync(body),
  'x-gzip': (body) => gzipSync(body),
  deflate: (body) => deflateSync(body),
  br: (body) => brotliCompressSync(body),
  identity: (body) => body,
};

const HTML_TYPE = 'text/html; charset=utf-8';

export async function startLinkPages(options: LinkPagesOptions = {}): Promise<LinkPages> {
  const slowMs = options.slowMs ?? 7_000;
  const requests: LinkPageRequest[] = [];
  const timers = new Set<NodeJS.Timeout>();
  let connections = 0;

  const later = (ms: number, action: () => void): void => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      action();
    }, ms);
    timers.add(timer);
  };

  const sendHtml = (response: http.ServerResponse, body: string | Buffer, type = HTML_TYPE) => {
    response.writeHead(200, { 'Content-Type': type });
    response.end(body);
  };

  const redirect = (
    response: http.ServerResponse,
    location: string,
    status = 302,
    headers: http.OutgoingHttpHeaders = {},
  ) => {
    response.writeHead(status, { Location: location, ...headers });
    response.end('<p>redirect</p>');
  };

  // Сырой ответ мимо сериализатора Node: нарушения протокола (L-4).
  const raw = (request: http.IncomingMessage, text: string) => {
    request.socket.end(text);
  };

  function handle(request: http.IncomingMessage, response: http.ServerResponse): void {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    const param = (name: string) => url.searchParams.get(name);
    const socket: Socket = request.socket;

    const redirectMatch = /^\/redirect\/(\d+)$/.exec(path);
    if (redirectMatch) {
      // Цепочка из n редиректов с относительным `Location`, конец — `/full`.
      const left = Number(redirectMatch[1]);
      redirect(response, left <= 1 ? '/full' : `/redirect/${left - 1}`);
      return;
    }

    const sizeMatch = /^\/size\/(\d+)$/.exec(path);
    if (sizeMatch) {
      sendHtml(response, htmlOfSize(Number(sizeMatch[1])));
      return;
    }

    const statusMatch = /^\/status\/(\d{3})$/.exec(path);
    if (statusMatch) {
      // Без `Location`: 300, 304 и прочие коды не 2xx.
      response.writeHead(Number(statusMatch[1]), { 'Content-Type': HTML_TYPE });
      response.end(statusMatch[1] === '304' ? undefined : FULL_HTML);
      return;
    }

    const encodedMatch = /^\/encoded\/([a-z-]+)$/.exec(path);
    if (encodedMatch) {
      const encoding = encodedMatch[1] ?? '';
      const encode = ENCODERS[encoding];
      if (encode === undefined) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': HTML_TYPE, 'Content-Encoding': encoding });
      response.end(encode(Buffer.from(FULL_HTML)));
      return;
    }

    if (path.startsWith('/assets/')) {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      response.end('asset');
      return;
    }

    switch (path) {
      case '/full':
        sendHtml(response, FULL_HTML);
        return;
      case '/jsonld':
        sendHtml(response, JSONLD_HTML);
        return;
      case '/title-only':
        sendHtml(response, TITLE_ONLY_HTML);
        return;
      case '/title-tag-only':
        sendHtml(response, TITLE_TAG_ONLY_HTML);
        return;
      case '/no-meta':
        sendHtml(response, NO_META_HTML);
        return;
      case '/xss':
        sendHtml(response, XSS_HTML);
        return;
      case '/cp1251':
        // Кодировка — только в `<meta charset>`.
        sendHtml(response, CP1251_BODY, 'text/html');
        return;
      case '/not-html':
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ title: 'not html' }));
        return;
      case '/not-html-stream':
        // Не-HTML, тело не заканчивается до закрытия сервера: разбор не должен его читать.
        response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        response.write(Buffer.alloc(1024, 1));
        return;
      case '/content-type': {
        // `?value=` — значение `Content-Type`; пустое — заголовка нет.
        const value = param('value') ?? '';
        response.writeHead(200, value === '' ? {} : { 'Content-Type': value });
        response.end(FULL_HTML);
        return;
      }
      case '/slow':
        // Ответ через `slowMs` (7 с) — дольше срока разбора 5 с (AC-6).
        later(slowMs, () => sendHtml(response, FULL_HTML));
        return;
      case '/slow-body': {
        // Заголовки сразу, тело по кускам в течение `slowMs`.
        response.writeHead(200, { 'Content-Type': HTML_TYPE });
        response.write('<!doctype html><html><head>');
        const started = Date.now();
        const tick = () => {
          if (response.destroyed) return;
          if (Date.now() - started >= slowMs) {
            response.end(`${meta('og:title', FULL_PAGE.title)}</head></html>`);
            return;
          }
          response.write('<!-- . -->');
          later(200, tick);
        };
        later(200, tick);
        return;
      }
      case '/large':
        // 3 МБ без сжатия (quickstart.md).
        sendHtml(response, htmlOfSize(3 * 1024 * 1024));
        return;
      case '/gzip-bomb':
        response.writeHead(200, { 'Content-Type': HTML_TYPE, 'Content-Encoding': 'gzip' });
        response.end(GZIP_BOMB);
        return;
      case '/redirect-internal':
        redirect(response, 'http://10.0.0.1/');
        return;
      case '/redirect-to': {
        // `?location=` — `Location`; `?status=` — код (302); `?delay=` — задержка ответа, мс.
        const send = () =>
          redirect(response, param('location') ?? '/full', Number(param('status') ?? 302));
        const delay = Number(param('delay') ?? 0);
        if (delay > 0) later(delay, send);
        else send();
        return;
      }
      case '/redirect-cookie':
        redirect(response, '/full', 302, {
          'Set-Cookie': 'sid=fake-session-value; Path=/; HttpOnly',
        });
        return;
      case '/redirect-no-location':
        response.writeHead(302, { 'Content-Type': HTML_TYPE });
        response.end('<p>no location</p>');
        return;
      case '/encoding/unknown':
        response.writeHead(200, { 'Content-Type': HTML_TYPE, 'Content-Encoding': 'compress' });
        response.end(FULL_HTML);
        return;
      case '/encoding/chain':
        response.writeHead(200, { 'Content-Type': HTML_TYPE, 'Content-Encoding': 'gzip, br' });
        response.end(brotliCompressSync(gzipSync(Buffer.from(FULL_HTML))));
        return;
      case '/broken/gzip': {
        const valid = gzipSync(Buffer.from(FULL_HTML.repeat(20)));
        response.writeHead(200, { 'Content-Type': HTML_TYPE, 'Content-Encoding': 'gzip' });
        response.end(Buffer.concat([valid.subarray(0, 40), Buffer.from('not gzip data at all')]));
        return;
      }
      case '/broken/br':
        response.writeHead(200, { 'Content-Type': HTML_TYPE, 'Content-Encoding': 'br' });
        response.end(Buffer.from('this is not a brotli stream \u0000ÿþ'));
        return;
      case '/broken/chunked':
        // `Transfer-Encoding: chunked`, обрыв соединения без завершающего куска.
        response.writeHead(200, { 'Content-Type': HTML_TYPE });
        response.write('<!doctype html><html><head>');
        later(50, () => socket.destroy());
        return;
      case '/broken/rst':
        // RST посреди тела: объявлено 100 000 байт, отправлено меньше.
        response.writeHead(200, { 'Content-Type': HTML_TYPE, 'Content-Length': 100_000 });
        response.write(htmlOfSize(10_000));
        later(50, () => socket.resetAndDestroy());
        return;
      case '/gzip-stall': {
        // Начало сжатого тела без конца: распаковка ждёт данных до срока разбора.
        const compressed = gzipSync(htmlOfSize(1024 * 1024));
        response.writeHead(200, { 'Content-Type': HTML_TYPE, 'Content-Encoding': 'gzip' });
        response.write(compressed.subarray(0, Math.floor(compressed.length / 2)));
        return;
      }
      case '/headers-large':
        // Заголовки ответа > 16 КБ (L-4, `maxHeaderSize: 16384`).
        response.writeHead(200, { 'Content-Type': HTML_TYPE, 'X-Large': 'a'.repeat(20_000) });
        response.end(FULL_HTML);
        return;
      case '/raw/te-cl':
        // `Content-Length` вместе с `Transfer-Encoding`: строгий разборщик отклоняет (L-4).
        raw(
          request,
          'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n',
        );
        return;
      case '/raw/bad-header':
        // Управляющий символ в значении заголовка: строгий разборщик отклоняет (L-4).
        raw(
          request,
          'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nX-Bad: a\u0001b\r\nContent-Length: 2\r\n\r\nhi',
        );
        return;
      default:
        response.writeHead(404, { 'Content-Type': HTML_TYPE });
        response.end('<p>not found</p>');
    }
  }

  const server = http.createServer((request, response) => {
    const url = request.url ?? '/';
    const record: LinkPageRequest = {
      method: request.method ?? '',
      path: new URL(url, 'http://127.0.0.1').pathname,
      url,
      headers: { ...request.headers },
      bodyBytes: 0,
      localAddress: request.socket.localAddress ?? '',
    };
    requests.push(record);
    request.on('data', (chunk: Buffer) => {
      record.bodyBytes += chunk.length;
    });
    handle(request, response);
  });
  server.on('connection', () => {
    connections += 1;
  });
  // Обрыв соединения клиентом (таймаут разбора) не роняет тест.
  server.on('clientError', (_error, socket) => socket.destroy());

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

  return {
    port,
    origin,
    url: (path, host = '127.0.0.1') => `http://${host}:${port}${path}`,
    get requests() {
      return requests;
    },
    count: (path) => requests.filter((request) => request.path === path).length,
    get connections() {
      return connections;
    },
    reset: () => {
      requests.length = 0;
      connections = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// Предел тела R-10 — для страниц на границе (`/size/:n`).
export const LINK_PAGE_BODY_LIMIT = TWO_MB;
export const GZIP_BOMB_SIZES = { compressed: GZIP_BOMB.length, plain: BOMB_PLAIN_BYTES } as const;
