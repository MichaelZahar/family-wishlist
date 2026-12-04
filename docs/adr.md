# Family Wishlist — Architecture Decision Records

Каждая запись фиксирует одно решение: контекст, рассмотренные варианты, решение и последствия. Принятые ADR не переписываются. Если решение меняется, заводим новый ADR со статусом «Заменяет ADR-NNN». Прежде чем менять стек, хостинг или auth, агент ДОЛЖЕН сослаться на соответствующий ADR.

| ADR | Тема | Статус |
| --- | --- | --- |
| ADR-001 | Технический стек | Принят |
| ADR-002 | Хостинг | Принят |
| ADR-003 | Аутентификация и сессии | Принят |
| ADR-004 | Мультиарендность | Принят |
| ADR-005 | Доступ к вишлисту по ссылке | Принят |
| ADR-006 | Локальное окружение | Принят |
| ADR-007 | Границы Better Auth: приглашения, rate limit, открытые роуты | Принят · уточняет ADR-003 |

## ADR-001. Технический стек

**Статус:** принят · 2026-11-03

**Контекст.** Боевое веб-приложение: сервер на Node.js, клиент на React + TypeScript. Разработка агентами в Claude Code по SDD; FE- и BE-агенты работают параллельно → нужен явный контракт и минимум шагов, которые агент может забыть.

**Решение:**

| Слой | Выбор |
| --- | --- |
| Репозиторий | Монорепо, pnpm workspaces: `apps/api`, `apps/web`, `packages/shared` |
| Runtime | Node.js 26 LTS, TypeScript (ESM); pnpm ставится через `npm install -g pnpm` (Corepack не входит в Node ≥ 25) |
| API | Fastify + zod type provider |
| Контракт | zod-схемы в `packages/shared` → типы, валидация, OpenAPI |
| БД | PostgreSQL |
| ORM | Drizzle ORM + drizzle-kit (миграции), drizzle-zod |
| Frontend | React + Vite + TypeScript, TanStack Query, React Router |
| i18n | i18next + react-i18next; локали `ru`, `en` (N-UX-04) |
| Тесты | Vitest, inject/Supertest для API, Playwright для e2e |
| Качество | ESLint, Prettier, `tsc --noEmit`, husky + lint-staged |
| CI | GitHub Actions |

**Рассмотренные альтернативы:**

- **Prisma.** Отклонена: отдельный DSL и кодогенерация удлиняют цепочку «схема → контракт». Drizzle: схема на TS, drizzle-zod без генерации, SQL-подобные запросы проще ревьюить.
- **Express.** Нет валидации по схемам, инкапсуляции плагинов, структурированного логгера.
- **NestJS.** Избыточен для масштаба проекта.
- **MongoDB.** Данные сильно связаны; правила видимости — JOIN'ы и ограничения целостности. Гибкие атрибуты → `jsonb`.
- **Next.js.** SSR и SEO не нужны; отдельный Fastify даёт явную границу API.

**Последствия:**

- Версия Node закрепляется в `.nvmrc`, `package.json#engines`, CI `setup-node` и базовом Docker-образе. Node 26 LTS поддерживается до апреля 2029; Node 22 — только до апреля 2027.
- Источник истины: данные — Drizzle-схема; API — zod-схемы в `packages/shared`.
- Контракт меняет только агент `architect`.
- Нет шага кодогенерации ORM.

## ADR-002. Хостинг

**Статус:** принят · 2026-11-03

**Контекст.** Прод с первых недель (walking skeleton). Нагрузка семейная, бюджет минимальный, холодные старты нежелательны.

**Решение.** Railway: один сервис отдаёт API и собранный React; PostgreSQL в том же проекте. Деплой автоматически из `main` после зелёного CI.

**Рассмотренные альтернативы:**

- **Render Free + Neon.** $0, но холодные старты и два провайдера.
- **Render Starter + Render Postgres.** Фиксированная цена, managed-бэкапы, но дороже.
- **Heroku.** Нет бесплатного тарифа, ничего не добавляет к Render.
- **Fly.io.** Нет бесплатного тарифа для новых аккаунтов; edge не нужен.
- **Раздельный хостинг фронта и API.** Cookie на разных доменах → CORS и SameSite=None. Один домен проще и безопаснее.

