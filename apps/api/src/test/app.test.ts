import type { ErrorEnvelope } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from './app.js';
import { createFamily, resetDb } from './factories.js';

// T022. Источник: specs/001-auth-family/tasks.md T022; research.md R-5.
describe('T022 createTestApp', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('T022: GET /api/health → 200', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('T022 B-1, R-18: пользователь из фабрики входит через app.inject → 200, cookie сессии, актор в активной семье', async () => {
    const { family, admin } = await createFamily(ctx);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      headers: { origin: ctx.config.appUrl },
      payload: { email: admin.email, password: admin.password },
    });
    const cookie = response.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
    const current = await ctx.auth.api.getSession({ headers: new Headers({ cookie }) });

    expect(response.statusCode).toBe(200);
    expect(response.cookies.some(({ name }) => name.endsWith('session_token'))).toBe(true);
    expect(current?.user.id).toBe(admin.userId);
    expect(current?.session.activeOrganizationId).toBe(family.id);
  });

  it('T022 R-5: закрытый путь Better Auth → 404 NOT_FOUND', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: ctx.config.appUrl },
      payload: { email: 'intruder@example.test', password: 'closed-route-password-01', name: 'X' },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json<ErrorEnvelope>().error.code).toBe('NOT_FOUND');
  });
});
