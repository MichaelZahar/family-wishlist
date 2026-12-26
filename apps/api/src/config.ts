import { isIP } from 'node:net';

import { z } from 'zod';

export type Config = {
  databaseUrl: string;
  appUrl: string;
  betterAuthSecret: string;
  apiPort: number;
  apiHost: string;
  // `false` — прокси не доверяем; `true` — доверяем любому; строка — адреса и подсети через запятую.
  trustProxy: boolean | string;
  // Заголовок с адресом клиента за прокси Railway (R-7, D4); `undefined` — адрес по `trustProxy`.
  clientIpHeader: ClientIpHeader | undefined;
  // Каталог собранного web (ADR-002, «Последствия: деплой»); `undefined` — статика выключена.
  webDistDir: string | undefined;
  // DSN Sentry web: его origin добавляется в CSP `connect-src` (N-SEC-12).
  sentryWebDsn: string | undefined;
  // `NODE_ENV=production` в переданном окружении: включает ограничения R-7 (TRUST_PROXY, APP_URL).
  isProduction: boolean;
  // Обход блокировки loopback для разбора ссылок: разрешён ровно `127.0.0.1` (F3, R-12).
  // Только локальные e2e; в production — ошибка конфигурации.
  linkParseAllowLoopback: boolean;
  // Отправка писем (F10, ADR-014); `undefined` — выключена.
  mail: { apiKey: string; from: string } | undefined;
  // Вход через Google (F13, ADR-016); `undefined` — выключен.
  google: { clientId: string; clientSecret: string } | undefined;
  // Запасной разбор ссылок через Claude (F3, ADR-020); `undefined` — выключен.
  anthropicApiKey: string | undefined;
};

export const CLIENT_IP_HEADERS = ['x-real-ip'] as const;
export type ClientIpHeader = (typeof CLIENT_IP_HEADERS)[number];

const BETTER_AUTH_SECRET_MIN_LENGTH = 32;
const DEFAULT_API_PORT = 3000;
const DEFAULT_API_HOST = '127.0.0.1';
const MAX_PORT = 65535;

// Тексты ошибок заданы явно и не содержат значений переменных (C14).
const required = () => z.string({ error: 'не задана' }).min(1, { error: 'не задана' });

const emptyToUndefined = (value: unknown): unknown => (value === '' ? undefined : value);

const TRUST_PROXY_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);
const IPV4_PREFIX_MAX = 32;
const IPV6_PREFIX_MAX = 128;