**Последствия:**

- Оплата по потреблению, ~$5/мес; лимит расходов в Railway.
- Бэкапы Postgres на нас: ежедневный `pg_dump` во внешнее хранилище, проверка восстановления в фазе hardening.
- Конфигурация через env (`DATABASE_URL`, auth secret, `APP_URL`) + Dockerfile → переезд без правок кода.
- Миграции — отдельным шагом перед стартом сервера.

**Последствия: деплой** (фаза 3, 2026-11-28; решение не меняется):

| Предмет | Как устроено |
| --- | --- |
| Web из API | `@fastify/static`, каталог — `WEB_DIST_DIR`; не задана — статика выключена (dev, тесты) |
| Пути вне `/api` | `GET`/`HEAD`: файл каталога, иначе `index.html` (SPA-fallback); путь вне каталога не отдаётся. Прочие методы — `404` в конверте |
| `/api/*` без роута | `404 NOT_FOUND` в конверте, не `index.html` |
| `/assets/*` без файла | `404 NOT_FOUND` в конверте, не SPA-fallback |
| Кэш | `no-store` по умолчанию на всех ответах приложения, кроме статики web (`specs/001-auth-family/research.md`, R-23). Статика: `/assets/*` — `public, max-age=31536000, immutable`; `index.html` и fallback — `no-cache` |
| Заголовки (N-SEC-12) | `@fastify/helmet` на всех ответах; `Referrer-Policy: no-referrer` глобально; `Cross-Origin-Embedder-Policy` выключен; прочие — умолчания helmet |
| CSP | `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' <origin SENTRY_WEB_DSN>; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`. Без `unsafe-inline` и `unsafe-eval` |
| HSTS | `max-age=31536000; includeSubDomains`, без `preload`; только при `NODE_ENV=production` |
| Порт | `API_PORT`, иначе `PORT` (задаёт Railway); в образе `API_HOST=::` |
| Адрес клиента | За прокси Railway — заголовок `X-Real-IP` (`CLIENT_IP_HEADER`, без учёта регистра: `x-real-ip`, `X-Real-IP`; `specs/001-auth-family/research.md`, R-7) |
| Остановка | По `SIGTERM`/`SIGINT`: `app.close()`, затем закрытие пула БД |
| Адрес приложения | `https://<сервис>.up.railway.app`; свой домен — сменой `APP_URL` |

- Образ — `Dockerfile` в корне: несколько этапов, `node:26-slim` с закреплённым digest (`node:26-slim@sha256:…`), pnpm из `packageManager` через corepack, `pnpm install --frozen-lockfile`, `pnpm build`.
- Digest обновляется вручную при обновлении Node. TBD: автоматизация (Renovate или Dependabot).
- Итоговый этап: production-зависимости `apps/api`, `dist` API, `apps/api/drizzle`, `apps/web/dist`; без исходников и dev-зависимостей; пользователь не root.
- Env образа: `NODE_ENV=production`, `API_HOST=::`, `WEB_DIST_DIR`. Запуск — `node --import` модуля инициализации Sentry, затем сервер.
- `.dockerignore` исключает `node_modules`, `.git`, `.env*`, `dist`, отчёты тестов, `.claude`, `.specify`, `specs`, `docs`.
- Настройки сервиса Railway заданы в интерфейсе (Settings), не в репозитории: Config as Code (`railway.json`) у Railway устарел, новые сервисы с 2026-08-28 подключить его не могут. Infrastructure as Code нет.

| Настройка сервиса | Значение |
| --- | --- |
| Source | Репозиторий, ветка `main`, автодеплой при push, «Wait for CI» включён; Root Directory пусто |
| Build | Builder — Dockerfile, путь `Dockerfile`; Custom Build Command пусто; Watch Paths пусто |
| Deploy | Custom Start Command пусто (`CMD` из `Dockerfile`); pre-deploy step — `node dist/db/migrate-cli.js`; Healthcheck Path — `/api/health`; Restart Policy — On Failure, 10 попыток |
| Networking | Публичный домен `*.up.railway.app`, порт 3000 |
| Тариф | Hobby, лимит расходов задан |

