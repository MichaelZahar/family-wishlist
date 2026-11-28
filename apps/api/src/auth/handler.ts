import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { AppError } from '../plugins/errors.js';
import { limitByIpAndEmail } from '../plugins/rate-limit.js';
import type { Auth } from './auth.js';

// Роуты Better Auth, открытые наружу (ADR-007, research.md R-5; contracts/api.md, B-1…B-4).
// Всё прочее под /api/auth/* до `auth.handler` не доходит.

const BASE_PATH = '/api/auth';
const SIGN_IN_LIMIT = 5;
const SIGN_IN_WINDOW = '1 minute';
// Предел тела роутов /api/auth/* (R-7, S-14): email и пароль — сотни байт. Превышение Fastify
// отклоняет до разбора тела; ответ — `400 VALIDATION_ERROR` в конверте (plugins/errors.ts).
const BODY_LIMIT_BYTES = 16 * 1024;

// Origin внутреннего `Request`. Better Auth берёт адрес приложения из `baseURL`, а из URL запроса —
// только путь и, для B-3, query; заголовок `Host` клиента в URL не попадает.
const INTERNAL_ORIGIN = 'http://internal.invalid';

// Заголовки, описывающие исходное тело и соединение: тело пересобирается, соединения нет.
const SKIPPED_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
  'content-type',
  'upgrade',
  'expect',
  'te',
  'trailer',
]);

// `set-cookie` передаётся отдельно: `Headers.forEach` склеивает значения через запятую.
const SKIPPED_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  'set-cookie',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
  'content-encoding',
]);

// Query-строка запроса без фрагмента; пустая строка, если её нет.
function queryOf(request: FastifyRequest): string {
  const rawUrl = request.raw.url ?? '';
  const queryStart = rawUrl.indexOf('?');

  return queryStart === -1 ? '' : (rawUrl.slice(queryStart).split('#')[0] ?? '');
}

function toWebRequest(request: FastifyRequest, path: string, forwardQuery: boolean): Request {
  // Путь — константа роута, а не присланный URL: кодирование и точечные сегменты не действуют.
  // Query передаётся только там, где контракт её допускает (R-5): Better Auth читает из неё
  // часть параметров наравне с телом, например `token` в /reset-password.
  const query = forwardQuery ? queryOf(request) : '';
  const url = new URL(`${BASE_PATH}${path}${query}`, INTERNAL_ORIGIN);

  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined || SKIPPED_REQUEST_HEADERS.has(name)) continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }

  // Тело уже разобрано Fastify (нужно лимиту входа); в Better Auth уходит JSON.
  const hasBody = request.method !== 'GET' && request.body !== undefined && request.body !== null;
  if (hasBody) headers.set('content-type', 'application/json');

  return new Request(url, {
    method: request.method,
    headers,
    ...(hasBody ? { body: JSON.stringify(request.body) } : {}),
  });
}

async function sendWebResponse(reply: FastifyReply, response: Response): Promise<FastifyReply> {
  reply.code(response.status);

  response.headers.forEach((value, name) => {
    if (!SKIPPED_RESPONSE_HEADERS.has(name)) reply.header(name, value);
  });

  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) reply.header('set-cookie', cookies);

  return reply.send(Buffer.from(await response.arrayBuffer()));
}

export function registerAuthHandler(app: FastifyInstance, { auth }: { auth: Auth }): void {
  const forward =
    (path: string, { query = false }: { query?: boolean } = {}) =>
    async (request: FastifyRequest, reply: FastifyReply) =>
      sendWebResponse(reply, await auth.handler(toWebRequest(request, path, query)));

  const notFound = () => {
    throw new AppError('NOT_FOUND');
  };

  // Хук сессии на этих роутах сессию не продлевает (R-8): cookie здесь выставляет сам Better Auth,
  // иначе выход получил бы и продление, и очистку cookie.
  const config = { session: 'read' } as const;
  const limited = { bodyLimit: BODY_LIMIT_BYTES } as const;

  // B-1. Лимит — пара «адрес + email» (R-7, FR-019).
  app.post(
    `${BASE_PATH}/sign-in/email`,
    {
      ...limited,
      config: { ...config, rateLimit: limitByIpAndEmail(SIGN_IN_LIMIT, SIGN_IN_WINDOW) },
    },
    forward('/sign-in/email'),
  );
  // B-2.
  app.post(`${BASE_PATH}/sign-out`, { ...limited, config }, forward('/sign-out'));
  // B-3. HEAD не открывается: метод вне списка R-5. Единственный роут с query-строкой (R-5).
  app.get(
    `${BASE_PATH}/get-session`,
    { exposeHeadRoute: false, config },
    forward('/get-session', { query: true }),
  );
  // B-4.
  app.post(`${BASE_PATH}/reset-password`, { ...limited, config }, forward('/reset-password'));

  // Остальные пути и методы Better Auth закрыты (R-5, FR-003).
  app.all(BASE_PATH, { ...limited, exposeHeadRoute: false, config }, notFound);
  app.all(`${BASE_PATH}/*`, { ...limited, exposeHeadRoute: false, config }, notFound);
}
