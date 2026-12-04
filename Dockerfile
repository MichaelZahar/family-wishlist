# syntax=docker/dockerfile:1
# Образ сервиса (ADR-002, «Последствия: деплой»): API отдаёт /api и собранный web.

# Базовый образ закреплён по digest мультиархитектурного индекса node:26-slim; обновление —
# сменой digest (`docker buildx imagetools inspect node:26-slim`).
# pnpm — версия из package.json#packageManager через corepack. С Node.js 25 corepack не входит
# в состав Node.js и ставится из npm.
FROM node:26-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Store pnpm — в слое этапа build: пакеты не скачиваются заново, пока не меняются манифесты и
# lockfile (слой зависимостей кэшируется Docker). Кэш-монтирование BuildKit (`RUN --mount`) не
# используется: Railway требует в его id ID сервиса.
ENV PNPM_STORE_DIR=/pnpm/store
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install --global corepack@0.36.0 && corepack enable pnpm
WORKDIR /repo

FROM base AS build
# Сначала манифесты: слой зависимостей пересобирается только при их изменении.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --store-dir "$PNPM_STORE_DIR"

COPY . .

# Sentry web (D5): DSN и release встраиваются в бандл только на сборке web. DSN — публичный
# ключ, не секрет; в репозиторий не коммитится. Пустые — Sentry web выключен.
ARG SENTRY_WEB_DSN=""
ARG RAILWAY_GIT_COMMIT_SHA=""
RUN VITE_SENTRY_DSN="$SENTRY_WEB_DSN" VITE_SENTRY_RELEASE="$RAILWAY_GIT_COMMIT_SHA" pnpm build

# Тесты и помощники тестов не входят в образ.
RUN find apps/api/dist -name '*.test.*' -delete && rm -rf apps/api/dist/test

# Только production-зависимости API; @family-wishlist/shared — собранный dist (поле files).
RUN pnpm --filter @family-wishlist/api deploy --prod --store-dir "$PNPM_STORE_DIR" /out

FROM node:26-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS runtime
ENV NODE_ENV=production
ENV API_HOST=::
ENV WEB_DIST_DIR=/app/web
WORKDIR /app

# Файлы принадлежат root: процесс от пользователя node их не меняет.
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=build /repo/apps/api/drizzle ./drizzle
COPY --from=build /repo/apps/web/dist ./web

USER node
# Порт — PORT (Railway) либо API_PORT; по умолчанию 3000 (D3).
EXPOSE 3000
# Sentry инициализируется до загрузки сервера (D5).
CMD ["node", "--import", "./dist/instrument.js", "dist/server.js"]