- ⚠️ Настройки вне репозитория: при пересоздании сервиса их ДОЛЖНО восстановить по этой таблице и таблице переменных ниже. Изменение настройки в интерфейсе — в том же PR правка этого раздела.
- CI: `pnpm audit --audit-level high` после установки (N-SEC-15); `docker build .` в том же job; `timeout-minutes: 20`.
- Sentry (N-OBS-02): два проекта — API (`@sentry/node`) и web (`@sentry/react`). Без DSN выключен: локально, в тестах, в CI.

| Sentry | API | Web |
| --- | --- | --- |
| Включение | `SENTRY_DSN` | `VITE_SENTRY_DSN` из Docker `ARG SENTRY_WEB_DSN` на сборке web |
| `release` | `SENTRY_RELEASE`, иначе `RAILWAY_GIT_COMMIT_SHA` | `VITE_SENTRY_RELEASE` из `ARG RAILWAY_GIT_COMMIT_SHA` |
| `environment` | `NODE_ENV` | `import.meta.env.MODE` |
| Что уходит | Только ошибки с ответом `5xx` (`INTERNAL_ERROR`) | Ошибки приложения, `Sentry.ErrorBoundary` вокруг приложения |
| Выключено | PII, трассировка, профилирование | PII, Replay, трассировка |
| Очистка (C14, N-PRV-03) | Cookie, заголовки запроса, тело, query, `user`; текст ошибки — по R-21 | Фрагмент `#…` и query `?…` во всех URL; тела запросов и ответов; аргументы `console` |

- API: `dataCollection` — `userInfo`, `cookies`, `httpHeaders`, `urlQueryParams`, `stackFrameVariables`, `databaseQueryData` — `false`; `httpBodies: []`.
- Web: текст ошибки очищается — URL без `?…` и `#…`, email маскируется.
- ⚠️ Встроенная интеграция Fastify в `@sentry/node` МОЖЕТ отправить 5xx второй раз (R9). Не проверено: проверка — по первой реальной ошибке на проде.
- DSN — публичный ключ, но в репозиторий не коммитится.

| Переменная Railway | Значение |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `BETTER_AUTH_SECRET` | ≥ 32 символа |
| `APP_URL` | `https://${{RAILWAY_PUBLIC_DOMAIN}}` |
| `CLIENT_IP_HEADER` | `x-real-ip` |
| `SENTRY_DSN`, `SENTRY_WEB_DSN` | DSN проектов API и web |

- Переменные задаёт пользователь в Railway; шаблон — `.env.example`.
- Бэкапы Postgres — фаза 5 (N-BAK-01).
- Sentry: регион EU; в настройках проектов включены data scrubbing и запрет хранения IP, у web-проекта задан Allowed Domains.
- UptimeRobot: монитор `/api/health` раз в 5 минут (N-AVL-02).

**Последствия: первый деплой** (2026-12-04):

