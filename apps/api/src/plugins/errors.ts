import type { ErrorCode, ErrorEnvelope, ErrorField } from '@family-wishlist/shared';
import type {
  FastifyBaseLogger,
  FastifyInstance,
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
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;

  constructor(code: ErrorCode, message: string = code) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = ERROR_STATUS[code];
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
export function buildLoggerOptions(): { redact: { paths: string[]; censor: string } } {
  return { redact: { paths: [...REDACT_PATHS], censor: '[redacted]' } };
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

// Единственное место, где ошибка превращается в ответ: конверт контракта и запись в лог.
// Принимает только то, что есть и у запроса роута, и у запроса, собранного маршрутизатором
// до выбора роута (`frameworkErrors`).
interface ErrorReply {
  code(statusCode: number): { send(payload: ErrorEnvelope): unknown };
}

function sendError(error: unknown, log: FastifyBaseLogger, reply: ErrorReply): unknown {
  if (error instanceof AppError) {
    return reply.code(error.statusCode).send(envelope(error.code, error.message));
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

  log.error({ err: describeForLog(error) }, 'необработанная ошибка');

  return reply.code(ERROR_STATUS.INTERNAL_ERROR).send(envelope('INTERNAL_ERROR', 'INTERNAL_ERROR'));
}

// Опция `frameworkErrors` конструктора `Fastify(...)`. Маршрутизатор отклоняет запрос до выбора
// роута — мимо хуков и `setErrorHandler`: `FST_ERR_BAD_URL` (некорректно закодированный URL),
// `FST_ERR_MAX_PARAM_LENGTH` (параметр пути длиннее `maxParamLength`), `FST_ERR_ASYNC_CONSTRAINT`
// (сбой асинхронного ограничения роута). Без опции Fastify отвечает сырым телом с эхом пути.
export const frameworkErrors: NonNullable<FastifyServerOptions['frameworkErrors']> = (
  error,
  request,
  reply,
) => {
  // Тип ответа здесь зависит от обобщённых параметров роута, которого ещё нет: до выбора роута
  // схемы ответа не существует, отправляется конверт.
  // Хуки здесь не выполняются: заголовок `registerNoStore` ставится явно (S-21).
  reply.header(CACHE_CONTROL_HEADER, CACHE_CONTROL_NO_STORE);
  sendError(error, request.log, reply as unknown as ErrorReply);
};

// `Cache-Control: no-store` на каждом ответе (contracts/api.md, «Общие правила»; S-21): ответы
// несут данные сессии, `Set-Cookie` и одноразовые ссылки с токеном. `onSend` выполняется и для
// ответов обработчика ошибок, и для not-found; значение роута или Better Auth перезаписывается.
export function registerNoStore(app: FastifyInstance): void {
  app.addHook('onSend', (_request, reply, _payload, done) => {
    reply.header(CACHE_CONTROL_HEADER, CACHE_CONTROL_NO_STORE);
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
): void {
  app.setNotFoundHandler((_request, reply) =>
    reply.code(ERROR_STATUS.NOT_FOUND).send(envelope('NOT_FOUND', 'NOT_FOUND')),
  );

  app.setErrorHandler((error: unknown, request, reply) => sendError(error, request.log, reply));
}
