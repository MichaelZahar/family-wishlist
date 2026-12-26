import { isIP } from 'node:net';

import { type LinkParseResult, linkParseResultSchema } from '@family-wishlist/shared';

import { errorCode, errorName } from '../../auth/logger.js';
import { stripBrackets } from '../../outbound/address-policy.js';
import {
  type FetchFailureReason,
  type ResolveHost,
  safeFetch,
  type SafeFetchOptions,
} from '../../outbound/safe-fetch.js';
import type { AssistRecord, LinkAssist } from './assist.js';
import { decodeHtml } from './charset.js';
import { extract } from './extract.js';
import { type ParsedFields, sanitize } from './sanitize.js';

// F3: разбор ссылки (specs/004-link-parsing/research.md, R-3, R-4; spec.md FR-026, FR-027,
// FR-045; находки H-1, L-6, M-4). safeFetch → кодировка → извлечение → санитизация → исход.
// Не нашлось название, картинка или цена — недостающее ищет Claude (FR-050, ADR-020).
// Сбой любой причины — ровно `{ status: "failed" }`; причина — только для журнала (US5).
// Ошибки в логгер не передаются (M-4): запись `link_parse` (R-20) — только тип и код ошибки.

/** Предел одновременных разборов в процессе (FR-045, R-3). */
export const LINK_PARSE_MAX_CONCURRENT = 16;

export type ParseFailureReason = FetchFailureReason | 'no_metadata' | 'busy' | 'internal';

// Сбои, после которых страницу стоит прочитать через Claude: сайт не ответил нам или ответил не
// так. Запрещённые адреса, порты и учётные данные из ссылки сервису не передаются (FR-051).
const ASSISTED_FAILURES: ReadonlySet<ParseFailureReason> = new Set([
  'connect_error',
  'tls_error',
  'timeout',
  'too_many_redirects',
  'http_status',
  'bad_encoding',
  'too_large',
]);

/** Логгер записи `link_parse`: `request.log` роута (R-20, N-OBS-01 — `reqId`). */
export interface ParseLogger {
  info(record: LinkParseRecord, message: string): void;
  error(record: LinkParseRecord, message: string): void;
}

export interface ParseLinkOptions {
  allowLoopback: boolean;
  resolveHost?: ResolveHost;
  acceptLanguage?: string | undefined;
  log?: ParseLogger;
  /** Запасной разбор и пользователь, на которого считается предел; не задан — выключен. */
  assist?: { service: LinkAssist; userId: string } | undefined;
}

/** Запись журнала разбора (R-20). Адреса, пути, текста ошибок и значений страницы нет (FR-044). */
export interface LinkParseRecord {
  event: 'link_parse';
  outcome: LinkParseResult['status'];
  reason?: ParseFailureReason;
  found: { title: boolean; price: boolean; image: boolean; siteName: boolean };
  host?: string;
  redirects: number;
  // Код ответа сайта при отказе по коду; есть и тогда, когда поля нашёл Claude.
  httpStatus?: number;
  durationMs: number;
  // Есть только у попыток, дошедших до запасного разбора (FR-055).
  assist?: AssistRecord;
  error?: { type?: string; code?: string };
}

// Сведения попытки для записи; заполняются по ходу разбора.
interface Trace {
  host: string | undefined;
  redirects: number;
  httpStatus: number | undefined;
  siteName: boolean;
  // Адрес страницы проверен и внешний: без этого ссылка Claude не передаётся (FR-051).
  verified: boolean;
  assist: AssistRecord | undefined;
  error: LinkParseRecord['error'];
}

const LOG_MESSAGE = 'link parse';

export interface ParseLinkOutcome {
  result: LinkParseResult;
  reason: ParseFailureReason | null;
}

const failed = (reason: ParseFailureReason): ParseLinkOutcome => ({
  result: { status: 'failed' },
  reason,
});

let active = 0;