- Railway при подключении монорепо создал два сервиса (`@family-wishlist/api`, `@family-wishlist/web`) с Watch Paths и Custom Start Command `pnpm --filter @family-wishlist/api start`. Сервис web удалён, поля очищены.
- Watch Paths давали деплой SKIPPED («No changes to watched files»); стартовая команда — «executable pnpm could not be found»: в образе pnpm нет.
- Railway отклоняет `RUN --mount=type=cache` без префикса `s/<service-id>-` в id; cache mount убраны из `Dockerfile` (PR #5).
- ✅ Проверено на проде: `/api/health`; HTTP → HTTPS `301`; CSP, HSTS, `Referrer-Policy`; кэш; SPA-fallback; `404` в конверте; smoke — регистрация, приглашение, вход.
- ✅ Подменённый клиентом `X-Real-IP` не обходит лимит: разные поддельные значения попадают в один счётчик. Лимит по реальному адресу проверен с двух сетей (R-7).
- ⚠️ Не проверено: двойной отчёт 5xx в Sentry (R9) — по первой реальной ошибке.
- ⚠️ Принятый риск: в runtime-образ попадают пакеты, не нужные приложению, — около 70 из 180 МБ `node_modules`:
  - peer-зависимости `better-auth`: `drizzle-kit`, `tsx`, `esbuild`, `react`, `react-dom`;
  - зависимости `@sentry/node`: `@sentry/bundler-plugins` (CLI `sentry`), `dotenv`.
- postinstall у них не выполняется: `allowBuilds` — только `esbuild`. При RCE они дают готовые инструменты; `node` в образе есть и без них.
- Пересмотр — при смене версии `better-auth` или `@sentry/node` либо если размер образа станет проблемой.

## ADR-003. Аутентификация и сессии

**Статус:** принят · 2026-11-03

**Контекст.** Роли admin/member в семье, приглашения, cookie-сессии на одном домене, детские профили без логина. Security-критичный код не пишем агентами с нуля.

**Решение.** Better Auth внутри Fastify-сервера, данные в нашей Postgres через Drizzle-адаптер.

| Вопрос | Решение |
| --- | --- |
| Библиотека | Better Auth, Drizzle-адаптер, таблицы auth в общей схеме и миграциях |
| Семья и роли | Плагин `organization`: семья = организация, роли admin/member, приглашения; активная семья в сессии |
| Сессии | В БД; cookie `httpOnly` + `Secure` + `SameSite=Lax`; 30 дней, скользящее продление |
| Вход (MVP) | Email + пароль |
| Вход через Google | Could (PRD F13), OAuth-провайдер Better Auth |
| Приглашения | Ссылка с токеном, 7 дней; admin отправляет вручную |
| Сброс пароля | MVP: ссылку генерирует admin. С email-уведомлениями (PRD F10) — самостоятельно |
| Подтверждение email | Не требуется в MVP |
| Защита | Rate limit на вход, регистрацию, приглашения; Origin + SameSite против CSRF |
| Проверка прав | Модуль `authz` в API; тесты по матрице прав |

**User и Profile:**

- `User` — тот, кто логинится (таблицы Better Auth).
- `Profile` — член семьи, владелец желаний. Взрослый связан с `User`; детский: `user_id = null`, задан `managed_by_profile_id`.
- Желания, вишлисты и брони привязаны к `Profile`.

**Рассмотренные альтернативы:**

- **Своя реализация.** Много security-кода от агентов.
- **Clerk, Auth0, Supabase Auth.** Vendor lock-in, лимиты, данные вне нашей БД.
- **JWT в localStorage.** Уязвим к XSS, сложный отзыв.

**Последствия:**

- Агенты пишут правила доступа, а не криптографию.
- Флаги плагинов сверяем с исходниками Better Auth.
- `security-reviewer` проверяет каждую фичу, затрагивающую `authz`.

## ADR-004. Мультиарендность

**Статус:** принят · 2026-11-03

**Контекст.** UI MVP — одна семья; позже несколько семей на аккаунт (PRD F12).

**Решение.** Каждая доменная таблица содержит `family_id`. Фильтр по активной семье применяется централизованно в слое доступа к данным и `authz`.

**Рассмотренные альтернативы:**

- **Одна семья на инстанс.** F12 потребует миграции всех таблиц.
- **Схема/БД на семью.** Избыточно.
- **Row-Level Security.** Усложняет пулинг и отладку; можно добавить позже вторым рубежом.

**Последствия:**

- `family_id` = id организации Better Auth.
- Тест «данные другой семьи недоступны» на каждый эндпоинт (IDOR).

## ADR-006. Локальное окружение

**Статус:** принят · 2026-11-12

**Контекст.** Нужен быстрый цикл разработки на Mac для человека и агентов, паритет с продом по БД и параллельная работа агентов в нескольких git worktree.

**Решение:**

| Компонент | Как запущен |
| --- | --- |
| Контейнерная среда | Docker Desktop for Mac |
| Postgres | Docker Compose, `postgres:17` (версия = прод) |
| API (Fastify) | Нативно, `tsx watch` |
| Web (Vite) | Нативно, dev-сервер с HMR; прокси `/api` → API (один origin, как в проде) |
| Тесты | Vitest против отдельной тестовой БД; Playwright локально |
| Worktree | Один контейнер Postgres; БД `wishlist_<branch>` и порты API/Vite — на каждый worktree, через `.env.local` |

Команды: `pnpm db:up`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm dev`, `pnpm test`, `pnpm e2e`, `pnpm wt:new <feature>`.

**Контуры проверки:** локально (секунды) → CI на PR с Postgres-сервисом (минуты) → прод на Railway после merge. Preview-окружения Railway на PR — TBD: после фазы 3.

**Рассмотренные альтернативы:**

- **API и web в контейнерах.** Медленный watch из-за файловой синхронизации на Mac, сложнее отладка. Контейнер API — только для прода (Dockerfile, ADR-002).
- **Проверка через деплой.** Цикл в минуты вместо секунд.
- **OrbStack, Colima.** Легче Docker Desktop; выбран Docker Desktop как знакомый инструмент.
- **Postgres через Homebrew.** Нет изоляции и паритета версий, сложнее сброс.

**Последствия:**

- Агент НЕ ДОЛЖЕН запускать миграции и тесты против чужой БД worktree.
- Сброс окружения: `docker compose down -v` + `pnpm db:up && pnpm db:migrate && pnpm db:seed`.
- Dev-контейнер для автономных агентов — TBD, фаза 4.

## ADR-005. Доступ к вишлисту по ссылке

**Статус:** принят · 2026-11-12

**Контекст.** Гость без аккаунта открывает вишлист по ссылке, видит «занято» и бронирует с именем (R-LST-04…05, R-RES-04…05). Ссылку можно отозвать, и отзыв действует сразу (N-SEC-06). Токен в URL может утечь через Referer, логи, историю браузера.

**Решение:**

| Вопрос | Решение |
| --- | --- |
| URL | `https://<app>/s/<token>` |
| Токен | 32 случайных байта (256 бит), base64url. В `ShareLink.token_hash` — SHA-256 (D-08). Поиск по хешу |
| Активные ссылки | ≤ 1 на вишлист. «Новая ссылка» = отзыв старой + выпуск новой |
| Сессия гостя | Без cookie и без сессии: токен передаётся в каждом запросе `/api/public/s/:token/...`, проверяется каждый раз → отзыв мгновенный |
| API | Отдельный префикс `/api/public/*`: не читает cookie сессии, свои rate limits (N-SEC-07), свои DTO |
| Субъект `authz` | `{ kind: "guest", shareLinkId, wishlistId }`. Права — колонка «Гость» в `permissions.md` |
| Что видит гость | Название вишлиста, отображаемое имя владельца, желания, «занято» без имени (R-RES-05). Ничего больше о семье (N-PRV-05) |
| Гостевая бронь | `guest_name` 1–50 символов. В ответ — токен брони (256 бит), в БД хеш (`guest_token_hash`). Клиент хранит его в `localStorage` → гость может отменить бронь из того же браузера. Токен потерян → отменяет только admin |
| Защита токена | На `/s/*` и `/api/public/*`: `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`, `Cache-Control: no-store`. Путь с токеном маскируется в логах и Sentry (N-PRV-03) |
| Архив | Когда вишлист уходит в архив (R-HIS-01), ссылка отзывается автоматически |
| Пользователь семьи по ссылке | Видит гостевой интерфейс + подсказку «открыть в приложении»; права гостя, не члена семьи |

**Рассмотренные альтернативы:**

- **Аккаунты для гостей.** Non-goal PRD.
- **Magic link по email.** Нужен email-сервис (F10) и лишний шаг для гостя.
- **Подписанный токен (JWT) без записи в БД.** Нельзя отозвать мгновенно.
- **Cookie-сессия гостя после первого открытия.** Сложнее отзыв и CSRF-модель; выигрыш небольшой.

**Последствия:**

- Каждый публичный запрос — поиск по хешу токена; индекс на `ShareLink.token_hash`.
- `authz` получает третий тип субъекта (пользователь, управляющий, гость); тесты колонки «Гость» обязательны (N-SEC-01).
- Логирование и Sentry ДОЛЖНЫ иметь фильтр, маскирующий токены в путях.

## ADR-007. Границы Better Auth: приглашения, rate limit, открытые роуты

**Статус:** принят · 2026-11-14 · уточняет ADR-003

**Контекст.** ADR-003 отдаёт приглашения и защиту от перебора Better Auth. Сверка с документацией и исходниками `better-auth@1.7.23` (`specs/001-auth-family/research.md`) показала три расхождения с требованиями F1:

| Требование | Поведение библиотеки |
| --- | --- |
| Приглашение — ссылка без привязки к email (R-AUTH-02, R-AUTH-03) | Плагин `organization` требует email при создании и совпадения email при принятии; опции отключения нет |
| Лимит входа на пару IP + email (`nfr.md`, Rate limit) | Ключ встроенного лимитера — только IP + путь |
| Регистрация только с созданием семьи (R-AUTH-01); права только через `authz` (N-SEC-01) | Эндпоинты `/sign-up/email`, `/request-password-reset`, `/organization/*` доступны любому клиенту |

**Решение:**

| Вопрос | Решение |
| --- | --- |
| Что остаётся в Better Auth | Аккаунты, пароли, сессии, семья (`organization`), роли (`member.role`), токены сброса пароля |
| Приглашения | Собственная таблица `family_invitation` и собственные роуты. Таблица `invitation` плагина не используется |
| Токен приглашения | 32 случайных байта, base64url; в БД — SHA-256, поиск по хешу (как ADR-005, D-08) |
| Вступление | Сервер вызывает `signUpEmail`, затем серверный `addMember`; профиль создаётся в хуке `afterAddMember` |
| Регистрация с семьёй | Собственный роут: `signUpEmail` → `createOrganization` → активная семья сессии. Сбой после создания аккаунта откатывается удалением аккаунта |
| Ссылка сброса от admin | Собственный роут проверяет права и вызывает `requestPasswordReset`; токен перехватывается в `sendResetPassword`, письмо не отправляется. Прежние токены участника удаляются перед выпуском |
| Rate limit | `@fastify/rate-limit`, хранилище в памяти; встроенный лимитер выключен |
| Открытые роуты Better Auth | Только `POST /sign-in/email`, `POST /sign-out`, `GET /get-session`, `POST /reset-password`. Остальные пути `/api/auth/*` — `404` |
| CSRF на собственных роутах | Хук Fastify: `Origin` изменяющего запроса = `APP_URL` (N-SEC-13) |
| Токены в ссылках | Во фрагменте: `/invite#<token>`, `/reset-password#<token>`; на сервер — в теле `POST` (N-PRV-03) |

**Рассмотренные альтернативы:**

- **Приглашение плагина, создаваемое в момент принятия на введённый email.** Обход проверки двумя лишними шагами; свой токен ссылки всё равно нужен.
- **Email приглашённого задаёт admin.** Меняет R-AUTH-02 и R-AUTH-03; опечатка admin блокирует вступление.
- **Плагин `admin`, `setUserPassword`.** Требует глобальной роли над всеми семьями, не завершает сессии, пароль участника знает admin.
- **Встроенный лимитер + свой счётчик только для входа.** Два механизма с разным поведением и разными ответами.
- **`disabledPaths` вместо списка разрешённых путей.** Не подтверждено, что серверные вызовы `auth.api.*` при нём работают; список разрешённых закрывает и будущие эндпоинты плагинов.

**Последствия:**

- Собственный security-код ограничен генерацией и хешированием токена приглашения стандартной библиотекой Node.js. Хеширование паролей и сессии остаются в Better Auth (N-SEC-04).
- `security-reviewer` проверяет роуты приглашений, регистрации и выпуска ссылки сброса.
- Лимиты в памяти действуют, пока сервис один (ADR-002). Второй экземпляр потребует общего хранилища.
- Новый роут Better Auth открывается только правкой списка разрешённых путей и записью в спеке фичи.
- Подтверждение email (F10) добавит строки в `verification`: условие удаления прежних токенов сброса придётся сузить.
- Обновление Better Auth — отдельная задача с прогоном тестов на `401`, `409`, `410`, `429` и завершение сессий.
