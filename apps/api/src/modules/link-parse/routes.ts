import { linkParseRequestSchema, linkParseResultSchema } from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { requireActor } from '../../auth/session.js';
import { assertCan } from '../../authz/policy.js';
import type { ResolveHost } from '../../outbound/safe-fetch.js';
import { limitByUser } from '../../plugins/rate-limit.js';
import type { PageReader } from '../../outbound/page-reader.js';
import { createLinkAssist } from './assist.js';
import { parseLink } from './parse.js';

// W-6 · POST /api/wishes/parse (specs/004-link-parsing/contracts/api.md; research.md R-1…R-3).
// Порядок отказов: Origin (хук) → 400 по телу (схема) → 429 (preHandler) → 401 → 403 → разбор.
// До assertCan нет DNS-запросов, исходящих запросов и чтения БД (C19). Роут не читает и не
// пишет БД (FR-008). Ответ — LinkParseResult на любой исход разбора, полей брони нет (C13).

// R-1: тело — `{ url }`, url ≤ 2048 символов; больше 8 КБ — 400 VALIDATION_ERROR, fields: [].
const BODY_LIMIT_BYTES = 8 * 1024;
// R-3, docs/nfr.md, раздел 2: 30 разборов в минуту на пользователя.
const PARSE_LIMIT = 30;
const PARSE_WINDOW = '1 minute';

export interface LinkParseRoutesOptions {
  allowLoopback: boolean;
  resolveHost: ResolveHost;
  /** Чтение страницы через Claude (ADR-020); не задано — только обычный разбор. */
  pageReader?: PageReader | undefined;
}

export const linkParseRoutes: FastifyPluginCallbackZod<LinkParseRoutesOptions> = (
  app,
  { allowLoopback, resolveHost, pageReader },
  done,
) => {
  const service = pageReader && createLinkAssist(pageReader);

  app.post(
    '/api/wishes/parse',
    {
      bodyLimit: BODY_LIMIT_BYTES,
      schema: { body: linkParseRequestSchema, response: { 200: linkParseResultSchema } },
      config: { archive: 'optional', rateLimit: limitByUser(PARSE_LIMIT, PARSE_WINDOW) },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishPool.edit');

      // R-11: до страницы доходит только `Accept-Language`; проверяет его safeFetch.
      const { result } = await parseLink(request.body.url, {
        allowLoopback,
        resolveHost,
        acceptLanguage: request.headers['accept-language'],
        // R-20: запись `link_parse` с `reqId` запроса.
        log: request.log,
        assist: service && { service, userId: actor.userId },
      });

      return result;
    },
  );

  done();
};
