import { APP_INFO } from '@family-wishlist/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from './test/app.js';

describe('buildApp', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('отвечает 404 на неизвестный путь', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/unknown' });

    expect(response.statusCode).toBe(404);
  });

  it('видит пакет shared', () => {
    expect(APP_INFO.name).toBe('Family Wishlist');
  });
});
