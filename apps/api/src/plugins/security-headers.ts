import helmet, { type FastifyHelmetOptions } from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';

import type { Config } from '../config.js';

// Заголовки безопасности (N-SEC-12; ADR-002, «Последствия: деплой»): `@fastify/helmet` на всех
// ответах — JSON `/api`, статика web, SPA-fallback, ошибки. CSP — строго по списку, без
// умолчаний helmet, `unsafe-inline` и `unsafe-eval`.

const HSTS_MAX_AGE_SECONDS = 31_536_000;

type SecurityHeadersConfig = Pick<Config, 'isProduction' | 'sentryWebDsn'>;

// Origin DSN Sentry web: браузер отправляет события туда (`connect-src`). Публичный ключ DSN
// в заголовок не попадает.
function sentryOrigin(dsn: string | undefined): string[] {
  return dsn === undefined ? [] : [new URL(dsn).origin];
}

export function buildHelmetOptions(config: SecurityHeadersConfig): FastifyHelmetOptions {
  return {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'"],
        // ADR-008, F3 R-19: картинки желаний — с источника магазина, только https.
        'img-src': ["'self'", 'data:', 'https:'],
        'font-src': ["'self'"],
        'connect-src': ["'self'", ...sentryOrigin(config.sentryWebDsn)],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],
      },
    },
    // HSTS — только в production: локально и в тестах API работает по http.
    strictTransportSecurity: config.isProduction
      ? { maxAge: HSTS_MAX_AGE_SECONDS, includeSubDomains: true, preload: false }
      : false,
    // ADR-005 требует `no-referrer` для `/s/*`; ставится глобально.
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginEmbedderPolicy: false,
  };
}

// Набор заголовков, который helmet ставит при этих опциях. Нужен для ответов маршрутизатора
// (`frameworkErrors`): они идут мимо хуков, в том числе мимо хука helmet. Набор снимается
// с отдельного экземпляра Fastify, чтобы список заголовков оставался списком helmet.
export async function captureSecurityHeaders(
  options: FastifyHelmetOptions,
): Promise<Record<string, string>> {
  const probe = Fastify({ logger: false });

  try {
    await probe.register(helmet, options);
    probe.get('/', (_request, reply) => reply.send(reply.raw.getHeaders()));

    const response = await probe.inject({ method: 'GET', url: '/' });
    const headers = response.json<Record<string, unknown>>();

    return Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name,
        Array.isArray(value) ? value.join(', ') : String(value),
      ]),
    );
  } finally {
    await probe.close();
  }
}

export async function registerSecurityHeaders(
  app: FastifyInstance,
  options: FastifyHelmetOptions,
): Promise<void> {
  await app.register(helmet, options);
}
