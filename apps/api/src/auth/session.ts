import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { Actor, Role } from '../authz/policy.js';
import type { Db } from '../db/client.js';
import { member, profile } from '../db/schema/index.js';
import { AppError } from '../plugins/errors.js';
import { type Auth, SESSION_EXPIRES_IN_SECONDS, SESSION_UPDATE_AGE_SECONDS } from './auth.js';

// Сессия → актор (T019). Семья актора — только активная семья сессии (ADR-004, R-18).

// Режим хука сессии на роуте. Не задан — сессия читается и продлевается (R-8).
//   read — читается без продления: роуты /api/auth/*, cookie там выставляет сам Better Auth;
//   skip — не читается вовсе: GET /api/health (N-AVL-02).
export type SessionMode = 'read' | 'skip';

declare module 'fastify' {
  interface FastifyRequest {
    // Актор текущего запроса; `null` — сессии или участия нет. Объявляет и заполняет этот модуль,
    // остальные только читают.
    actor: Actor | null;
  }

  interface FastifyContextConfig {
    session?: SessionMode;
  }
}

export interface SessionDeps {
  auth: Auth;
  db: Db;
}

interface ResolvedSession {
  actor: Actor | null;
  // Строки `Set-Cookie` продлённой сессии; пусто, если Better Auth срок не обновлял.
  cookies: string[];
}

const NO_SESSION: ResolvedSession = { actor: null, cookies: [] };

function isRole(value: string): value is Role {
  return value === 'admin' || value === 'member';
}

function toHeaders(request: FastifyRequest): Headers {
  const headers = new Headers();
  const { cookie } = request.headers;

  // Сессию определяет только cookie; прочие заголовки в Better Auth не передаются.
  if (cookie !== undefined) headers.set('cookie', cookie);

  return headers;
}

const SECOND_MS = 1000;

// То же условие, по которому сессию продлевает Better Auth: с последнего продления
// (`expires_at` − срок сессии) прошло не меньше `updateAge` (R-8).
function isRenewalDue(expiresAt: Date): boolean {
  const dueAt =
    expiresAt.getTime() - (SESSION_EXPIRES_IN_SECONDS - SESSION_UPDATE_AGE_SECONDS) * SECOND_MS;

  return dueAt <= Date.now();
}

// `refresh: true` — сессия старше `updateAge` продлевается, её cookie возвращается (R-8).
// Сессия сначала читается без продления; продлевается она отдельным вызовом и только когда актор
// получен: сессия аккаунта без участия не продлевается и `Set-Cookie` не получает.
async function resolveSession(
  request: FastifyRequest,
  { auth, db }: SessionDeps,
  { refresh }: { refresh: boolean },
): Promise<ResolvedSession> {
  if (request.headers.cookie === undefined) return NO_SESSION;

  const current = await auth.api.getSession({
    headers: toHeaders(request),
    query: { disableRefresh: true },
  });
  // Без сессии cookie не передаются: очистку негодной cookie выполняет B-3.
  if (!current) return NO_SESSION;

  const userId = current.user.id;
  const familyId = current.session.activeOrganizationId;
  if (!familyId) return NO_SESSION;

  const [row] = await db
    .select({ profileId: profile.id, role: member.role })
    .from(member)
    .innerJoin(
      profile,
      and(eq(profile.userId, member.userId), eq(profile.familyId, member.organizationId)),
    )
    .where(and(eq(member.userId, userId), eq(member.organizationId, familyId)))
    .limit(1);

  if (!row || !isRole(row.role)) return NO_SESSION;

  const actor: Actor = { userId, profileId: row.profileId, familyId, role: row.role };
  if (!refresh || !isRenewalDue(current.session.expiresAt)) return { actor, cookies: [] };

  const renewed = await auth.api.getSession({ headers: toHeaders(request), returnHeaders: true });

  return { actor, cookies: renewed.headers.getSetCookie() };
}

// `null`: нет сессии, нет активной семьи, нет участия именно в активной семье или нет профиля.
// Единственная семья аккаунта в обход активной семьи сессии не подставляется (N-SEC-02).
// Только чтение: сессию продлевает хук `registerSession`, у него есть ответ для `Set-Cookie`.
export async function getActor(request: FastifyRequest, deps: SessionDeps): Promise<Actor | null> {
  const { actor } = await resolveSession(request, deps, { refresh: false });

  return actor;
}

// Хук заполняет `request.actor` и запрос не отклоняет. Сессия продлевается на любом запросе
// с её cookie, по которой получен актор; `Set-Cookie` продлённой сессии уходит в ответ этого же
// запроса (FR-015, R-8).
// `onRequest` идёт раньше `preHandler`, в котором считает лимиты `registerRateLimit`, поэтому
// порядок регистрации этих двух плагинов не важен (R-7).
export function registerSession(app: FastifyInstance, deps: SessionDeps): void {
  if (!app.hasRequestDecorator('actor')) {
    app.decorateRequest('actor', null);
  }

  app.addHook('onRequest', async (request, reply) => {
    const mode = request.routeOptions.config.session;
    if (mode === 'skip') return;

    const { actor, cookies } = await resolveSession(request, deps, { refresh: mode !== 'read' });

    request.actor = actor;
    // Массив: каждая cookie — отдельным заголовком. Заголовок сохраняется и при ошибке роута.
    if (cookies.length > 0) reply.header('set-cookie', cookies);
  });
}

export function requireActor(request: FastifyRequest): Actor {
  if (!request.actor) {
    throw new AppError('UNAUTHENTICATED');
  }

  return request.actor;
}
