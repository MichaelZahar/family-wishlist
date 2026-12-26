import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP, isIPv6, type LookupFunction } from 'node:net';
import { type Duplex, Transform, type TransformCallback, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

import { checkAddresses, checkUrl, isAllowedAddress, stripBrackets } from './address-policy.js';

// F3: SSRF-клиент — единственный модуль, который загружает внешние страницы (конституция V;
// specs/004-link-parsing/research.md, R-8…R-12, R-20; находки H-1, M-2, M-4, M-6, L-4).
// Встроенные `node:http`/`node:https`, собственный агент без `keepAlive`; глобальный агент и
// `fetch` не используются: они идут через прокси из env (R-8).

export type FetchFailureReason =
  | 'invalid_url'
  | 'blocked_scheme_port'
  | 'credentials'
  | 'blocked_host'
  | 'blocked_address'
  | 'dns_error'
  | 'connect_error'
  | 'tls_error'
  | 'timeout'
  | 'too_many_redirects'
  | 'bad_redirect'
  | 'http_status'
  | 'not_html'
  | 'bad_encoding'
  | 'too_large'
  | 'internal';

export type ResolveHost = (hostname: string, signal: AbortSignal) => Promise<string[]>;

export interface SafeFetchOptions {
  allowLoopback: boolean;
  resolveHost?: ResolveHost;
  acceptLanguage?: string | undefined;
  /**
   * Адрес каждого перехода до его проверки (R-20: `host` записи `link_parse`, в т. ч. при сбое).
   * Вызывается только для разобранного адреса; результат `safeFetch` не меняет.
   *
   * Аргумент — полный URL перехода: путь, query, фрагмент и, возможно, учётные данные
   * (вызов идёт до `checkUrl`). Журналировать его или передавать в Sentry ЗАПРЕЩЕНО
   * (FR-044, C14): брать только имя хоста по правилам R-20 (`hostOf` в
   * `modules/link-parse/parse.ts`).
   */
  onTarget?: (url: URL) => void;
  /** Имя перехода разрешено, все его адреса внешние (FR-051): вызов до соединения. */
  onVerified?: () => void;
}

export type SafeFetchResult =
  | { ok: true; url: URL; redirects: number; contentType: string; body: Buffer }
  // `status` — код ответа сайта; есть только у отказа по коду вне 2xx и 3xx (R-20).
  | { ok: false; reason: FetchFailureReason; redirects: number; status?: number };

// R-10: один срок на DNS, соединение, TLS, редиректы и тело.
const DEADLINE_MS = 5_000;
// R-9, FR-032.
const MAX_REDIRECTS = 3;
// R-10, FR-034: предел тела после распаковки и сырых байт до неё.
const BODY_LIMIT = 2_097_152;
// L-4: предел заголовков ответа.
const MAX_HEADER_SIZE = 16_384;

// R-11.
const USER_AGENT = 'Mozilla/5.0 (compatible; FamilyWishlistBot/1.0)';
const ACCEPT = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1';
const ACCEPT_ENCODING = 'gzip, deflate, br';
const ACCEPT_LANGUAGE_MAX = 256;
const LANGUAGE_RANGE = String.raw`(?:\*|[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*)(?:\s*;\s*q\s*=\s*(?:0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?))?`;
const ACCEPT_LANGUAGE = new RegExp(`^\\s*${LANGUAGE_RANGE}(?:\\s*,\\s*${LANGUAGE_RANGE})*\\s*$`);

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const CONNECT_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EHOSTDOWN',
  'ENETDOWN',
  'ETIMEDOUT',
  'EPIPE',
  'EADDRNOTAVAIL',
  'ERR_STREAM_PREMATURE_CLOSE',
]);
const TLS_CODE = /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_|HOSTNAME|ALTNAME/;

type Failure = Extract<SafeFetchResult, { ok: false }>;

class BodyTooLargeError extends Error {
  override name = 'BodyTooLargeError';
}

class BlockedConnectionError extends Error {
  override name = 'BlockedConnectionError';
}

const errorCode = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : '';

/**
 * DNS через c-ares (H-1): вне пула потоков libuv, отменяется `resolver.cancel()` по сигналу.
 * `servers` — для тестов; по умолчанию серверы системы.
 */
