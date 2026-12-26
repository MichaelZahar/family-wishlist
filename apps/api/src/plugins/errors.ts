import type { ErrorCode, ErrorEnvelope, ErrorField } from '@family-wishlist/shared';
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  FastifyServerOptions,
  FastifyTypeProvider,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';

// Конверт ошибок собственных роутов: specs/001-auth-family/contracts/api.md,
// «Общие правила» и «Коды ошибок».

export const ERROR_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  INVALID_EMAIL_OR_PASSWORD: 401,
  FORBIDDEN: 403,
  ORIGIN_NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  ALREADY_IN_FAMILY: 409,
  INVITATION_NOT_ACTIVE: 409,
  INVITATION_INVALID: 410,
  INVALID_TOKEN: 400,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  // specs/003-wishlists/research.md, R-3: отказы по состоянию — 409.
  WISHLIST_LIMIT_REACHED: 409,
  EVENT_LIMIT_REACHED: 409,
  // specs/005-admin-panel/research.md, R-5: последний admin семьи (D-19).
  LAST_ADMIN: 409,
  // specs/007-child-profiles/research.md, R-4: лимит детских профилей (FR-005), удаление
  // управляющего детского профиля (FR-025).
  CHILD_PROFILE_LIMIT_REACHED: 409,
  MANAGES_CHILD_PROFILE: 409,
  // specs/010-reservations/research.md, R-8: желание уже занято (FR-004).
  WISH_ALREADY_RESERVED: 409,
  // specs/011-gift-history/research.md, R-10: вишлист в архиве; подаренное желание в L-7.
  WISHLIST_ARCHIVED: 409,
  WISH_GIFTED: 409,
  // specs/012-emails/contracts/api.md: отправка не настроена или сервис писем отказал.
  EMAIL_UNAVAILABLE: 503,
  // specs/015-multiple-families/contracts/api.md: R-FAM-07, R-FAM-12.
  FAMILY_LIMIT_REACHED: 409,
  MEMBER_IN_OTHER_FAMILY: 409,
  GIFT_NOTE_LIMIT_REACHED: 409,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  // Поля с ошибкой для проверок, которым нужны БД или часы (specs/003-wishlists/research.md, R-3).
  readonly fields: ErrorField[] | undefined;

  constructor(code: ErrorCode, message: string = code, fields?: ErrorField[]) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = ERROR_STATUS[code];
    this.fields = fields;
  }
}

const CACHE_CONTROL_HEADER = 'cache-control';
const CACHE_CONTROL_NO_STORE = 'no-store';

const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'res.headers["set-cookie"]',
];

// Опции логгера Fastify (N-PRV-03, C14). Тела запросов штатные сериализаторы не пишут;
// `redact` страхует на случай сериализаторов, которые пишут заголовки.
export function buildLoggerOptions() {
  return {
    redact: { paths: [...REDACT_PATHS], censor: '[redacted]' },
    serializers: { req: describeRequest },
  };
}

// Возврат из Google (F13, B-5) несёт в адресе код входа и состояние: в журнал — только путь.
const OAUTH_CALLBACK_PREFIX = '/api/auth/callback/';

// Поля — как у штатного сериализатора Fastify (`lib/logger-pino.js`), кроме версии роута.
function describeRequest(request: FastifyRequest) {
  const { url } = request;

  return {
    method: request.method,
    url: url.startsWith(OAUTH_CALLBACK_PREFIX) ? url.split('?')[0] : url,
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket.remotePort,
  };
}

