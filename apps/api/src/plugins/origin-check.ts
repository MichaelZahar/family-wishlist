import type { FastifyInstance } from 'fastify';

import { AppError } from './errors.js';

// CSRF-защита собственных роутов (research.md R-9, FR-033, N-SEC-13).

const MUTATING_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface OriginCheckOptions {
  // Origin приложения без завершающего слэша — `Config.appUrl`.
  appUrl: string;
}

// Регистрируется на корневом экземпляре до роутов: хук наследуют все вложенные плагины.
// `Referer` не учитывается: отсутствие `Origin` — отказ.
export function registerOriginCheck(app: FastifyInstance, { appUrl }: OriginCheckOptions): void {
  app.addHook('onRequest', (request, _reply, done) => {
    if (MUTATING_METHODS.has(request.method) && request.headers.origin !== appUrl) {
      done(new AppError('ORIGIN_NOT_ALLOWED'));
      return;
    }

    done();
  });
}
