import { execFile } from 'node:child_process';
import { scrypt } from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns';
import http from 'node:http';
import { type AddressInfo, BlockList } from 'node:net';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { domainToUnicode } from 'node:url';
import { createGunzip, gzipSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// F3 T002: контрактный тест новых библиотек и поведения платформы (конституция III, P-1;
// specs/004-link-parsing/research.md, R-6…R-10, R-13…R-16, R-23; находки H-1, M-2, L-5).
// Каждое утверждение research.md о `htmlparser2`, `html-encoding-sniffer` и Node 26, на которое
// опирается разбор, проверяется здесь. Расхождение возвращает работу на plan.
// Часть (5), `@sentry/node`, — `apps/api/src/observability/sentry-outbound.contract.test.ts`.
//
// Сети нет: страницы, прокси и DNS-сервер — на 127.0.0.1 внутри теста.
// Пакеты (1) и (2) загружаются динамически в своих блоках: до их установки (T003) падают только
// эти блоки, части (3) и (4) выполняются и фиксируют поведение платформы.

const loadHtmlparser2 = () => import('htmlparser2');
const loadSniffer = async () => (await import('html-encoding-sniffer')).default;

// ---------------------------------------------------------------------------------------------
// (1) htmlparser2 — R-14, R-15
// ---------------------------------------------------------------------------------------------

type ParsedTag = { name: string; attribs: Record<string, string> };
type ParseResult = { tags: ParsedTag[]; text: string[]; textIn: Record<string, string> };

describe('F3 T002 (1) htmlparser2: потоковый Parser (R-14, R-15)', () => {
  let htmlparser2: Awaited<ReturnType<typeof loadHtmlparser2>>;

  beforeAll(async () => {
    htmlparser2 = await loadHtmlparser2();
  });

  // Разбор кусками: каждый элемент `chunks` — отдельный вызов `write`.
  function parse(chunks: string[], options: { decodeEntities?: boolean } = {}): ParseResult {
    const tags: ParsedTag[] = [];
    const text: string[] = [];
    const textIn: Record<string, string> = {};
    const open: string[] = [];

    const parser = new htmlparser2.Parser(
      {
        onopentag(name, attribs) {
          tags.push({ name, attribs: { ...attribs } });
          open.push(name);
        },
        onclosetag() {
          open.pop();
        },
        ontext(data) {
          text.push(data);
          const current = open.at(-1);
          if (current !== undefined) textIn[current] = (textIn[current] ?? '') + data;
        },
      },
      options,
    );
    for (const chunk of chunks) parser.write(chunk);
    parser.end();

    return { tags, text, textIn };
  }

  it('F3 T002 (1) R-15: сущности в content декодируются', () => {
    const { tags } = parse([
      '<meta property="og:title" content="Caf&eacute; &amp; &lt;b&gt; &#1053;&#x430;">',
    ]);

    expect(tags).toEqual([
      { name: 'meta', attribs: { property: 'og:title', content: 'Café & <b> На' } },
    ]);
  });

  it('F3 T002 (1) FR-035: текст <script> приходит сырым текстом и не выполняется', () => {
    const body =
      "globalThis.__f3T002Executed = true; document.write('<b>x</b>'); const s = '&amp;';";
    const { tags, textIn } = parse([`<p>до</p><script>${body}</script><p>после</p>`]);

    expect(textIn.script).toBe(body);
    // Разметка внутри скрипта — текст, а не теги.
    expect(tags.map((tag) => tag.name)).toEqual(['p', 'script', 'p']);
    expect((globalThis as Record<string, unknown>).__f3T002Executed).toBeUndefined();
  });

  it('F3 T002 (1) R-14: имена тегов и атрибутов — в нижнем регистре, значения — как есть', () => {
    const { tags } = parse([
      '<META PROPERTY="OG:Title" Content="Наушники X"><Script TYPE="application/ld+json">{}</SCRIPT>',
    ]);

    expect(tags).toEqual([
      { name: 'meta', attribs: { property: 'OG:Title', content: 'Наушники X' } },
      { name: 'script', attribs: { type: 'application/ld+json' } },
    ]);
  });

  it('F3 T002 (1) R-14: тег и сущность, разорванные между вызовами write, разбираются как целые', () => {
    const { tags, textIn } = parse([
      '<me',
      'ta property="og:ti',
      'tle" content="A &am',
      // `&#x410;` — кириллическая «А», разорвана внутри числовой сущности.
      'p; B &#x41',
      '0;"><p>C &am',
      'p; D</p>',
    ]);

    expect(tags).toEqual([
      { name: 'meta', attribs: { property: 'og:title', content: 'A & B А' } },
      { name: 'p', attribs: {} },
    ]);
    expect(textIn.p).toBe('C & D');
  });

  it('F3 T002 (1) R-14: незакрытые теги не ломают разбор', () => {
    const { tags, textIn } = parse([
      '<html><head><div><p><meta property="og:title" content="Первый"><span><b>',
      '<meta property="og:image" content="https://img.test/a.png">',
      '<script type="application/ld+json">{"@type":"Product"}',
    ]);

    expect(tags.filter((tag) => tag.name === 'meta').map((tag) => tag.attribs)).toEqual([
      { property: 'og:title', content: 'Первый' },
      { property: 'og:image', content: 'https://img.test/a.png' },
    ]);
    expect(textIn.script).toBe('{"@type":"Product"}');
  });

  it('F3 T002 (1) L-5: decodeEntities: false оставляет &amp;lt; как есть; второй проход не создаёт тегов', () => {
    // Первый проход (по умолчанию) декодирует один уровень сущностей.
    const first = parse(['<p>&amp;lt;b&amp;gt;x&amp;lt;/b&amp;gt;</p>']).text.join('');
    expect(first).toBe('&lt;b&gt;x&lt;/b&gt;');

    // Второй проход R-15 — без декодирования сущностей: тегов нет, текст не меняется.
    const second = parse([first], { decodeEntities: false });
    expect(second.tags).toEqual([]);
    expect(second.text.join('')).toBe('&lt;b&gt;x&lt;/b&gt;');

    const raw = parse(['&amp;lt;'], { decodeEntities: false });
    expect(raw.text.join('')).toBe('&amp;lt;');
  });
});

// ---------------------------------------------------------------------------------------------
// (2) html-encoding-sniffer — R-13
// ---------------------------------------------------------------------------------------------

const UTF8_BOM = [0xef, 0xbb, 0xbf];
// «Привет» в windows-1251.
const PRIVET_CP1251 = [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2];

const ascii = (text: string): number[] => [...Buffer.from(text, 'latin1')];
const bytes = (...parts: number[][]): Uint8Array => Uint8Array.from(parts.flat());

describe('F3 T002 (2) html-encoding-sniffer: алгоритм HTML Standard (R-13)', () => {
  let sniff: Awaited<ReturnType<typeof loadSniffer>>;

  beforeAll(async () => {
    sniff = await loadSniffer();
  });

  it('F3 T002 (2) R-13: BOM важнее charset из Content-Type', () => {
    const page = bytes(UTF8_BOM, ascii('<meta charset="windows-1251"><p>x</p>'));

    expect(
      sniff(page, { transportLayerEncodingLabel: 'windows-1251', defaultEncoding: 'UTF-8' }),
    ).toBe('UTF-8');
  });

  it('F3 T002 (2) R-13: charset из Content-Type важнее <meta>', () => {
    const page = bytes(ascii('<meta charset="windows-1251"><p>x</p>'));

    expect(sniff(page, { transportLayerEncodingLabel: 'utf-8', defaultEncoding: 'UTF-8' })).toBe(
      'UTF-8',
    );
    expect(sniff(page, { transportLayerEncodingLabel: 'koi8-r', defaultEncoding: 'UTF-8' })).toBe(
      'KOI8-R',
    );
  });

  it('F3 T002 (2) R-13: <meta charset> и <meta http-equiv="Content-Type"> в первых 1024 байтах находятся', () => {
    const padding = ascii(`<!--${' '.repeat(900)}-->`);
    const metaCharset = bytes(padding, ascii('<meta charset="windows-1251">'));
    const httpEquiv = bytes(
      padding,
      ascii('<meta http-equiv="Content-Type" content="text/html; charset=windows-1251">'),
    );

    expect(metaCharset.length).toBeLessThan(1024);
    expect(sniff(metaCharset, { defaultEncoding: 'UTF-8' })).toBe('windows-1251');
    expect(sniff(httpEquiv, { defaultEncoding: 'UTF-8' })).toBe('windows-1251');
  });

  it('F3 T002 (2) R-13: <meta charset> после первых 1024 байт не учитывается — умолчание', () => {
    const late = bytes(ascii(`<!--${' '.repeat(1100)}-->`), ascii('<meta charset="windows-1251">'));

    expect(sniff(late, { defaultEncoding: 'UTF-8' })).toBe('UTF-8');
  });

  it("F3 T002 (2) R-13: без объявления — defaultEncoding 'UTF-8'; умолчание библиотеки — windows-1252", () => {
    const page = bytes(ascii('<p>no charset</p>'));

    expect(sniff(page, { defaultEncoding: 'UTF-8' })).toBe('UTF-8');
    // Поэтому разбор задаёт defaultEncoding явно.
    expect(sniff(page)).toBe('windows-1252');
  });

  it('F3 T002 (2) R-13: имя windows-1251 принимает TextDecoder Node и декодирует кириллицу, в том числе потоком', () => {
    const page = bytes(ascii('<meta charset="windows-1251"><p>'), PRIVET_CP1251, ascii('</p>'));
    const encoding = sniff(page, { defaultEncoding: 'UTF-8' });

    expect(new TextDecoder(encoding).decode(page)).toBe(
      '<meta charset="windows-1251"><p>Привет</p>',
    );

    const decoder = new TextDecoder(encoding);
    const streamed =
      decoder.decode(Uint8Array.from(PRIVET_CP1251.slice(0, 3)), { stream: true }) +
      decoder.decode(Uint8Array.from(PRIVET_CP1251.slice(3)), { stream: true }) +
      decoder.decode();
    expect(streamed).toBe('Привет');
  });
});

// ---------------------------------------------------------------------------------------------
// (3) Node 26 — R-6, R-7, R-8, R-10, R-16
// ---------------------------------------------------------------------------------------------

type LookupCall = { hostname: string; options: dns.LookupOptions };

type LocalServer = {
  port: number;
  requests: string[];
  close: () => Promise<void>;
};

async function startServer(handler: http.RequestListener): Promise<LocalServer> {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url ?? '');
    handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    port: (server.address() as AddressInfo).port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function getBody(options: http.RequestOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = http.request(options, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => resolve(body));
    });
    request.on('error', reject);
    request.end();
  });
}

