import { isIP } from 'node:net';

import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { ClientIpHeader } from '../config.js';

// Адрес клиента для лимитов (research.md, R-7; D4). Единственное место, где он вычисляется:
// `keyGenerator` всех лимитов plugins/rate-limit.ts читают `request.clientIp`.

declare module 'fastify' {
  interface FastifyRequest {
    // Адрес клиента: значение `CLIENT_IP_HEADER`, если это корректный IPv4/IPv6, иначе `request.ip`.
    readonly clientIp: string;
  }
}

// Без `header` — `request.ip`: `X-Forwarded-For` учитывается только при включённом `trustProxy`.
// С `header` — его значение, если это один корректный IPv4 или IPv6 адрес. Нет, пусто, повтор
// заголовка, список через запятую, адрес с портом или мусор — адрес соединения.
export function resolveClientIp(request: FastifyRequest, header: ClientIpHeader | undefined) {
  if (header === undefined) return request.ip;

  const value = request.headers[header];

  return typeof value === 'string' && isIP(value) !== 0 ? value : request.ip;
}

// Объявляет `request.clientIp`; повторный вызов на том же экземпляре — ошибка Fastify.
export function registerClientIp(app: FastifyInstance, header: ClientIpHeader | undefined) {
  app.decorateRequest('clientIp', {
    getter(this: FastifyRequest) {
      return resolveClientIp(this, header);
    },
  });
}