function envelope(code: ErrorCode, message: string, fields?: ErrorField[]): ErrorEnvelope {
  return { error: fields ? { code, message, fields } : { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Ошибки валидации схемы роута: fastify-type-provider-zod кладёт в `validation`
// по элементу на zod-issue (`keyword` — `issue.code`, `instancePath` — путь через `/`).
// Присланные значения и тексты zod в ответ не попадают (FR-032).
function validationFields(error: unknown): ErrorField[] | undefined {
  if (!isRecord(error) || !Array.isArray(error.validation)) return undefined;

  return error.validation.filter(isRecord).map((item) => ({
    path: typeof item.instancePath === 'string' ? toDotPath(item.instancePath) : '',
    code: typeof item.keyword === 'string' ? item.keyword : 'invalid',
  }));
}

function toDotPath(instancePath: string): string {
  return instancePath.split('/').filter(Boolean).join('.');
}

function isClientError(error: unknown): boolean {
  if (!isRecord(error) || typeof error.statusCode !== 'number') return false;

  return error.statusCode >= 400 && error.statusCode < 500;
}

const CAUSE_DEPTH_MAX = 5;
const DB_LOG_FIELDS = ['code', 'constraint', 'table', 'column', 'schema', 'routine'] as const;

// Ошибка драйвера `pg` (ответ сервера Postgres): есть `severity` и пятизначный SQLSTATE в `code`.
function isPgError(error: Record<string, unknown>): boolean {
  return (
    typeof error.severity === 'string' &&
    typeof error.code === 'string' &&
    /^[0-9A-Z]{5}$/.test(error.code)
  );
}

// Ошибка запроса Drizzle: текст содержит SQL и параметры запроса. Свойство `name` класс
// не задаёт, поэтому признак — поля `query` и `params`.
function isDrizzleQueryError(error: Record<string, unknown>): boolean {
  return 'query' in error && 'params' in error;
}

// Имя класса, если `name` не переопределено (`DrizzleQueryError`).
function typeName(error: Error): string {
  return error.name === 'Error' ? error.constructor.name : error.name;
}

// Цепочка `cause` от внешней ошибки к исходной; длина ограничена на случай цикла.
function causeChain(error: unknown): Record<string, unknown>[] {
  const chain: Record<string, unknown>[] = [];
  let current: unknown = error;

  while (isRecord(current) && chain.length < CAUSE_DEPTH_MAX) {
    chain.push(current);
    current = current.cause;
  }

  return chain;
}

// Строки стека без первой: в ней повторяется текст ошибки.
function stackFrames(error: Error): string | undefined {
  const frames = (error.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line));

  return frames.length > 0 ? frames.join('\n') : undefined;
}

// Ошибка БД: в лог идут тип, SQLSTATE и имена объектов схемы. `message`, `detail`, `query`,
// `params` и `where` не пишутся — в них значения параметров запроса, в том числе email (C14).
function describeDbErrorForLog(error: Error, chain: Record<string, unknown>[]) {
  const source = chain.find(isPgError) ?? {};
  const fields: Record<string, string> = {};

  for (const name of DB_LOG_FIELDS) {
    const value = source[name];
    if (typeof value === 'string') fields[name] = value;
  }

  const stack = stackFrames(error);

  return { type: typeName(error), db: true, ...fields, ...(stack === undefined ? {} : { stack }) };
}

// В лог идут только тип, сообщение, код и стек. Прочие свойства ошибки (например, параметры
// запроса к БД) и брошенные не-Error значения не пишутся: в них могут быть данные запроса (C14).
export function describeForLog(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { type: typeof error };

  const chain = causeChain(error);
  if (chain.some((item) => isPgError(item) || isDrizzleQueryError(item))) {
    return describeDbErrorForLog(error, chain);
  }

  const code: unknown = (error as { code?: unknown }).code;

  return {
    type: error.name,
    message: error.message,
    stack: error.stack,
    ...(typeof code === 'string' ? { code } : {}),
  };
}

// Отправка необработанной ошибки во внешний сервис (Sentry, N-OBS-02). Вызывается только для
// ответов 5xx `INTERNAL_ERROR`; ошибки клиента (4xx) не отправляются (D5).
export type ReportError = (error: unknown) => void;

export interface ErrorHandlingOptions {
  reportError?: ReportError | undefined;
  // Ответ на запрос без роута вместо `404` в конверте (SPA-fallback статики web, D1).
  // `undefined` — запрос не подходит, отвечает конверт.
  notFoundFallback?: ((request: FastifyRequest, reply: FastifyReply) => unknown) | undefined;
}

// Сбой отправки не меняет ответ клиенту и не пишет ошибку отправки в лог как есть (C14).
function report(error: unknown, log: FastifyBaseLogger, reportError: ReportError | undefined) {
  if (!reportError) return;

  try {
    reportError(error);
  } catch (reportFailure) {
    log.warn({ err: { type: typeOf(reportFailure) } }, 'сбой отправки ошибки');
  }
}

function typeOf(value: unknown): string {
  return value instanceof Error ? value.name : typeof value;
}

// Общие ошибки: одну получают несколько запросов. Значение — отправлена ли она.
const sharedErrors = new WeakMap<object, boolean>();

// Ошибку, которую получат несколько запросов, `reportUnhandled` записывает и отправляет один раз — с
// первым из них (specs/011-gift-history/tasks.md, T038-5). Прочие ошибки — каждый раз.
export function reportOnce(error: unknown): void {
  if (error instanceof Error && !sharedErrors.has(error)) sharedErrors.set(error, false);
}

// Запись необработанной ошибки в журнал и отправка (N-OBS-02): ответ 5xx и сбой перехода в архив на
// роуте, который отвечает без него (specs/011-gift-history/research.md, R-3).
export function reportUnhandled(
  error: unknown,
  log: FastifyBaseLogger,
  reportError: ReportError | undefined,
): void {
  if (error instanceof Error && sharedErrors.has(error)) {
    if (sharedErrors.get(error)) return;
    sharedErrors.set(error, true);
  }

  log.error({ err: describeForLog(error) }, 'необработанная ошибка');
  report(error, log, reportError);
}

// Единственное место, где ошибка превращается в ответ: конверт контракта и запись в лог.
// Принимает только то, что есть и у запроса роута, и у запроса, собранного маршрутизатором
// до выбора роута (`frameworkErrors`).
interface ErrorReply {
  code(statusCode: number): { send(payload: ErrorEnvelope): unknown };
}

function sendError(
  error: unknown,
  log: FastifyBaseLogger,
  reply: ErrorReply,
  reportError?: ReportError,
): unknown {
  if (error instanceof AppError) {
    // `EMAIL_UNAVAILABLE` — ожидаемое состояние; сбой сервиса писем записывает сам роут (F10).
    if (error.code === 'INTERNAL_ERROR') report(error, log, reportError);
    return reply.code(error.statusCode).send(envelope(error.code, error.message, error.fields));
  }

  const fields = validationFields(error);
  if (fields) {
    return reply
      .code(ERROR_STATUS.VALIDATION_ERROR)
      .send(envelope('VALIDATION_ERROR', 'VALIDATION_ERROR', fields));
  }

  // Ошибки клиента самого Fastify: битый JSON, неподдерживаемый Content-Type, слишком большое
  // тело, некорректно закодированный URL, слишком длинный параметр пути. Текст ошибки в ответ
  // и в лог не идёт: в нём присланный путь.
  if (isClientError(error)) {
    return reply
      .code(ERROR_STATUS.VALIDATION_ERROR)
      .send(envelope('VALIDATION_ERROR', 'VALIDATION_ERROR', []));
  }

  reportUnhandled(error, log, reportError);

  return reply.code(ERROR_STATUS.INTERNAL_ERROR).send(envelope('INTERNAL_ERROR', 'INTERNAL_ERROR'));
}

type FrameworkErrors = NonNullable<FastifyServerOptions['frameworkErrors']>;

export interface FrameworkErrorsOptions {
  // Заголовки безопасности (N-SEC-12): хуки helmet здесь не выполняются, набор ставится явно.
  headers?: Readonly<Record<string, string>>;
  reportError?: ReportError | undefined;
}

// Опция `frameworkErrors` конструктора `Fastify(...)`. Маршрутизатор отклоняет запрос до выбора
// роута — мимо хуков и `setErrorHandler`: `FST_ERR_BAD_URL` (некорректно закодированный URL),
// `FST_ERR_MAX_PARAM_LENGTH` (параметр пути длиннее `maxParamLength`), `FST_ERR_ASYNC_CONSTRAINT`
// (сбой асинхронного ограничения роута). Без опции Fastify отвечает сырым телом с эхом пути.
export function createFrameworkErrors({
  headers = {},
  reportError,
}: FrameworkErrorsOptions = {}): FrameworkErrors {
  return (error, request, reply) => {
    // Тип ответа здесь зависит от обобщённых параметров роута, которого ещё нет: до выбора роута
    // схемы ответа не существует, отправляется конверт.
    // Хуки здесь не выполняются: заголовки безопасности и `no-store` (S-21) ставятся явно.
    reply.headers(headers);
    reply.header(CACHE_CONTROL_HEADER, CACHE_CONTROL_NO_STORE);
    sendError(error, request.log, reply as unknown as ErrorReply, reportError);
  };
}

// Путь без query, раскодированный так же, как его раскодирует маршрутизатор: `/%61pi/me`
// попадает в роут `/api/me` (S-1). Некорректная кодировка — `undefined`.
export function decodedPath(url: string): string | undefined {
  const [path = ''] = url.split('?');

  try {
    return decodeURIComponent(path);
  } catch {
    return undefined;
  }
}

// Путь `prefix` или под `prefix/` после раскодирования; некорректная кодировка — да.
export function isUnderPath(url: string, prefix: string): boolean {
  const path = decodedPath(url);

  return path === undefined || path === prefix || path.startsWith(`${prefix}/`);
}

// Ответы, кэш которых задала статика web (plugins/static.ts, D1): хук `no-store` их не трогает.
const ownCacheControl = new WeakSet<FastifyReply>();

export function keepCacheControl(reply: FastifyReply): void {
  ownCacheControl.add(reply);
}

// `Cache-Control: no-store` по умолчанию на каждом ответе (contracts/api.md, «Общие правила»;
// S-21, R-23, S-1): ответы `/api` несут данные сессии, `Set-Cookie` и одноразовые ссылки
// с токеном. `onSend` выполняется и для ответов обработчика ошибок, и для not-found; значение
// роута или Better Auth перезаписывается. Исключение — файлы статики и `index.html` (D1).
export function registerNoStore(app: FastifyInstance): void {
  app.addHook('onSend', (_request, reply, _payload, done) => {
    if (!ownCacheControl.has(reply)) reply.header(CACHE_CONTROL_HEADER, CACHE_CONTROL_NO_STORE);
    done();
  });
}

// Ставит обработчик ошибок и not-found. `validatorCompiler` не трогает.
// Заголовки, выставленные до ошибки (например, `Retry-After`), сохраняются.
export function registerErrorHandling<TypeProvider extends FastifyTypeProvider>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    FastifyBaseLogger,
    TypeProvider
  >,
  { reportError, notFoundFallback }: ErrorHandlingOptions = {},
): void {
  app.setNotFoundHandler((request, reply) => {
    const fallback = notFoundFallback?.(request, reply);
    if (fallback !== undefined) return fallback;

    return reply.code(ERROR_STATUS.NOT_FOUND).send(envelope('NOT_FOUND', 'NOT_FOUND'));
  });

  app.setErrorHandler((error: unknown, request, reply) =>
    sendError(error, request.log, reply, reportError),
  );
}