export function createResolveHost(options: { servers?: readonly string[] } = {}): ResolveHost {
  return async (hostname, signal) => {
    signal.throwIfAborted();
    const resolver = new dns.promises.Resolver({ timeout: DEADLINE_MS, tries: 1 });
    if (options.servers !== undefined) resolver.setServers([...options.servers]);

    const cancel = () => resolver.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const answers = await Promise.allSettled([
        resolver.resolve4(hostname),
        resolver.resolve6(hostname),
      ]);
      // Отмена по сроку — отказ, даже если одно семейство успело ответить.
      signal.throwIfAborted();
      // Сбой или пустой ответ одного семейства — не отказ, если другое дало адреса (R-8, шаг 2).
      const addresses = answers.flatMap((answer) =>
        answer.status === 'fulfilled' ? answer.value : [],
      );
      if (addresses.length === 0) {
        const rejected = answers.find((answer) => answer.status === 'rejected');
        throw rejected?.reason ?? new Error('no addresses');
      }
      return addresses;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  };
}

/** `lookup` без DNS: отдаёт проверенный список; поддерживает `all: true` (`autoSelectFamily`). */
export function createLookup(addresses: readonly string[]): LookupFunction {
  const entries = addresses.map((address) => ({ address, family: isIPv6(address) ? 6 : 4 }));

  return (_hostname, options, callback) => {
    const family = options.family === 4 || options.family === 6 ? options.family : undefined;
    const matching = family === undefined ? entries : entries.filter((e) => e.family === family);
    process.nextTick(() => {
      const first = matching[0];
      if (first === undefined) {
        callback(Object.assign(new Error('no verified address'), { code: 'ENOTFOUND' }), '');
      } else if (options.all === true) {
        callback(null, matching);
      } else {
        callback(null, first.address, first.family);
      }
    });
  };
}

/**
 * Агент без `keepAlive`. `createConnection` до открытия сокета проверяет, что `lookup` — функция
 * этого перехода, а адрес IP в `host` разрешён по R-7 (M-6). Нарушение — исключение: ни TCP,
 * ни TLS ClientHello не уходят.
 */
export function createSafeAgent(
  protocol: 'http:' | 'https:',
  options: { lookup: LookupFunction; allowLoopback: boolean },
): http.Agent {
  const { lookup, allowLoopback } = options;

  const guard = (connection: http.ClientRequestArgs): void => {
    if (typeof connection.lookup !== 'function' || connection.lookup !== lookup) {
      throw new BlockedConnectionError('connection without verified lookup');
    }
    if (connection.socketPath !== undefined) {
      throw new BlockedConnectionError('socket path is not allowed');
    }
    const host = stripBrackets(connection.host ?? connection.hostname ?? '');
    if (host === '' || (isIP(host) !== 0 && !isAllowedAddress(host, { allowLoopback }))) {
      throw new BlockedConnectionError('connection to a blocked address');
    }
  };

  if (protocol === 'https:') {
    return new (class SafeHttpsAgent extends https.Agent {
      override createConnection(
        connection: http.ClientRequestArgs,
        callback?: (err: Error | null, stream: Duplex) => void,
      ) {
        guard(connection);
        return super.createConnection(connection, callback);
      }
    })({ keepAlive: false, lookup });
  }

  return new (class SafeHttpAgent extends http.Agent {
    override createConnection(
      connection: http.ClientRequestArgs,
      callback?: (err: Error | null, stream: Duplex) => void,
    ) {
      guard(connection);
      return super.createConnection(connection, callback);
    }
  })({ keepAlive: false, lookup });
}

function requestHeaders(acceptLanguage: string | undefined): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = {
    'User-Agent': USER_AGENT,
    Accept: ACCEPT,
    'Accept-Encoding': ACCEPT_ENCODING,
  };
  if (
    acceptLanguage !== undefined &&
    acceptLanguage.length <= ACCEPT_LANGUAGE_MAX &&
    ACCEPT_LANGUAGE.test(acceptLanguage)
  ) {
    headers['Accept-Language'] = acceptLanguage;
  }
  return headers;
}

function decoderFor(encoding: string | undefined): Transform | null | undefined {
  const value = (encoding ?? '').trim().toLowerCase();
  switch (value) {
    case '':
    case 'identity':
      return null;
    case 'gzip':
    case 'x-gzip':
      return zlib.createGunzip();
    case 'deflate':
      return zlib.createInflate();
    case 'br':
      return zlib.createBrotliDecompress();
    default:
      // Иная кодировка или цепочка (`gzip, br`) — сбой (R-10).
      return undefined;
  }
}

function isHtml(contentType: string): boolean {
  return contentType.split(';')[0]?.trim().toLowerCase() === 'text/html';
}

