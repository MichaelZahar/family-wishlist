// Логгер Better Auth (research.md R-21; C14, N-PRV-03). Библиотека передаёт в логгер объекты
// ошибок с параметрами запроса, email и токенами, а часть текстов собирает из данных запроса.
// Дальше уходит одна строка: очищенный текст и, если есть ошибка, её тип и код.

export type AuthLogLevel = 'error' | 'warn' | 'info' | 'debug';

// Совместим с pino и логгером Fastify: метод вызывается с одной строкой.
export type AuthLogger = Record<AuthLogLevel, (message: string) => void>;

const TEXT_MAX = 300;
const CAUSE_DEPTH_MAX = 5;
const DRIZZLE_QUERY_PREFIX = 'Failed query';

const EMAIL_PATTERN = /[^\s@<>()[\]{},;:"'`=]+@[^\s@<>()[\]{},;:"'`=]+/g;
// Длинная последовательность символов токена, cookie или URL. Короче 20 символов токенов нет:
// токен сброса — 24, токен сессии — 32 (R-6, N-SEC-05).
const TOKEN_PATTERN = /[A-Za-z0-9_\-.~+/=%]{20,}/g;
// Коды вида INTERNAL_SERVER_ERROR остаются.
const CONSTANT_PATTERN = /^[A-Z]+(?:_[A-Z]+)*$/;
const ERROR_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
// SQLSTATE (23505) либо код Node.js (ECONNREFUSED).
const ERROR_CODE_PATTERN = /^[A-Z0-9_]{1,40}$/;

// Текст без SQL и параметров запроса, email и токенов. Одна строка ограниченной длины.
export function sanitizeLogText(value: unknown): string {
  if (typeof value !== 'string') return '';

  // Текст ошибки Drizzle: после префикса идут SQL и значения параметров.
  const queryStart = value.indexOf(DRIZZLE_QUERY_PREFIX);
  const text = queryStart === -1 ? value : value.slice(0, queryStart) + DRIZZLE_QUERY_PREFIX;
  const [firstLine = ''] = text.split('\n');

  return firstLine
    .replace(EMAIL_PATTERN, '[email]')
    .replace(TOKEN_PATTERN, (match) => (CONSTANT_PATTERN.test(match) ? match : '[redacted]'))
    .slice(0, TEXT_MAX)
    .trim();
}

export function errorName(error: Error): string | undefined {
  const name = error.name === 'Error' ? error.constructor.name : error.name;

  return ERROR_NAME_PATTERN.test(name) ? name : undefined;
}

// Первый код в цепочке `cause`. Текст, `detail`, `query` и `params` ошибки не читаются.
export function errorCode(error: Error): string | undefined {
  let current: unknown = error;

  for (let depth = 0; depth < CAUSE_DEPTH_MAX; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;

    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && ERROR_CODE_PATTERN.test(code)) return code;

    current = cause;
  }

  return undefined;
}

// Тип и код первой ошибки среди аргументов: ` (DrizzleQueryError, 23505)`. Остальное содержимое
// аргументов отбрасывается.
function errorTag(values: unknown[]): string {
  const error = values.find((value): value is Error => value instanceof Error);
  if (!error) return '';

  const parts = [errorName(error), errorCode(error)].filter((part) => part !== undefined);

  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

// Строка для лога из вызова логгера Better Auth `log(level, message, ...args)`.
export function formatAuthLog(message: unknown, args: unknown[]): string {
  return `better-auth: ${sanitizeLogText(message)}${errorTag([message, ...args])}`.replace(
    /\s+/g,
    ' ',
  );
}

// Посредник для запуска сервера: Better Auth создаётся раньше приложения, а логгер приложения —
// вместе с ним. До `bind` записи отбрасываются: библиотека пишет только при обработке запросов.
export function createDeferredAuthLogger(): { logger: AuthLogger; bind(target: AuthLogger): void } {
  let bound: AuthLogger | undefined;

  const forward =
    (level: AuthLogLevel) =>
    (message: string): void => {
      bound?.[level](message);
    };

  return {
    logger: {
      error: forward('error'),
      warn: forward('warn'),
      info: forward('info'),
      debug: forward('debug'),
    },
    bind(target) {
      bound = target;
    },
  };
}
