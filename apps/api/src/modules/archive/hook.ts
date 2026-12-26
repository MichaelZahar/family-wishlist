import type { FastifyInstance } from 'fastify';

import { reportUnhandled, type ReportError } from '../../plugins/errors.js';
import type { Archive } from './settle.js';

// Переход в архив до обработчика (specs/011-gift-history/research.md, R-3; FR-001, FR-004): ответ на любой
// запрос с сессией — уже после перехода. Гость — в resolveGuest и resolveReservationGuest.

declare module 'fastify' {
  interface FastifyContextConfig {
    // Роут вишлистов, желаний, броней, доступов и ленты не читает и не меняет: при сбое перехода
    // отвечает как обычно (S-1). Не задан — `500`. Перечень — modules/archive/coverage.test.ts.
    archive?: 'optional';
  }
}

export interface ArchiveHookDeps {
  archive: Archive;
  reportError?: ReportError | undefined;
}

// Вызывается после registerSession: нужен `request.actor`. Отказ `Origin` идёт раньше. Путь — шаблон
// роута, а не адрес запроса: кодирование адреса хук не обходит (S-1). У статики он не под `/api/`, у
// запроса без роута не задан.
export function registerArchive(
  app: FastifyInstance,
  { archive, reportError }: ArchiveHookDeps,
): void {
  app.addHook('onRequest', async (request) => {
    const { url, config } = request.routeOptions;
    if (!url?.startsWith('/api/') || config.session !== undefined || !request.actor) return;

    try {
      await archive.settle(request.actor.familyId);
    } catch (error) {
      if (config.archive !== 'optional') throw error;
      reportUnhandled(error, request.log, reportError);
    }
  });
}
