import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { organization } from '../db/schema/index.js';
import { AppError, registerErrorHandling } from '../plugins/errors.js';
import {
  createTestContext,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestContext,
} from './factories.js';
import { dbSnapshot, expectIsolated } from './isolation.js';

// T044. Источник: specs/001-auth-family/tasks.md T044; spec.md US6, FR-031; contracts/api.md,
// «Общие правила» («Ресурс другой семьи: 404 NOT_FOUND»); docs/nfr.md N-SEC-02.
// Помощник проверяется на роутах-образцах: настоящих роутов с параметром пути до US3 нет.
describe('T044 expectIsolated', () => {
  let ctx: TestContext;
  let app: FastifyInstance;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    app = Fastify();
    registerErrorHandling(app);

    // Образец верного роута: ресурс чужой семьи не найден, БД не тронута.
    app.get('/api/things/:id', () => {
      throw new AppError('NOT_FOUND');
    });
    // Утечка: ресурс чужой семьи отдан.
    app.get('/api/leaky/:id', (request) => ({ id: (request.params as { id: string }).id }));
    // Отказ не тем кодом: существование ресурса раскрыто.
    app.get('/api/forbidden/:id', () => {
      throw new AppError('FORBIDDEN');
    });
    // Ответ верный, но ресурс чужой семьи изменён до отказа.
    app.delete('/api/mutating/:id', async (request) => {
      await ctx.db
        .update(organization)
        .set({ name: 'Переименовано чужим' })
        .where(eq(organization.id, (request.params as { id: string }).id));

      throw new AppError('NOT_FOUND');
    });
    // `404` с данными сверх конверта.
    app.get('/api/chatty/:id', (request, reply) =>
      reply.code(404).send({
        error: {
          code: 'NOT_FOUND',
          message: `нет ресурса ${(request.params as { id: string }).id}`,
        },
      }),
    );
  });

  afterEach(async () => {
    await app.close();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function arrange() {
    const { a, b } = await createTwoFamilies(ctx);

    return { b, actorCookie: await sessionCookie(ctx, a.admin) };
  }

  it('T044 FR-031: 404 NOT_FOUND и неизменная БД → проверка проходит, возвращает ответ', async () => {
    const { b, actorCookie } = await arrange();

    const response = await expectIsolated({
      app,
      db: ctx.db,
      actorCookie,
      request: { method: 'GET', url: `/api/things/${b.family.id}` },
    });

    expect(response.statusCode).toBe(404);
  });

  it('T044: запрос уходит с cookie актора и заголовками теста', async () => {
    const { b, actorCookie } = await arrange();
    const seen: Record<string, unknown>[] = [];

    app.addHook('onRequest', (request, _reply, done) => {
      seen.push(request.headers);
      done();
    });

    await expectIsolated({
      app,
      db: ctx.db,
      actorCookie,
      request: {
        method: 'GET',
        url: `/api/things/${b.family.id}`,
        headers: { origin: ctx.config.appUrl },
      },
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ cookie: actorCookie, origin: ctx.config.appUrl });
  });

  it.each([
    ['200 с данными ресурса', '/api/leaky/'],
    ['403 FORBIDDEN вместо 404', '/api/forbidden/'],
    ['404 с текстом сверх кода', '/api/chatty/'],
  ])('T044 FR-031: %s → проверка падает', async (_title, prefix) => {
    const { b, actorCookie } = await arrange();

    await expect(
      expectIsolated({
        app,
        db: ctx.db,
        actorCookie,
        request: { method: 'GET', url: `${prefix}${b.family.id}` },
      }),
    ).rejects.toThrow();
  });

  it('T044 FR-031: 404 NOT_FOUND, но строка чужой семьи изменена → проверка падает', async () => {
    const { b, actorCookie } = await arrange();

    await expect(
      expectIsolated({
        app,
        db: ctx.db,
        actorCookie,
        request: { method: 'DELETE', url: `/api/mutating/${b.family.id}` },
      }),
    ).rejects.toThrow();

    const [row] = await ctx.db.select().from(organization).where(eq(organization.id, b.family.id));

    // Роут-образец действительно изменил строку: падение вызвано сравнением снимков.
    expect(row?.name).toBe('Переименовано чужим');
  });

  it('T044: dbSnapshot содержит строки всех таблиц и не зависит от порядка выборки', async () => {
    const { b } = await arrange();

    const first = await dbSnapshot(ctx.db);
    const second = await dbSnapshot(ctx.db);

    expect(second).toEqual(first);
    expect(Object.keys(first)).toEqual(
      expect.arrayContaining(['user', 'session', 'organization', 'member', 'profile']),
    );
    expect(first).not.toHaveProperty('__drizzle_migrations');
    expect(first.organization).toHaveLength(2);
    expect(JSON.stringify(first.organization)).toContain(b.family.id);
  });
});