// Счётчик сырых байт до распаковки (R-10).
function rawCounter(): Transform {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback: TransformCallback) {
      total += chunk.length;
      if (total > BODY_LIMIT) callback(new BodyTooLargeError());
      else callback(null, chunk);
    },
  });
}

function collector(chunks: Buffer[]): Writable {
  let total = 0;
  return new Writable({
    write(chunk: Buffer, _encoding, callback) {
      total += chunk.length;
      if (total > BODY_LIMIT) {
        callback(new BodyTooLargeError());
        return;
      }
      chunks.push(chunk);
      callback();
    },
  });
}

type Hop =
  | { kind: 'page'; contentType: string; body: Buffer }
  | { kind: 'redirect'; location: string }
  | { kind: 'fail'; reason: FetchFailureReason; status?: number };

// Ошибка Node сводится к причине R-20; текст ошибки наружу не выходит (M-4).
// Ошибка в потоке-декодере — `bad_encoding` по стадии, а не по коду: коды brotli в Node
// (`ERR__ERROR_FORMAT_*`) не похожи на коды zlib (M-1). Шаблон по коду — запасной.
function errorReason(
  error: unknown,
  signal: AbortSignal,
  decoder?: Transform | null,
): FetchFailureReason {
  if (signal.aborted) return 'timeout';
  if (error instanceof BodyTooLargeError) return 'too_large';
  if (decoder?.errored) return 'bad_encoding';
  if (error instanceof BlockedConnectionError) return 'internal';
  const code = errorCode(error);
  if (
    code.startsWith('Z_') ||
    code.startsWith('ERR__ERROR_') ||
    code.includes('ZLIB') ||
    code.includes('BROTLI')
  ) {
    return 'bad_encoding';
  }
  if (code.startsWith('HPE_')) return 'http_status';
  if (CONNECT_CODES.has(code)) return 'connect_error';
  if (TLS_CODE.test(code)) return 'tls_error';
  return 'internal';
}

function requestHop(
  url: URL,
  addresses: readonly string[],
  options: SafeFetchOptions,
  signal: AbortSignal,
): Promise<Hop> {
  const lookup = createLookup(addresses);
  const protocol = url.protocol === 'https:' ? 'https:' : 'http:';
  const agent = createSafeAgent(protocol, { lookup, allowLoopback: options.allowLoopback });

  return new Promise<Hop>((resolve) => {
    let settled = false;
    let blockedPeer = false;
    const finish = (hop: Hop) => {
      if (settled) return;
      settled = true;
      agent.destroy();
      resolve(hop);
    };

    let request: http.ClientRequest;
    try {
      request = (protocol === 'https:' ? https : http).request(url, {
        method: 'GET',
        agent,
        lookup,
        signal,
        headers: requestHeaders(options.acceptLanguage),
        rejectUnauthorized: true,
        insecureHTTPParser: false,
        maxHeaderSize: MAX_HEADER_SIZE,
      });
    } catch (error) {
      finish({ kind: 'fail', reason: errorReason(error, signal) });
      return;
    }

    // Ошибки запроса и сокета: соединение, TLS, разборщик, отмена по сроку.
    request.on('error', (error) => {
      finish({ kind: 'fail', reason: blockedPeer ? 'internal' : errorReason(error, signal) });
    });

    // Обнаружение (R-8, шаг 6): адрес соединения вне R-7 — ошибка в шагах до соединения.
    request.on('socket', (socket) => {
      const check = () => {
        const remote = socket.remoteAddress;
        if (remote === undefined || !isAllowedAddress(remote, options)) {
          blockedPeer = true;
          finish({ kind: 'fail', reason: 'internal' });
          request.destroy();
        }
      };
      if (socket.connecting) socket.once('connect', check);
      else check();
    });

    request.on('response', (response) => {
      if (settled) {
        response.destroy();
        return;
      }
      const status = response.statusCode ?? 0;
      const location = response.headers.location;

      if (REDIRECT_CODES.has(status) && location !== undefined && location !== '') {
        // Тело редиректа не читается (R-9).
        response.destroy();
        finish({ kind: 'redirect', location });
        return;
      }
      if (status >= 300 && status < 400) {
        response.destroy();
        finish({ kind: 'fail', reason: 'bad_redirect' });
        return;
      }
      if (status < 200 || status >= 300) {
        response.destroy();
        finish({ kind: 'fail', reason: 'http_status', status });
        return;
      }

      const contentType = response.headers['content-type'] ?? '';
      if (!isHtml(contentType)) {
        // Тело не читается (FR-035).
        response.destroy();
        finish({ kind: 'fail', reason: 'not_html' });
        return;
      }
      const decoder = decoderFor(response.headers['content-encoding']);
      if (decoder === undefined) {
        response.destroy();
        finish({ kind: 'fail', reason: 'bad_encoding' });
        return;
      }

      // Цепочка только через `pipeline` с общим сигналом: ошибка любого потока — отказ
      // `pipeline`, а не `uncaughtException` (M-2).
      const chunks: Buffer[] = [];
      const stages = decoder === null ? [rawCounter()] : [rawCounter(), decoder];
      pipeline([response, ...stages, collector(chunks)], { signal }).then(
        () => finish({ kind: 'page', contentType, body: Buffer.concat(chunks) }),
        (error: unknown) => finish({ kind: 'fail', reason: errorReason(error, signal, decoder) }),
      );
    });

    request.end();
  });
}