describe('F3 T002 (3) Node: net.BlockList, WHATWG URL, http.request, прокси, zlib, домен (R-6…R-10, R-16)', () => {
  it('F3 T002 (3) R-7: BlockList с 127.0.0.0/8 — IPv4 внутри IPv6 (::ffff:7f00:1) проверяется по правилам IPv4, NAT64 (64:ff9b::7f00:1) — нет', () => {
    const blockList = new BlockList();
    blockList.addSubnet('127.0.0.0', 8, 'ipv4');

    expect(blockList.check('127.0.0.1', 'ipv4')).toBe(true);
    expect(blockList.check('::ffff:7f00:1', 'ipv6')).toBe(true);
    expect(blockList.check('64:ff9b::7f00:1', 'ipv6')).toBe(false);
  });

  it.each([
    ['0x7f.1', '127.0.0.1'],
    ['2130706433', '127.0.0.1'],
    ['127.1', '127.0.0.1'],
    ['[::ffff:127.0.0.1]', '[::ffff:7f00:1]'],
  ])('F3 T002 (3) R-6: new URL() приводит хост %s к %s', (host, hostname) => {
    expect(new URL(`http://${host}/`).hostname).toBe(hostname);
  });

  it('F3 T002 (3) R-6: зону IPv6 (%25eth0) WHATWG URL отклоняет', () => {
    expect(URL.canParse('http://[fe80::1%25eth0]/')).toBe(false);
    expect(() => new URL('http://[fe80::1%25eth0]/')).toThrow(TypeError);
  });

  describe('R-8: http.request и функция lookup', () => {
    let server: LocalServer;

    beforeAll(async () => {
      server = await startServer((_request, response) => response.end('ok'));
    });

    afterAll(() => server.close());

    function recordingLookup(calls: LookupCall[]) {
      return (
        hostname: string,
        options: dns.LookupOptions,
        callback: (
          error: NodeJS.ErrnoException | null,
          address: string | dns.LookupAddress[],
          family?: number,
        ) => void,
      ) => {
        calls.push({ hostname, options });
        if (options.all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
        else callback(null, '127.0.0.1', 4);
      };
    }

    it('F3 T002 (3) R-8: для имени http.request вызывает lookup один раз с { all: true }', async () => {
      const calls: LookupCall[] = [];

      const body = await getBody({
        host: 'shop.test',
        port: server.port,
        path: '/item',
        agent: new http.Agent({ keepAlive: false }),
        lookup: recordingLookup(calls),
      });

      expect(body).toBe('ok');
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ hostname: 'shop.test', options: { all: true } });
    });

    it('F3 T002 (3) R-8: для адреса IP в ссылке lookup не вызывается', async () => {
      const calls: LookupCall[] = [];

      const body = await getBody({
        host: '127.0.0.1',
        port: server.port,
        path: '/item',
        agent: new http.Agent({ keepAlive: false }),
        lookup: recordingLookup(calls),
      });

      expect(body).toBe('ok');
      expect(calls).toEqual([]);
    });
  });

  it('F3 T002 (3) R-8: при NODE_USE_ENV_PROXY=1 и HTTP_PROXY глобальный агент идёт через прокси, собственный без keepAlive — нет', async () => {
    const proxy = await startServer((_request, response) => response.end('via-proxy'));
    const target = await startServer((_request, response) => response.end('direct'));

    // Переменные прокси читаются при старте процесса — проверка в дочернем процессе.
    const script = `
      import http from 'node:http';
      const get = (agent) => new Promise((resolve, reject) => {
        http.get('http://127.0.0.1:${target.port}/page', { agent }, (response) => {
          let body = '';
          response.on('data', (chunk) => (body += chunk));
          response.on('end', () => resolve(body));
        }).on('error', reject);
      });
      const global = await get(undefined);
      const own = await get(new http.Agent({ keepAlive: false }));
      console.log(JSON.stringify({ global, own }));
    `;
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_USE_ENV_PROXY: '1' };
    for (const name of ['NO_PROXY', 'no_proxy', 'HTTPS_PROXY', 'https_proxy', 'http_proxy']) {
      delete env[name];
    }
    env.HTTP_PROXY = `http://127.0.0.1:${proxy.port}`;

    try {
      const output = await new Promise<string>((resolve, reject) => {
        execFile(
          process.execPath,
          ['--input-type=module', '-e', script],
          { env, timeout: 20_000 },
          (error, stdout, stderr) =>
            error
              ? reject(
                  new Error(`дочерний процесс завершился с ошибкой: ${stderr}`, { cause: error }),
                )
              : resolve(stdout),
        );
      });

      // Контроль: прокси из окружения действует — глобальный агент пошёл через него.
      expect(JSON.parse(output.trim())).toEqual({ global: 'via-proxy', own: 'direct' });
      expect(proxy.requests).toEqual([`http://127.0.0.1:${target.port}/page`]);
      expect(target.requests).toEqual(['/page']);
    } finally {
      await proxy.close();
      await target.close();
    }
  });

  it('F3 T002 (3) R-10, M-2: pipeline с gunzip прерывается на пределе байт после распаковки; ошибка — отказ pipeline, не исключение', async () => {
    const LIMIT = 2_097_152;
    // 8 МБ нулей сжимаются в несколько килобайт: сжатое тело < 2 МБ, распакованное > 2 МБ.
    const compressed = gzipSync(Buffer.alloc(8 * 1024 * 1024));
    expect(compressed.length).toBeLessThan(LIMIT);

    let counted = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        counted += chunk.length;
        if (counted > LIMIT) callback(Object.assign(new Error('too_large'), { code: 'TOO_LARGE' }));
        else callback(null, chunk);
      },
    });
    const gunzip = createGunzip();
    let delivered = 0;
    const sink = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        delivered += chunk.length;
        callback();
      },
    });

    await expect(
      pipeline(Readable.from([compressed]), gunzip, counter, sink),
    ).rejects.toMatchObject({
      code: 'TOO_LARGE',
    });
    expect(delivered).toBeLessThanOrEqual(LIMIT);
    expect(counted).toBeLessThan(8 * 1024 * 1024);
    expect(gunzip.destroyed).toBe(true);
  });

  it('F3 T002 (3) R-10, M-2: битый gzip и отмена сигналом — отказ pipeline', async () => {
    const broken = Buffer.concat([
      gzipSync(Buffer.from('x'.repeat(1000))).subarray(0, 20),
      Buffer.from('garbage'),
    ]);
    await expect(
      pipeline(
        Readable.from([broken]),
        createGunzip(),
        new Writable({ write: (_c, _e, cb) => cb() }),
      ),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^Z_/) as unknown });

    const controller = new AbortController();
    const endless = new Readable({ read() {} });
    const done = pipeline(endless, createGunzip(), new Writable({ write: (_c, _e, cb) => cb() }), {
      signal: controller.signal,
    });
    endless.push(gzipSync(Buffer.from('x')).subarray(0, 10));
    controller.abort();
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
  });

  it("F3 T002 (3) R-16: url.domainToUnicode('xn--80aswg.xn--p1ai') → сайт.рф", () => {
    expect(domainToUnicode('xn--80aswg.xn--p1ai')).toBe('сайт.рф');
  });
});

