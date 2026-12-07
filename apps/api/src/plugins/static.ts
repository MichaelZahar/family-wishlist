import { relative, resolve, sep } from 'node:path';

import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { isUnderPath, keepCacheControl } from './errors.js';

// Статика web из API (ADR-002, «Последствия: деплой»; D1). Каталог — `Config.webDistDir`.
// `GET`/`HEAD` вне `/api`: файл каталога, иначе `index.html` (SPA-fallback). `/api/*` без роута
// и прочие методы — `404` в конверте (plugins/errors.ts).

const INDEX_FILE = 'index.html';
const ASSETS_DIR = 'assets';
// Имена файлов `/assets/*` содержат хеш содержимого (сборка Vite): файл не меняется.
const ASSETS_CACHE = 'public, max-age=31536000, immutable';
// `index.html` ссылается на текущие имена файлов: браузер проверяет его при каждом открытии.
const INDEX_CACHE = 'no-cache';
// Гостевая страница: токен ссылки — во фрагменте адреса (specs/006-wishlist-access/research.md,
// R-14, S-6; ADR-009). Путь сравнивается раскодированным и с учётом регистра, как маршрут web.
const GUEST_PAGE_PATH = '/s';

function cacheControlFor(root: string, filePath: string): string {
  const [first] = relative(root, filePath).split(sep);

  return first === ASSETS_DIR ? ASSETS_CACHE : INDEX_CACHE;
}

// Маршруты — по одному на файл каталога на момент запуска (`wildcard: false`): путь, которого
// нет в списке, до файловой системы не доходит. Обход каталога (`..` и кодированные варианты)
// получает SPA-fallback.
export async function registerStatic(app: FastifyInstance, webDistDir: string): Promise<void> {
  const root = resolve(webDistDir);

  await app.register(fastifyStatic, {
    root,
    prefix: '/',
    wildcard: false,
    index: [INDEX_FILE],
    serveDotFiles: false,
    cacheControl: false,
    // Вызывается и для `reply.sendFile` из `spaFallback` (@fastify/static 11.0.0). Для `/s` и путей
    // под ним `keepCacheControl` не вызывается: глобальный хук ставит `no-store` (FR-028, R-14).
    setHeaders: (reply, filePath) => {
      if (isUnderPath(reply.request.url, GUEST_PAGE_PATH)) {
        reply.header('x-robots-tag', 'noindex');
        return;
      }

      reply.header('cache-control', cacheControlFor(root, filePath));
      keepCacheControl(reply);
    },
  });
}

// SPA-fallback для not-found: `index.html` на `GET`/`HEAD` вне `/api` и `/assets`. Путь
// сравнивается раскодированным, как его видит маршрутизатор (S-1). Отсутствующий файл
// `/assets/*` (старый бандл после деплоя) — `404`, не `index.html` (R8). `undefined` — запрос
// не подходит, отвечает конверт `404` с `no-store`.
export function spaFallback(request: FastifyRequest, reply: FastifyReply): unknown {
  if (request.method !== 'GET' && request.method !== 'HEAD') return undefined;
  if (isUnderPath(request.url, '/api') || isUnderPath(request.url, `/${ASSETS_DIR}`)) {
    return undefined;
  }

  return reply.sendFile(INDEX_FILE);
}
