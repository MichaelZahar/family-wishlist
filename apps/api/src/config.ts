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
  // `NODE_ENV=production` в переданном окружении: включает ограничения R-7 (TRUST_PROXY, APP_URL).
  isProduction: boolean;
};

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
  API_PORT: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^\d+$/, { error: `ожидается целое число от 0 до ${MAX_PORT}` })
      .transform(Number)
      .refine((port) => port <= MAX_PORT, {
        error: `ожидается целое число от 0 до ${MAX_PORT}`,
      })
      .default(DEFAULT_API_PORT),
  ),
  API_HOST: z.preprocess(emptyToUndefined, z.string().default(DEFAULT_API_HOST)),
  TRUST_PROXY: z.preprocess(emptyToUndefined, z.string().transform(parseTrustProxy).default(false)),
});

type ParsedEnv = z.infer<typeof envSchema>;

// В сообщение попадают только имена переменных и заранее заданные тексты (C14).
function configError(problems: string[]): Error {
  return new Error(
    `Некорректная конфигурация окружения (см. .env.example): ${problems.join('; ')}`,
  );
}

// Ограничения production (research.md, R-7). Проверяются все: в ошибке названа каждая переменная.
function productionProblems(parsed: ParsedEnv): string[] {
  const problems: string[] = [];

  if (parsed.TRUST_PROXY === true) {
    problems.push(
      'TRUST_PROXY: в production значение true запрещено; ожидается список адресов и подсетей либо false',
    );
  }

  if (new URL(parsed.APP_URL).protocol !== 'https:') {
    problems.push('APP_URL: в production ожидается схема https');
  }

  return problems;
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

  if (isProduction) {
    const problems = productionProblems(parsed);
    if (problems.length > 0) throw configError(problems);
  }

  return {
    databaseUrl: parsed.DATABASE_URL,
    appUrl: parsed.APP_URL,
    betterAuthSecret: parsed.BETTER_AUTH_SECRET,
    apiPort: parsed.API_PORT,
    apiHost: parsed.API_HOST,
    trustProxy: parsed.TRUST_PROXY,
    isProduction,
  };
}