// ---------------------------------------------------------------------------------------------
// (4) H-1: c-ares Resolver — R-8
// ---------------------------------------------------------------------------------------------

describe('F3 T002 (4) H-1: dns.promises.Resolver с неотвечающим DNS-сервером (R-8)', () => {
  let socket: dgram.Socket;
  let packets = 0;
  let dnsServer: string;

  beforeAll(async () => {
    // DNS-сервер, который принимает запросы и не отвечает.
    socket = dgram.createSocket('udp4');
    socket.on('message', () => {
      packets += 1;
    });
    await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
    dnsServer = `127.0.0.1:${socket.address().port}`;
  });

  afterAll(() => new Promise<void>((resolve) => socket.close(() => resolve())));

  function hangingResolver(): dns.promises.Resolver {
    // Срок c-ares заведомо больше теста: запрос завершает только cancel().
    const resolver = new dns.promises.Resolver({ timeout: 60_000, tries: 1 });
    resolver.setServers([dnsServer]);
    return resolver;
  }

  it('F3 T002 (4) H-1: висящие запросы не задерживают crypto.scrypt; resolver.cancel() прерывает их с ECANCELLED', async () => {
    const resolver = hangingResolver();
    const packetsBefore = packets;
    let settled = 0;
    // Больше запросов, чем потоков пула libuv (4): c-ares пул не занимает.
    const queries = Array.from({ length: 8 }, (_, index) =>
      (index % 2 === 0
        ? resolver.resolve4(`shop-${index}.test`)
        : resolver.resolve6(`shop-${index}.test`)
      ).then(
        () => {
          settled += 1;
          return 'resolved';
        },
        (error: NodeJS.ErrnoException) => {
          settled += 1;
          return error.code;
        },
      ),
    );

    const scryptStarted = Date.now();
    await new Promise<void>((resolve, reject) => {
      scrypt('fake-password-t002', 'fake-salt-t002', 64, { N: 16_384 }, (error) =>
        error ? reject(error) : resolve(),
      );
    });
    const scryptMs = Date.now() - scryptStarted;

    // scrypt завершился, пока все DNS-запросы висят.
    expect(settled).toBe(0);
    expect(scryptMs).toBeLessThan(2_000);
    // Запросы ушли на локальный сервер, а не в системный DNS.
    expect(packets - packetsBefore).toBeGreaterThanOrEqual(8);

    const cancelled = Date.now();
    resolver.cancel();
    await expect(Promise.all(queries)).resolves.toEqual(Array(8).fill('ECANCELLED'));
    expect(Date.now() - cancelled).toBeLessThan(1_000);
  });
});