// Адрес, подсеть в записи CIDR или именованный диапазон proxy-addr.
function isTrustedProxyEntry(entry: string): boolean {
  if (TRUST_PROXY_PRESETS.has(entry)) return true;

  const [address = '', prefix, ...rest] = entry.split('/');
  const version = isIP(address);
  if (version === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;

  return (
    /^\d{1,3}$/.test(prefix) &&
    Number(prefix) <= (version === 4 ? IPV4_PREFIX_MAX : IPV6_PREFIX_MAX)
  );
}

// Fastify не доверяет `X-Forwarded-For` при числовом `trustProxy` (lib/request.js, getTrustProxyFn),
// поэтому число прокси отклоняется явно: иначе все клиенты за прокси молча делят один адрес.
function parseTrustProxy(value: string, ctx: z.RefinementCtx): boolean | string {
  const normalized = value.trim().toLowerCase();

  if (normalized === '' || normalized === 'false') return false;
  if (normalized === 'true') return true;

  if (/^[+-]?\d+$/.test(normalized)) {
    ctx.addIssue({
      code: 'custom',
      message:
        'число доверенных прокси не поддерживается; ожидается true, false или список адресов и подсетей через запятую',
    });
    return z.NEVER;
  }

  const entries = normalized.split(',').map((entry) => entry.trim());

  if (!entries.every(isTrustedProxyEntry)) {
    ctx.addIssue({
      code: 'custom',
      message:
        'ожидается true, false или список адресов и подсетей через запятую (например, 10.0.0.0/8)',
    });
    return z.NEVER;
  }

  return entries.join(',');
}

const portSchema = z
  .string()
  .regex(/^\d+$/, { error: `ожидается целое число от 0 до ${MAX_PORT}` })
  .transform(Number)
  .refine((port) => port <= MAX_PORT, {
    error: `ожидается целое число от 0 до ${MAX_PORT}`,
  });

const optionalString = () => z.preprocess(emptyToUndefined, z.string().optional());

// Только пусто, `false` или `true` — без приведения регистра и пробелов (R-12).
const LINK_PARSE_ALLOW_LOOPBACK_VALUES = ['false', 'true'] as const;

const envSchema = z.object({
  DATABASE_URL: required(),
  APP_URL: required().transform((value, ctx) => {
    const url = URL.canParse(value) ? new URL(value) : undefined;

    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      ctx.addIssue({ code: 'custom', message: 'ожидается URL со схемой http или https' });
      return z.NEVER;
    }

    return url.origin;
  }),
  BETTER_AUTH_SECRET: z.string({ error: 'не задана' }).min(BETTER_AUTH_SECRET_MIN_LENGTH, {
    error: `ожидается не менее ${BETTER_AUTH_SECRET_MIN_LENGTH} символов`,
  }),
  API_PORT: z.preprocess(emptyToUndefined, portSchema.optional()),
  // Порт, который задаёт Railway; используется, если `API_PORT` не задан (D3).
  PORT: z.preprocess(emptyToUndefined, portSchema.optional()),
  API_HOST: z.preprocess(emptyToUndefined, z.string().default(DEFAULT_API_HOST)),
  TRUST_PROXY: z.preprocess(emptyToUndefined, z.string().transform(parseTrustProxy).default(false)),
  // Имя заголовка HTTP — без учёта регистра и пробелов по краям (R11).
  CLIENT_IP_HEADER: z.preprocess(
    (value) => emptyToUndefined(typeof value === 'string' ? value.trim().toLowerCase() : value),
    z.enum(CLIENT_IP_HEADERS, { error: 'единственное допустимое значение — x-real-ip' }).optional(),
  ),
  WEB_DIST_DIR: optionalString(),
  SENTRY_WEB_DSN: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .refine(isHttpDsn, { error: 'ожидается DSN Sentry со схемой http или https' })
      .optional(),
  ),
  LINK_PARSE_ALLOW_LOOPBACK: z.preprocess(
    emptyToUndefined,
    z
      .enum(LINK_PARSE_ALLOW_LOOPBACK_VALUES, { error: 'ожидается пусто, false или true' })
      .default('false')
      .transform((value) => value === 'true'),
  ),
  // Письма (specs/012-emails/spec.md, FR-013): ключ Resend и отправитель, обе или ни одной.
  RESEND_API_KEY: optionalString(),
  EMAIL_FROM: z.preprocess(
    emptyToUndefined,
    z.string().refine(isMailbox, { error: 'ожидается адрес или «Имя <адрес>»' }).optional(),
  ),
  // Вход через Google (specs/014-google-sign-in/spec.md, FR-010): обе или ни одной.
  GOOGLE_CLIENT_ID: optionalString(),
  GOOGLE_CLIENT_SECRET: optionalString(),
  // Запасной разбор ссылок (specs/004-link-parsing/spec.md, FR-050).
  ANTHROPIC_API_KEY: optionalString(),
  // Признак среды Railway (R-12, L-2): значение не читается и не выводится (C14).
  RAILWAY_ENVIRONMENT_ID: optionalString(),
});

// DSN Sentry — URL с публичным ключом: `https://<ключ>@<хост>/<проект>`.
function isHttpDsn(value: string): boolean {
  if (!URL.canParse(value)) return false;

  const url = new URL(value);
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.username !== '';
}

// `no-reply@example.com` или `Family Wishlist <no-reply@example.com>`.
function isMailbox(value: string): boolean {
  const address = /^[^<>\r\n]*<([^<>]+)>$/.exec(value)?.[1] ?? value;
  return z.email().safeParse(address).success;
}

type ParsedEnv = z.infer<typeof envSchema>;

// В сообщение попадают только имена переменных и заранее заданные тексты (C14).
function configError(problems: string[]): Error {
  return new Error(
    `Некорректная конфигурация окружения (см. .env.example): ${problems.join('; ')}`,
  );
}

// Источник адреса клиента — один: заголовок прокси Railway либо `X-Forwarded-For` (R-7, D4).
function clientIpProblems(parsed: ParsedEnv): string[] {
  if (parsed.CLIENT_IP_HEADER === undefined || parsed.TRUST_PROXY === false) return [];

  return [
    'CLIENT_IP_HEADER, TRUST_PROXY: заданы одновременно; ожидается одна из двух (TRUST_PROXY=false допустимо)',
  ];
}