const MAX_HOST_LENGTH = 253;

// Имя хоста без порта (R-20). Только `http:`/`https:`: непрозрачный хост иной схемы хранит
// percent-кодирование и может нести email (N1, R3). Длиннее 253 — не имя DNS, не пишется.
// IPv6-адрес не пишется: двоеточия неотличимы от порта в записи.
function hostOf(url: URL): string | undefined {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const host = stripBrackets(url.hostname);
  if (host === '' || host.length > MAX_HOST_LENGTH) return undefined;
  return isIP(host) === 6 ? undefined : host;
}

// C20, M-4: из ошибки — только тип и код; текст и перечислимые свойства не читаются.
function errorFields(error: unknown): LinkParseRecord['error'] {
  if (!(error instanceof Error)) return undefined;
  const type = errorName(error);
  const code = errorCode(error);
  if (type === undefined && code === undefined) return undefined;
  return { ...(type === undefined ? {} : { type }), ...(code === undefined ? {} : { code }) };
}

function writeRecord(
  log: ParseLogger | undefined,
  outcome: ParseLinkOutcome,
  trace: Trace,
  startedAt: number,
): void {
  if (log === undefined) return;
  const { result, reason } = outcome;
  const found =
    result.status === 'failed'
      ? { title: false, price: false, image: false, siteName: false }
      : {
          title: result.title !== null,
          price: result.price !== null && result.currency !== null,
          image: result.imageUrl !== null,
          siteName: trace.siteName,
        };
  const record: LinkParseRecord = {
    event: 'link_parse',
    outcome: result.status,
    ...(result.status === 'failed' && reason !== null ? { reason } : {}),
    found,
    ...(trace.host === undefined ? {} : { host: trace.host }),
    redirects: trace.redirects,
    ...(trace.httpStatus === undefined ? {} : { httpStatus: trace.httpStatus }),
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    ...(trace.assist === undefined ? {} : { assist: trace.assist }),
    ...(trace.error === undefined ? {} : { error: trace.error }),
  };
  // R-4, R-8 шаг 6: причина `internal` — ошибка в коде или обнаружение, уровень `error`.
  if (reason === 'internal') log.error(record, LOG_MESSAGE);
  else log.info(record, LOG_MESSAGE);
}

// Недостающие поля — из ответа Claude; найденное на странице не меняется. Ответ проходит ту же
// санитизацию, что и метаданные страницы (FR-022…FR-025).
async function complete(
  fields: ParsedFields | null,
  url: URL,
  options: ParseLinkOptions,
  trace: Trace,
): Promise<ParsedFields | null> {
  if (options.assist === undefined || isIP(stripBrackets(url.hostname)) !== 0) return fields;
  if (fields !== null && fields.title !== null && fields.imageUrl !== null && fields.price !== null)
    return fields;

  const outcome = await options.assist.service.read(url, options.assist.userId);
  if (outcome === null) return fields;
  trace.assist = outcome.record;
  const { reading } = outcome;
  if (reading === null) return fields;

  const found = sanitize(
    {
      titles: reading.title === null ? [] : [reading.title],
      prices:
        reading.price === null || reading.currency === null
          ? []
          : [{ price: reading.price, currency: reading.currency }],
      images: reading.imageUrl === null ? [] : [reading.imageUrl],
      siteNames: [],
    },
    url,
  );
  if (fields === null) return found;

  const { price, currency } = fields.price === null ? found : fields;
  return {
    ...fields,
    title: fields.title ?? found.title,
    price,
    currency,
    imageUrl: fields.imageUrl ?? found.imageUrl,
  };
}

type PageOutcome =
  { fields: ParsedFields; url: URL } | { fields: null; reason: ParseFailureReason };

