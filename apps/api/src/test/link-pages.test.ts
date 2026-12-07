import http from 'node:http';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  CP1251_PAGE,
  FULL_HTML,
  FULL_PAGE,
  FULL_PAGE_ASSETS,
  GZIP_BOMB_SIZES,
  JSONLD_PAGE,
  LINK_PAGE_BODY_LIMIT,
  type LinkPages,
  startLinkPages,
  TITLE_ONLY_PAGE,
  XSS_PAGE,
} from './link-pages.js';

// F3 T019: тест помощника `link-pages.ts` (R-23; quickstart.md, «Правила e2e F3»). Помощник —
// не код продукта: тест и реализация в одной задаче. Клиент — `node:http` без распаковки:
// проверяются байты, которые отдаёт сервер.

type RawResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
};

function rawGet(url: string, headers: http.OutgoingHttpHeaders = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers, agent: new http.Agent() }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        }),
      );
      response.on('error', reject);
    });
    request.on('error', reject);
  });
}

// Ответ, который обрывается или нарушает протокол: ошибка запроса или ответа.
function rawGetError(url: string): Promise<string> {
  return new Promise((resolve) => {
    const request = http.get(url, { agent: new http.Agent() }, (response) => {
      response.on('data', () => undefined);
      response.on('end', () => resolve('end'));
      response.on('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
      response.on('aborted', () => resolve('aborted'));
    });
    request.on('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
  });
}

// Заголовки получены, тело ещё идёт: запрос прерывается клиентом.
function headersOnly(url: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { agent: new http.Agent() }, (response) => {
      resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.alloc(0),
      });
      request.destroy();
    });
    request.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET') reject(error);
    });
  });
}