// Ограничения production (research.md, R-7). Проверяются все: в ошибке названа каждая переменная.
function productionProblems(parsed: ParsedEnv): string[] {
  const problems: string[] = [];

  if (parsed.TRUST_PROXY === true) {
    problems.push(
      'TRUST_PROXY: в production значение true запрещено; ожидается список адресов и подсетей либо false',
    );
  }

  // Без источника адреса клиента все запросы через прокси делят один счётчик лимитов (D4).
  if (parsed.TRUST_PROXY === false && parsed.CLIENT_IP_HEADER === undefined) {
    problems.push(
      'CLIENT_IP_HEADER, TRUST_PROXY: в production ожидается CLIENT_IP_HEADER=x-real-ip либо TRUST_PROXY со списком адресов и подсетей',
    );
  }

  if (new URL(parsed.APP_URL).protocol !== 'https:') {
    problems.push('APP_URL: в production ожидается схема https');
  }

  return problems;
}

// Обход loopback запрещён в production, в Railway и в образе (R-12, L-2, DoD P-4).
// Значения переменных в сообщение не попадают (C14).
function linkParseLoopbackProblems(parsed: ParsedEnv, isProduction: boolean): string[] {
  if (!parsed.LINK_PARSE_ALLOW_LOOPBACK) return [];

  const reasons = [
    ...(isProduction ? ['NODE_ENV=production'] : []),
    ...(parsed.RAILWAY_ENVIRONMENT_ID === undefined ? [] : ['задана RAILWAY_ENVIRONMENT_ID']),
    ...(parsed.WEB_DIST_DIR === undefined ? [] : ['задана WEB_DIST_DIR']),
  ];
  if (reasons.length === 0) return [];

  return [
    `LINK_PARSE_ALLOW_LOOPBACK: значение true запрещено (${reasons.join(', ')}); только для локальных e2e`,
  ];
}

function mailProblems(parsed: ParsedEnv): string[] {
  if ((parsed.RESEND_API_KEY === undefined) === (parsed.EMAIL_FROM === undefined)) return [];

  return ['RESEND_API_KEY, EMAIL_FROM: задана одна из двух; ожидаются обе или ни одной'];
}

function googleProblems(parsed: ParsedEnv): string[] {
  if ((parsed.GOOGLE_CLIENT_ID === undefined) === (parsed.GOOGLE_CLIENT_SECRET === undefined)) {
    return [];
  }

  return [
    'GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: задана одна из двух; ожидаются обе или ни одной',
  ];
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = envSchema.safeParse(env);

  if (!result.success) {
    throw configError(
      result.error.issues.map((issue) => `${String(issue.path[0] ?? 'env')}: ${issue.message}`),
    );
  }

  const parsed = result.data;
  // Режим определяет переданный объект, а не `process.env`.
  const isProduction = env.NODE_ENV === 'production';

  const problems = [
    ...clientIpProblems(parsed),
    ...(isProduction ? productionProblems(parsed) : []),
    ...linkParseLoopbackProblems(parsed, isProduction),
    ...mailProblems(parsed),
    ...googleProblems(parsed),
  ];
  if (problems.length > 0) throw configError(problems);

  return {
    databaseUrl: parsed.DATABASE_URL,
    appUrl: parsed.APP_URL,
    betterAuthSecret: parsed.BETTER_AUTH_SECRET,
    apiPort: parsed.API_PORT ?? parsed.PORT ?? DEFAULT_API_PORT,
    apiHost: parsed.API_HOST,
    trustProxy: parsed.TRUST_PROXY,
    clientIpHeader: parsed.CLIENT_IP_HEADER,
    webDistDir: parsed.WEB_DIST_DIR,
    sentryWebDsn: parsed.SENTRY_WEB_DSN,
    isProduction,
    linkParseAllowLoopback: parsed.LINK_PARSE_ALLOW_LOOPBACK,
    mail:
      parsed.RESEND_API_KEY !== undefined && parsed.EMAIL_FROM !== undefined
        ? { apiKey: parsed.RESEND_API_KEY, from: parsed.EMAIL_FROM }
        : undefined,
    google:
      parsed.GOOGLE_CLIENT_ID !== undefined && parsed.GOOGLE_CLIENT_SECRET !== undefined
        ? { clientId: parsed.GOOGLE_CLIENT_ID, clientSecret: parsed.GOOGLE_CLIENT_SECRET }
        : undefined,
    anthropicApiKey: parsed.ANTHROPIC_API_KEY,
  };
}