async function readPage(
  url: string,
  options: ParseLinkOptions,
  trace: Trace,
): Promise<PageOutcome> {
  const fetchOptions: SafeFetchOptions = {
    allowLoopback: options.allowLoopback,
    acceptLanguage: options.acceptLanguage,
    ...(options.resolveHost === undefined ? {} : { resolveHost: options.resolveHost }),
    onTarget: (target) => {
      trace.host = hostOf(target);
    },
    onVerified: () => {
      trace.verified = true;
    },
  };
  const page = await safeFetch(url, fetchOptions);
  trace.redirects = page.redirects;
  if (!page.ok) {
    trace.httpStatus = page.status;
    return { fields: null, reason: page.reason };
  }

  trace.host = hostOf(page.url);
  const fields = sanitize(extract(decodeHtml(page.body, page.contentType)), page.url);
  trace.siteName = fields.siteName !== null;
  return { fields, url: page.url };
}

async function run(
  url: string,
  page: PageOutcome,
  options: ParseLinkOptions,
  trace: Trace,
): Promise<ParseLinkOutcome> {
  const reason = page.fields === null ? page.reason : 'no_metadata';
  if (page.fields === null && !(trace.verified && ASSISTED_FAILURES.has(reason))) {
    return failed(reason);
  }

  // Редирект мог вести на запрещённый адрес, поэтому после сбоя передаётся исходная ссылка.
  const address = page.fields === null ? new URL(url) : page.url;
  const fields = await complete(page.fields, address, options, trace);

  const hasTitle = fields !== null && fields.title !== null;
  const hasImage = fields !== null && fields.imageUrl !== null;
  const hasPrice = fields !== null && fields.price !== null && fields.currency !== null;

  // R-4: магазин на исход не влияет.
  if (fields === null || (!hasTitle && !hasImage && !hasPrice)) {
    return failed(reason);
  }

  return {
    result: {
      status: hasTitle && hasImage ? 'success' : 'partial',
      title: fields.title,
      price: hasPrice ? fields.price : null,
      currency: hasPrice ? fields.currency : null,
      imageUrl: fields.imageUrl,
      store: fields.store,
    },
    reason: null,
  };
}

async function attempt(
  url: string,
  options: ParseLinkOptions,
  trace: Trace,
): Promise<ParseLinkOutcome> {
  // S-2: отказ `busy` — тоже попытка с записью; DNS и соединения нет.
  if (active >= LINK_PARSE_MAX_CONCURRENT) return failed('busy');

  try {
    active += 1;
    let page: PageOutcome;
    try {
      page = await readPage(url, options, trace);
    } finally {
      // Ожидание Claude место не занимает: у него свой предел (`ASSISTS_MAX_CONCURRENT`).
      active -= 1;
    }
    const outcome = await run(url, page, options, trace);
    // R-4, T053: ответ вне контракта — сбой разбора, не 500 сериализатора. Ошибка zod
    // не передаётся ни в лог, ни в reportError: в ней значения со страницы (R53-4, S-1, C14).
    if (!linkParseResultSchema.safeParse(outcome.result).success) return failed('internal');
    return outcome;
  } catch (error) {
    trace.error = errorFields(error);
    return failed('internal');
  }
}

/**
 * Разбор ссылки для W-6 и одна запись `link_parse` в `options.log` (R-20). Не отклоняется:
 * исключение → `failed`, причина `internal`. Сверх `LINK_PARSE_MAX_CONCURRENT` — сразу `failed`,
 * причина `busy`, без DNS и соединения.
 */
export async function parseLink(url: string, options: ParseLinkOptions): Promise<ParseLinkOutcome> {
  const startedAt = performance.now();
  const link = URL.parse(url);
  const trace: Trace = {
    host: link === null ? undefined : hostOf(link),
    redirects: 0,
    httpStatus: undefined,
    siteName: false,
    verified: false,
    assist: undefined,
    error: undefined,
  };
  const outcome = await attempt(url, options, trace);
  writeRecord(options.log, outcome, trace, startedAt);
  return outcome;
}
