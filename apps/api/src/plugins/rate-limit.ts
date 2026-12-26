import { createHash } from 'node:crypto';

import rateLimit, { type RateLimitOptions } from '@fastify/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type { ClientIpHeader } from '../config.js';
import { registerClientIp } from './client-ip.js';
import { AppError } from './errors.js';

// Лимиты запросов (research.md R-7, FR-019, FR-020, N-SEC-07).
// `request.actor` объявляет и заполняет auth/session.ts; этот модуль его только читает.

type TimeWindow = number | string;

declare module 'fastify' {
  interface FastifyRequest {
    // Ссылка установленного субъекта «гость» — ключ лимита G-3; `null` — не установлена. Заполняет
    // обработчик из результата `resolveGuest` (specs/010-reservations/research.md, R-9).
    shareLinkId: string | null;
  }
}

// Хранилище — в памяти процесса (один сервис в проде, ADR-002). Лимит действует только на роутах
// с `config.rateLimit`. Превышение → `429 RATE_LIMITED` в конверте контракта; заголовок
// `Retry-After` (секунды) выставляет плагин до ошибки. `clientIpHeader` — источник адреса
// клиента за прокси Railway (D4); не задан — адрес по `trustProxy`.
export async function registerRateLimit(
  app: FastifyInstance,
  { clientIpHeader }: { clientIpHeader?: ClientIpHeader | undefined } = {},
): Promise<void> {
  registerClientIp(app, clientIpHeader);
  app.decorateRequest('shareLinkId', null);

  await app.register(rateLimit, {
    global: false,
    // Задаётся один раз: лимиты роутов наследуют хук. `preHandler` — после разбора тела и после
    // хука сессии (`onRequest`), поэтому ключу доступны email из тела и актор.
    hook: 'preHandler',
    errorResponseBuilder: () => new AppError('RATE_LIMITED'),
  });
}

// Адрес клиента вычисляет plugins/client-ip.ts (R-7, D4); здесь он только нормализуется.
function ipKey(request: FastifyRequest): string {
  return `ip:${rateLimit.normalizeIP(request.clientIp)}`;
}

// Наибольшая длина email (RFC 5321). Более длинный email в ключ не входит: такие запросы делят
// счётчик адреса (R-7, S-14).
const EMAIL_LENGTH_MAX = 254;
// Записей в каждом хранилище счётчиков входа. Умолчание плагина — 5000: поток уникальных email с одного
// адреса вытеснял чужой счётчик раньше конца окна (R-7, S-15).
const SIGN_IN_STORE_SIZE = 100_000;
// Записей в хранилище счётчиков выпуска ссылки на вишлист (L-14), скрытия напоминания (RM-2,
// specs/008-event-reminders/research.md, R-8), изменений желаний и вишлистов, доступа и ленты (W-4,
// W-5, L-5, L-7, L-8, L-12, L-13, FD-1, FD-3; specs/009-updates-feed/research.md, R-13); у каждого роута
// хранилище своё. Запросы без сессии считаются по адресу клиента, IPv6 — по /64: поток адресов вытеснял бы
// `user:` счётчик участника при умолчании плагина 5000 (specs/006-wishlist-access/research.md, R-13,
// N-1; как S-15 F1).
const USER_STORE_SIZE = 100_000;
// Записей в хранилище счётчиков брони гостя, G-3 (specs/010-reservations/research.md, R-9).
const SHARE_LINK_STORE_SIZE = 100_000;

// SHA-256 (hex) от email после trim и приведения к нижнему регистру. Это ключ счётчика, не
// защита секрета: длина ключа постоянна, а сам email в памяти хранилища не лежит (C14).
function emailHashOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;

  const email: unknown = (body as { email?: unknown }).email;
  if (typeof email !== 'string') return undefined;

  const normalized = email.trim().toLowerCase();
  if (normalized === '' || normalized.length > EMAIL_LENGTH_MAX) return undefined;

  return createHash('sha256').update(normalized).digest('hex');
}

// Ключ — адрес клиента.
export function limitByIp(max: number, timeWindow: TimeWindow): RateLimitOptions {
  return { max, timeWindow, keyGenerator: ipKey };
}

// Ключ — пользователь; без актора — адрес клиента.
export function limitByUser(max: number, timeWindow: TimeWindow): RateLimitOptions {
  return {
    max,
    timeWindow,
    keyGenerator: (request) => (request.actor ? `user:${request.actor.userId}` : ipKey(request)),
  };
}

function limitByUserWithLargeStore(max: number, timeWindow: TimeWindow): RateLimitOptions {
  return { ...limitByUser(max, timeWindow), cache: USER_STORE_SIZE };
}

// Ключ — пользователь, без актора — адрес клиента; у роута своё хранилище увеличенного размера
// (R-13, N-1). Выпуск ссылки на вишлист, L-14.
export function limitShareLinkByUser(max: number, timeWindow: TimeWindow): RateLimitOptions {
  return limitByUserWithLargeStore(max, timeWindow);
}