// DNS-ответ, который пришёл после срока, не используется (L-4).
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('deadline'));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    promise.finally(() => signal.removeEventListener('abort', onAbort)).then(resolve, reject);
  });
}

async function addressesFor(
  url: URL,
  resolveHost: ResolveHost,
  signal: AbortSignal,
): Promise<string[] | FetchFailureReason> {
  const host = stripBrackets(url.hostname);
  // Адрес в ссылке — без DNS-запроса (R-8, шаг 2).
  if (isIP(host) !== 0) return [host];

  try {
    const addresses = await untilAborted(resolveHost(url.hostname, signal), signal);
    if (signal.aborted) return 'timeout';
    return addresses.length === 0 ? 'dns_error' : addresses;
  } catch (error) {
    return signal.aborted || errorCode(error) === 'ETIMEOUT' ? 'timeout' : 'dns_error';
  }
}

async function run(
  url: string,
  options: SafeFetchOptions,
  signal: AbortSignal,
  progress: { redirects: number },
): Promise<SafeFetchResult> {
  const policy = { allowLoopback: options.allowLoopback };
  const resolveHost = options.resolveHost ?? createResolveHost();
  const fail = (reason: FetchFailureReason): Failure => ({
    ok: false,
    reason,
    redirects: progress.redirects,
  });

  let target: string | URL = url;
  for (;;) {
    const parsed = typeof target === 'string' ? URL.parse(target) : target;
    if (parsed !== null) options.onTarget?.(parsed);
    const checked = checkUrl(target, policy);
    if (!checked.ok) {
      const redirected = progress.redirects > 0;
      const schemeOrSyntax =
        checked.reason === 'invalid_url' || checked.reason === 'blocked_scheme_port';
      return fail(redirected && schemeOrSyntax ? 'bad_redirect' : checked.reason);
    }
    const current = checked.url;

    const addresses = await addressesFor(current, resolveHost, signal);
    if (typeof addresses === 'string') return fail(addresses);
    // L-4: ответ DNS после срока — сбой без соединения.
    if (signal.aborted) return fail('timeout');

    const verified = checkAddresses(current, addresses, policy);
    if (!verified.ok) return fail(verified.reason);
    options.onVerified?.();

    const hop = await requestHop(current, addresses, options, signal);
    if (hop.kind === 'fail') {
      return { ...fail(hop.reason), ...(hop.status === undefined ? {} : { status: hop.status }) };
    }
    if (hop.kind === 'page') {
      return {
        ok: true,
        url: current,
        redirects: progress.redirects,
        contentType: hop.contentType,
        body: hop.body,
      };
    }

    if (progress.redirects >= MAX_REDIRECTS) return fail('too_many_redirects');
    let next: URL;
    try {
      next = new URL(hop.location, current);
    } catch {
      return fail('bad_redirect');
    }
    progress.redirects += 1;
    target = next;
  }
}

/**
 * Загрузка страницы по R-8…R-11. Не отклоняется: любой сбой — `{ ok: false, reason, redirects }`
 * с причиной R-20, без текста ошибок Node (M-4).
 */
export async function safeFetch(url: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
  const signal = AbortSignal.timeout(DEADLINE_MS);
  const progress = { redirects: 0 };
  try {
    return await run(url, options, signal, progress);
  } catch {
    return {
      ok: false,
      reason: signal.aborted ? 'timeout' : 'internal',
      redirects: progress.redirects,
    };
  }
}