describe('F3 T019 R-23: сервер страниц link-pages', () => {
  let pages: LinkPages;

  beforeAll(async () => {
    pages = await startLinkPages({ slowMs: 300 });
  });

  afterAll(() => pages.close());

  beforeEach(() => pages.reset());

  it('T019: сервер слушает 127.0.0.1 на порту, выбранном ОС; url() подставляет имя хоста', () => {
    expect(pages.port).toBeGreaterThan(0);
    expect(pages.origin).toBe(`http://127.0.0.1:${pages.port}`);
    expect(pages.url('/full')).toBe(`http://127.0.0.1:${pages.port}/full`);
    expect(pages.url('/full', 'www.shop.test')).toBe(`http://www.shop.test:${pages.port}/full`);
  });

  it('T019 AC-1: /full — og:title, og:image, og:site_name, product:price:*, ресурсы <img>, <link>, <script> на пути сервера', async () => {
    const response = await rawGet(pages.url('/full'));
    const html = response.body.toString('utf8');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(html).toBe(FULL_HTML);
    expect(html).toContain(`<meta property="og:title" content="${FULL_PAGE.title}">`);
    expect(html).toContain(`<meta property="og:image" content="${FULL_PAGE.imageUrl}">`);
    expect(html).toContain(`<meta property="og:site_name" content="${FULL_PAGE.siteName}">`);
    expect(html).toContain(`<meta property="product:price:amount" content="${FULL_PAGE.price}">`);
    expect(html).toContain(
      `<meta property="product:price:currency" content="${FULL_PAGE.currency}">`,
    );
    expect(html).toContain('<img src="/assets/img.png"');
    expect(html).toContain('<link rel="stylesheet" href="/assets/style.css">');
    expect(html).toContain('<script src="/assets/app.js">');

    for (const asset of FULL_PAGE_ASSETS) {
      expect((await rawGet(pages.url(asset))).status).toBe(200);
    }
  });

  it('T019: /jsonld — JSON-LD Product с name, image, offers; og:site_name', async () => {
    const html = (await rawGet(pages.url('/jsonld'))).body.toString('utf8');
    const json = /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html)?.[1] ?? '';

    expect(JSON.parse(json)).toMatchObject({
      '@type': 'Product',
      name: JSONLD_PAGE.title,
      image: JSONLD_PAGE.imageUrl,
      offers: { price: JSONLD_PAGE.price, priceCurrency: JSONLD_PAGE.currency },
    });
    expect(html).toContain(`<meta property="og:site_name" content="${JSONLD_PAGE.siteName}">`);
    expect(html).not.toContain('og:title');
  });

  it('T019: /title-only — только og:title; /title-tag-only — только <title>; /no-meta — без метаданных', async () => {
    const titleOnly = (await rawGet(pages.url('/title-only'))).body.toString('utf8');
    expect(titleOnly).toContain(`content="${TITLE_ONLY_PAGE.title}"`);
    expect(titleOnly.match(/property="/g)).toHaveLength(1);

    const titleTag = (await rawGet(pages.url('/title-tag-only'))).body.toString('utf8');
    expect(titleTag).toContain('<title>');
    expect(titleTag).not.toContain('property=');

    const noMeta = (await rawGet(pages.url('/no-meta'))).body.toString('utf8');
    expect(noMeta).not.toContain('property=');
    expect(noMeta).not.toContain('<title>');
    expect(noMeta).not.toContain('ld+json');
  });

  it('T019 AC-7: /xss — og:title с <b> и <script> (экранированы в атрибуте) и <script> в теле', async () => {
    const html = (await rawGet(pages.url('/xss'))).body.toString('utf8');

    expect(html).toContain(
      'content="&lt;b&gt;Наушники&lt;/b&gt;&lt;script&gt;alert(1)&lt;/script&gt;"',
    );
    expect(XSS_PAGE.rawTitle).toContain('<script>');
    expect(html).toContain('<script>alert(1)</script>');
  });

  it('T019 R-13: /cp1251 — байты windows-1251, кодировка только в <meta charset>', async () => {
    const response = await rawGet(pages.url('/cp1251'));

    expect(response.headers['content-type']).toBe('text/html');
    expect(response.body.toString('latin1')).toContain('<meta charset="windows-1251">');
    // Не UTF-8: декодер UTF-8 даёт U+FFFD.
    expect(response.body.toString('utf8')).toContain('�');
    expect(new TextDecoder('windows-1251').decode(response.body)).toContain(
      `content="${CP1251_PAGE.title}"`,
    );
  });

  it('T019 FR-035: /not-html — application/json; /not-html-stream — заголовки без конца тела', async () => {
    const json = await rawGet(pages.url('/not-html'));
    expect(json.headers['content-type']).toBe('application/json');

    const stream = await headersOnly(pages.url('/not-html-stream'));
    expect(stream.status).toBe(200);
    expect(stream.headers['content-type']).toBe('application/octet-stream');
  });

  it('T019 R-10: /content-type?value= задаёт Content-Type; пустое значение — заголовка нет', async () => {
    const custom = await rawGet(pages.url('/content-type?value=TEXT%2FHTML%3B%20Charset%3DUTF-8'));
    expect(custom.headers['content-type']).toBe('TEXT/HTML; Charset=UTF-8');

    const none = await rawGet(pages.url('/content-type?value='));
    expect(none.headers['content-type']).toBeUndefined();
    expect(none.body.toString('utf8')).toBe(FULL_HTML);
  });

  it('T019 AC-6: /slow отвечает через slowMs; /slow-body отдаёт заголовки сразу, тело — за slowMs', async () => {
    const slowStarted = Date.now();
    const slow = await rawGet(pages.url('/slow'));
    expect(Date.now() - slowStarted).toBeGreaterThanOrEqual(290);
    expect(slow.body.toString('utf8')).toBe(FULL_HTML);

    const bodyStarted = Date.now();
    const headers = await headersOnly(pages.url('/slow-body'));
    expect(Date.now() - bodyStarted).toBeLessThan(250);
    expect(headers.status).toBe(200);

    const full = await rawGet(pages.url('/slow-body'));
    expect(full.body.toString('utf8')).toContain(FULL_PAGE.title);
  });

  it('T019 FR-034: /large — 3 МБ; /size/:n — ровно n байт HTML', async () => {
    expect((await rawGet(pages.url('/large'))).body.length).toBe(3 * 1024 * 1024);

    for (const size of [LINK_PAGE_BODY_LIMIT, LINK_PAGE_BODY_LIMIT + 1]) {
      const response = await rawGet(pages.url(`/size/${size}`));
      expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(response.body.length).toBe(size);
    }
  });

  it('T019 R-10: /gzip-bomb — сжатое тело < 2 МБ, распакованное > 2 МБ', async () => {
    const response = await rawGet(pages.url('/gzip-bomb'));

    expect(response.headers['content-encoding']).toBe('gzip');
    expect(response.body.length).toBe(GZIP_BOMB_SIZES.compressed);
    expect(response.body.length).toBeLessThan(LINK_PAGE_BODY_LIMIT);
    expect(gunzipSync(response.body).length).toBe(GZIP_BOMB_SIZES.plain);
    expect(GZIP_BOMB_SIZES.plain).toBeGreaterThan(LINK_PAGE_BODY_LIMIT);
  });

  it('T019 R-10: /encoded/:encoding — /full в gzip, x-gzip, deflate, br, identity', async () => {
    const decode: Record<string, (body: Buffer) => Buffer> = {
      gzip: gunzipSync,
      'x-gzip': gunzipSync,
      deflate: inflateSync,
      br: brotliDecompressSync,
      identity: (body) => body,
    };

    for (const [encoding, decoder] of Object.entries(decode)) {
      const response = await rawGet(pages.url(`/encoded/${encoding}`));
      expect(response.headers['content-encoding']).toBe(encoding);
      expect(decoder(response.body).toString('utf8')).toBe(FULL_HTML);
    }
  });

  it('T019 R-10: Content-Encoding вне списка (compress) и цепочка (gzip, br)', async () => {
    expect((await rawGet(pages.url('/encoding/unknown'))).headers['content-encoding']).toBe(
      'compress',
    );
    expect((await rawGet(pages.url('/encoding/chain'))).headers['content-encoding']).toBe(
      'gzip, br',
    );
  });

  it('T019 FR-032: /redirect/:n — цепочка из n относительных редиректов до /full', async () => {
    const first = await rawGet(pages.url('/redirect/4'));
    expect(first.status).toBe(302);
    expect(first.headers.location).toBe('/redirect/3');

    const last = await rawGet(pages.url('/redirect/1'));
    expect(last.headers.location).toBe('/full');
  });

  it('T019 FR-032: /redirect-internal → http://10.0.0.1/; /redirect-to — Location, код, задержка', async () => {
    expect((await rawGet(pages.url('/redirect-internal'))).headers.location).toBe(
      'http://10.0.0.1/',
    );

    const started = Date.now();
    const custom = await rawGet(
      pages.url('/redirect-to?status=307&delay=100&location=https%3A%2F%2Fwww.shop.test%2Fx'),
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
    expect(custom.status).toBe(307);
    expect(custom.headers.location).toBe('https://www.shop.test/x');

    expect((await rawGet(pages.url('/redirect-to'))).headers.location).toBe('/full');
  });

  it('T019 FR-036, R-9: /redirect-cookie — Set-Cookie; /redirect-no-location — 302 без Location; /status/:code', async () => {
    const cookie = await rawGet(pages.url('/redirect-cookie'));
    expect(cookie.status).toBe(302);
    expect(cookie.headers['set-cookie']).toEqual([expect.stringContaining('sid=') as unknown]);
    expect(cookie.headers.location).toBe('/full');

    const noLocation = await rawGet(pages.url('/redirect-no-location'));
    expect(noLocation.status).toBe(302);
    expect(noLocation.headers.location).toBeUndefined();

    for (const status of [300, 304, 404, 500]) {
      const response = await rawGet(pages.url(`/status/${status}`));
      expect(response.status).toBe(status);
      expect(response.headers.location).toBeUndefined();
    }
  });

  it('T019 M-2: битый gzip и битый br — тело не распаковывается', async () => {
    const gzip = await rawGet(pages.url('/broken/gzip'));
    expect(gzip.headers['content-encoding']).toBe('gzip');
    expect(() => gunzipSync(gzip.body)).toThrow();

    const br = await rawGet(pages.url('/broken/br'));
    expect(br.headers['content-encoding']).toBe('br');
    expect(() => brotliDecompressSync(br.body)).toThrow();
  });

  it('T019 M-2: обрыв chunked и RST посреди тела — ошибка ответа у клиента', async () => {
    expect(await rawGetError(pages.url('/broken/chunked'))).not.toBe('end');
    expect(await rawGetError(pages.url('/broken/rst'))).not.toBe('end');
  });

  it('T019 M-2: /gzip-stall — начало сжатого тела без конца', async () => {
    const response = await headersOnly(pages.url('/gzip-stall'));

    expect(response.status).toBe(200);
    expect(response.headers['content-encoding']).toBe('gzip');
  });

  it('T019 L-4: заголовки > 16 КБ, Content-Length вместе с Transfer-Encoding, управляющий символ в заголовке — строгий разборщик Node отклоняет', async () => {
    expect(await rawGetError(pages.url('/headers-large'))).toBe('HPE_HEADER_OVERFLOW');
    expect(await rawGetError(pages.url('/raw/te-cl'))).toBe('HPE_INVALID_TRANSFER_ENCODING');
    expect(await rawGetError(pages.url('/raw/bad-header'))).toBe('HPE_INVALID_HEADER_TOKEN');
  });

  it('T019 R-23: запросы записываются — метод, путь, заголовки, байты тела, локальный адрес; счётчики по пути и соединений', async () => {
    await rawGet(pages.url('/full?ref=1'), { 'Accept-Language': 'ru-RU', 'X-Test': 'yes' });
    await rawGet(pages.url('/full'));
    await new Promise<void>((resolve, reject) => {
      const request = http.request(
        pages.url('/no-meta'),
        { method: 'POST', agent: new http.Agent() },
        (response) => {
          response.resume();
          response.on('end', resolve);
        },
      );
      request.on('error', reject);
      request.end('body!');
    });

    expect(pages.count('/full')).toBe(2);
    expect(pages.count('/no-meta')).toBe(1);
    expect(pages.count('/jsonld')).toBe(0);
    expect(pages.connections).toBe(3);
    expect(pages.requests[0]).toMatchObject({
      method: 'GET',
      path: '/full',
      url: '/full?ref=1',
      bodyBytes: 0,
      localAddress: '127.0.0.1',
      headers: { 'accept-language': 'ru-RU', 'x-test': 'yes' },
    });
    expect(pages.requests[2]).toMatchObject({ method: 'POST', path: '/no-meta', bodyBytes: 5 });

    pages.reset();
    expect(pages.requests).toEqual([]);
    expect(pages.connections).toBe(0);
  });

  it('T019: неизвестный путь — 404', async () => {
    expect((await rawGet(pages.url('/unknown'))).status).toBe(404);
  });

  it('T019: close() закрывает сервер с висящими ответами (/slow, /not-html-stream)', async () => {
    const own = await startLinkPages();
    const pending = rawGetError(own.url('/slow'));
    const stream = headersOnly(own.url('/not-html-stream'));
    await stream;
    // Запрос /slow дошёл до сервера.
    await expect.poll(() => own.count('/slow')).toBe(1);

    const started = Date.now();
    await own.close();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(await pending).not.toBe('end');
  });
});