// То же для включения писем, EM-2 (specs/012-emails/spec.md, FR-004).
export function limitEmailEnableByUser(max: number, timeWindow: TimeWindow): RateLimitOptions {
  return limitByUserWithLargeStore(max, timeWindow);
}

// То же для привязки Google, GO-3 (specs/014-google-sign-in/spec.md, FR-009).
export function limitGoogleLinkByUser(max: number, timeWindow: TimeWindow): RateLimitOptions {
  return limitByUserWithLargeStore(max, timeWindow);
}

// То же для скрытия напоминания, RM-2 (specs/008-event-reminders/research.md, R-8; FR-036).
export function limitReminderHideByUser(max: number, timeWindow: TimeWindow): RateLimitOptions {
  return limitByUserWithLargeStore(max, timeWindow);
}

// То же для W-4, W-5, L-5, L-7, L-8, L-12, L-13, FD-1 и FD-3 (specs/009-updates-feed/research.md, R-13;
// FR-044): 60 в минуту у каждого роута. Хранилище плагин создаёт на роут: счётчики роутов раздельны.
// Ключ — пользователь: выбранный профиль F8 счётчик не меняет.
export function limitFeedRouteByUser(): RateLimitOptions {
  return limitByUserWithLargeStore(60, '1 minute');
}

// Ключ — адрес клиента + SHA-256 нормализованного email из тела; без строкового email и при email
// длиннее 254 символов — только адрес. Ключ в логи не пишется (C14). У роута своё хранилище
// увеличенного размера (S-15).
export function limitByIpAndEmail(max: number, timeWindow: TimeWindow): RateLimitOptions {
  return {
    max,
    timeWindow,
    cache: SIGN_IN_STORE_SIZE,
    keyGenerator: (request) => {
      const emailHash = emailHashOf(request.body);
      return emailHash === undefined ? ipKey(request) : `${ipKey(request)}|email:${emailHash}`;
    },
  };
}

type RequestLimiter = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

// Ограничитель, который вызывает обработчик, а не хук: второй обработчик `app.rateLimit()` на роуте
// с `config.rateLimit` плагин молча пропускает. Создаётся один раз на приложение: у каждого вызова
// `createRateLimit` своё хранилище.
//
// Решение — только по `isExceeded`: `isAllowed` равен `false` и в пределах лимита. `x-ratelimit-*`
// этого счётчика не отдаются: в ответе остаются заголовки лимита роута.
function createHandlerLimiter(app: FastifyInstance, options: RateLimitOptions): RequestLimiter {
  const check = app.createRateLimit(options);

  return async (request, reply) => {
    const limit = await check(request);
    if (limit.isAllowed || !limit.isExceeded) return;

    reply.header('retry-after', limit.ttlInSeconds);
    throw new AppError('RATE_LIMITED');
  };
}

// Лимит G-3 с ключом «ссылка + адрес клиента» (specs/010-reservations/research.md, R-9, S-7;
// FR-027). Вызывается после `assertCan`. Ссылка не установлена — исключение, а не счёт по одному
// адресу.
export function createShareLinkLimiter(
  app: FastifyInstance,
  max: number,
  timeWindow: TimeWindow,
): RequestLimiter {
  // Тип `CreateRateLimitOptions` не знает `cache`, хотя хранилище его читает.
  const options: RateLimitOptions = {
    max,
    timeWindow,
    cache: SHARE_LINK_STORE_SIZE,
    keyGenerator: (request) => {
      if (!request.shareLinkId) throw new Error('rate-limit: ссылка гостя не установлена');

      return `link:${request.shareLinkId}|${ipKey(request)}`;
    },
  };

  return createHandlerLimiter(app, options);
}

// Общие лимиты входа, B-1, поверх лимита пары «адрес + email» (specs/001-auth-family/research.md,
// R-7, «Общие лимиты входа»): по адресу — перебор разных email, по email — перебор с разных адресов.
//
// Порядок обязателен: попытка, отклонённая по паре или по адресу, счётчик email не увеличивает.
// Поэтому с одного адреса закрыть вход владельцу email нельзя, пока `emailMax` больше `2 * ipMax`:
// окно счётчика email накрывает не больше двух окон счётчика адреса.
export function createSignInLimiter(
  app: FastifyInstance,
  { ipMax, emailMax, timeWindow }: { ipMax: number; emailMax: number; timeWindow: TimeWindow },
): RequestLimiter {
  const store = { timeWindow, cache: SIGN_IN_STORE_SIZE };
  const byIp = createHandlerLimiter(app, { ...store, max: ipMax, keyGenerator: ipKey });
  const byEmail = createHandlerLimiter(app, {
    ...store,
    max: emailMax,
    keyGenerator: (request) => `email:${emailHashOf(request.body) ?? ''}`,
  });

  return async (request, reply) => {
    await byIp(request, reply);
    // Без email или с email длиннее 254 символов аккаунта нет: такие запросы считает только адрес.
    if (emailHashOf(request.body) !== undefined) await byEmail(request, reply);
  };
}
