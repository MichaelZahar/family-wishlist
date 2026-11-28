import { performance } from 'node:perf_hooks';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from './test/app.js';
import {
  addMember,
  createFamily,
  createInvitation,
  resetDb,
  type TestUser,
} from './test/factories.js';
import type { TestResponse } from './test/http.js';

// T074. Источник: specs/001-auth-family/tasks.md T074; spec.md SC-010 — вход, регистрация
// и принятие приглашения отвечают за ≤ 1 с для 95% попыток при 50 одновременных пользователях;
// docs/nfr.md N-PERF-01, исключение для операций с хешированием пароля: p95 ≤ 1 с.
// В `pnpm test` файл не входит: `vitest.config.ts` включает его только при `RUN_PERF=1`. Запуск:
// `RUN_PERF=1 pnpm vitest run --project api performance`.
// Методика: запросы пачки уходят одновременно через `app.inject`; время запроса — от отправки
// до ответа, ожидание в очереди процесса входит. p95 — метод ближайшего ранга. Перед замером —
// один прогревающий запрос E-1: первое обращение создаёт контекст Better Auth и соединения пула.

const P95_LIMIT_MS = 1000;
const SIGN_IN_USERS = 50;
const WRITE_REQUESTS = 20;
const FAMILIES = 5;
const TEST_TIMEOUT_MS = 120_000;
// Фиктивный пароль только для тестов (C14).
const PASSWORD = 'perf-password-0001';

let ipSequence = 0;

// Лимиты: B-1 — 5 / мин на IP + email, E-1 и E-10 — на IP (R-7). Каждый запрос — со своего
// адреса: пачка проверяет время ответа, не лимиты.
function nextIp(): string {
  ipSequence += 1;

  return `198.18.${Math.floor(ipSequence / 250)}.${(ipSequence % 250) + 1}`;
}

type Sample = { status: number; ms: number };

function percentile(values: number[], share: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.max(1, Math.ceil(share * sorted.length));

  return sorted[rank - 1] ?? Number.NaN;
}

function summary(samples: Sample[]) {
  const times = samples.map((sample) => sample.ms);
  const round = (value: number) => Math.round(value);

  return {
    count: samples.length,
    min: round(Math.min(...times)),
    p50: round(percentile(times, 0.5)),
    p95: round(percentile(times, 0.95)),
    max: round(Math.max(...times)),
  };
}

describe('T074 время ответа входа, регистрации и принятия приглашения (SC-010; N-PERF-01, исключение для операций с хешированием пароля: p95 ≤ 1 с)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    // Прогрев вне замера.
    const warmUp = await post('/api/register', {
      email: 'perf-warm-up@example.test',
      password: PASSWORD,
      displayName: 'Warm up',
      familyName: 'Warm up',
      language: 'ru',
    });

    expect(warmUp.statusCode).toBe(201);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function post(url: string, payload: object): Promise<TestResponse> {
    return ctx.app.inject({
      method: 'POST',
      url,
      headers: { origin: ctx.config.appUrl },
      remoteAddress: nextIp(),
      payload,
    });
  }

  // Все запросы отправляются в одном тике; время каждого считается отдельно.
  async function burst(requests: (() => Promise<TestResponse>)[]): Promise<Sample[]> {
    return Promise.all(
      requests.map(async (request) => {
        const startedAt = performance.now();
        const response = await request();

        return { status: response.statusCode, ms: performance.now() - startedAt };
      }),
    );
  }

  function report(title: string, samples: Sample[]) {
    const result = summary(samples);

    // Числа замера — в вывод прогона: их переносят в `docs/process-log.md`. Данных запросов нет.
    console.info(`T074 ${title}: ${JSON.stringify(result)} мс`);

    return result;
  }

  it(
    'T074 SC-010: 50 одновременных POST /api/auth/sign-in/email для 50 разных аккаунтов — все 200, p95 ≤ 1 с',
    async () => {
      const users: TestUser[] = [];

      for (let index = 0; index < FAMILIES; index += 1) {
        const { family, admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

        users.push(admin);
        for (let seat = 1; seat < SIGN_IN_USERS / FAMILIES; seat += 1) {
          users.push(await addMember(ctx, family, { password: PASSWORD }));
        }
      }
      expect(users).toHaveLength(SIGN_IN_USERS);

      const samples = await burst(
        users.map(
          (user) => () =>
            post('/api/auth/sign-in/email', { email: user.email, password: user.password }),
        ),
      );
      const result = report('B-1 вход, 50 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(SIGN_IN_USERS).fill(200));
      expect(result.p95).toBeLessThanOrEqual(P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T074 SC-010: 20 одновременных POST /api/register (E-1) — все 201, p95 ≤ 1 с',
    async () => {
      const samples = await burst(
        Array.from(
          { length: WRITE_REQUESTS },
          (_, index) => () =>
            post('/api/register', {
              email: `perf-register-${index}@example.test`,
              password: PASSWORD,
              displayName: `Perf ${index}`,
              familyName: `Perf family ${index}`,
              language: 'ru',
            }),
        ),
      );
      const result = report('E-1 регистрация, 20 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(WRITE_REQUESTS).fill(201));
      expect(result.p95).toBeLessThanOrEqual(P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'T074 SC-010: 20 одновременных POST /api/invitations/accept (E-10) по 20 приглашениям — все 201, p95 ≤ 1 с',
    async () => {
      const { family, admin } = await createFamily(ctx, { admin: { password: PASSWORD } });
      const invitations = [];

      for (let index = 0; index < WRITE_REQUESTS; index += 1) {
        invitations.push(await createInvitation(ctx, family, admin));
      }

      const samples = await burst(
        invitations.map(
          (invitation, index) => () =>
            post('/api/invitations/accept', {
              token: invitation.token,
              email: `perf-accept-${index}@example.test`,
              password: PASSWORD,
              displayName: `Perf ${index}`,
              language: 'en',
            }),
        ),
      );
      const result = report('E-10 принятие приглашения, 20 одновременно', samples);

      expect(samples.map((sample) => sample.status)).toEqual(Array(WRITE_REQUESTS).fill(201));
      expect(result.p95).toBeLessThanOrEqual(P95_LIMIT_MS);
    },
    TEST_TIMEOUT_MS,
  );
});
