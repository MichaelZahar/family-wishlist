import type { ErrorEvent } from '@sentry/react';
import { describe, expect, it } from 'vitest';

import { scrubBreadcrumb, scrubEvent } from './scrub';

// D5 (фаза 3, деплой; N-OBS-02, C14): `beforeSend` и `beforeBreadcrumb` Sentry web. Из всех URL
// (адрес страницы, навигация, fetch/xhr) удаляются фрагмент `#…` и query `?…`: токены
// приглашения и сброса живут во фрагменте (R-3). Тела запросов и ответов не отправляются;
// breadcrumbs `console` — без аргументов. Значения фиктивные (C14).

const INVITE_TOKEN = 'invite-token-secret-000000000000000000001';
const RESET_TOKEN = 'reset-token-secret-0000000000000000000001';
const QUERY_SECRET = 'query-secret-value-0001';
const BODY_SECRET = 'body-secret-value-0001';
const CONSOLE_SECRET = 'console-secret-value-0001';
const ORIGIN = 'https://app.example.test';

// Поля тела запроса и ответа, которые мог бы добавить SDK или интеграция.
const BODY_KEYS = ['body', 'request_body', 'response_body', 'requestBody', 'responseBody'];
// Безопасные поля http-breadcrumb, которые остаются.
const HTTP_DATA_KEYS = ['method', 'url', 'status_code', 'request_body_size', 'response_body_size'];

type Crumb = {
  type?: string;
  category?: string;
  message?: string;
  level?: string;
  data?: Record<string, unknown>;
};

type WebEvent = {
  request?: {
    url?: string;
    headers?: Record<string, string>;
    query_string?: unknown;
    data?: unknown;
  };
  breadcrumbs?: Crumb[];
};

function crumb(input: Crumb): Crumb {
  return scrubBreadcrumb(input) as Crumb;
}

function expectNoSecrets(value: unknown) {
  const serialized = JSON.stringify(value);

  for (const secret of [INVITE_TOKEN, RESET_TOKEN, QUERY_SECRET, BODY_SECRET, CONSOLE_SECRET]) {
    expect(serialized).not.toContain(secret);
  }
}

function makeEvent(): WebEvent {
  return {
    request: {
      url: `${ORIGIN}/invite?ref=${QUERY_SECRET}#token=${INVITE_TOKEN}`,
      headers: {
        'User-Agent': 'test-agent',
        Referer: `${ORIGIN}/reset-password?x=${QUERY_SECRET}#token=${RESET_TOKEN}`,
      },
      query_string: `ref=${QUERY_SECRET}`,
      data: { password: BODY_SECRET },
    },
    breadcrumbs: [
      {
        category: 'navigation',
        data: { from: `/invite#token=${INVITE_TOKEN}`, to: `/reset-password#token=${RESET_TOKEN}` },
      },
      {
        type: 'http',
        category: 'fetch',
        data: {
          method: 'POST',
          url: `/api/invitations/lookup?t=${QUERY_SECRET}#token=${INVITE_TOKEN}`,
          status_code: 200,
          body: BODY_SECRET,
        },
      },
      {
        category: 'console',
        level: 'error',
        message: `failed ${CONSOLE_SECRET}`,
        data: { arguments: ['failed', CONSOLE_SECRET], logger: 'console' },
      },
    ],
  };
}

describe('D5 web scrubEvent (beforeSend)', () => {
  it('D5: адрес страницы — без фрагмента и query', () => {
    const scrubbed = scrubEvent(makeEvent()) as WebEvent;

    expect(scrubbed.request?.url).toBe(`${ORIGIN}/invite`);
    expect(scrubbed.request?.query_string).toBeUndefined();
  });

  it('D5: тело запроса удалено', () => {
    expect((scrubEvent(makeEvent()) as WebEvent).request?.data).toBeUndefined();
  });

  it('D5: breadcrumbs внутри события очищены', () => {
    const scrubbed = scrubEvent(makeEvent()) as WebEvent;
    const [navigation, fetchCrumb, consoleCrumb] = scrubbed.breadcrumbs ?? [];

    expect(navigation?.data).toMatchObject({ from: '/invite', to: '/reset-password' });
    expect(fetchCrumb?.data?.url).toBe('/api/invitations/lookup');
    expect(consoleCrumb?.data?.arguments).toBeUndefined();
  });

  it('D5, R-3, C14: токен приглашения и сброса, query, тела и аргументы console не остаются в событии', () => {
    expectNoSecrets(scrubEvent(makeEvent()));
  });

  it('D5: пустое событие не роняет функцию', () => {
    expect(() => scrubEvent({})).not.toThrow();
    expect(scrubEvent({})).toEqual(expect.any(Object));
    expect(() => scrubEvent({ request: {} })).not.toThrow();
    expect(() => scrubEvent({ breadcrumbs: [] })).not.toThrow();
  });
});

describe('D5 web scrubBreadcrumb (beforeBreadcrumb)', () => {
  it('D5: navigation from/to — без фрагмента и query', () => {
    const result = crumb({
      category: 'navigation',
      data: {
        from: `${ORIGIN}/invite?x=${QUERY_SECRET}#token=${INVITE_TOKEN}`,
        to: `/reset-password#token=${RESET_TOKEN}`,
      },
    });

    expect(result.data).toEqual({ from: `${ORIGIN}/invite`, to: '/reset-password' });
    expectNoSecrets(result);
  });

  it.each(['fetch', 'xhr'])('D5: %s — url без фрагмента и query, тел нет', (category) => {
    const result = crumb({
      type: 'http',
      category,
      data: {
        method: 'POST',
        url: `${ORIGIN}/api/invitations/accept?x=${QUERY_SECRET}#token=${INVITE_TOKEN}`,
        status_code: 201,
        request_body_size: 10,
        response_body_size: 20,
        body: BODY_SECRET,
        request_body: BODY_SECRET,
        response_body: BODY_SECRET,
      },
    });

    expect(result.data?.url).toBe(`${ORIGIN}/api/invitations/accept`);
    expect(result.data).toMatchObject({ method: 'POST', status_code: 201 });
    for (const key of BODY_KEYS) expect(result.data).not.toHaveProperty(key);
    for (const key of Object.keys(result.data ?? {})) expect(HTTP_DATA_KEYS).toContain(key);
    expectNoSecrets(result);
  });

  it('D5: console — без arguments; аргументы не остаются и в message', () => {
    const result = crumb({
      category: 'console',
      level: 'log',
      message: `token ${CONSOLE_SECRET} at /invite#token=${INVITE_TOKEN}`,
      data: {
        arguments: ['token', CONSOLE_SECRET, `/invite#token=${INVITE_TOKEN}`],
        logger: 'console',
      },
    });

    expect(result.category).toBe('console');
    expect(result.data?.arguments).toBeUndefined();
    expectNoSecrets(result);
  });

  it('D5: breadcrumb без URL (ui.click) не меняется', () => {
    const input: Crumb = { category: 'ui.click', message: 'button.primary' };

    expect(crumb({ ...input })).toEqual(input);
  });

  it('D5: URL без query и фрагмента не меняется', () => {
    const result = crumb({
      type: 'http',
      category: 'fetch',
      data: { method: 'GET', url: '/api/me', status_code: 200 },
    });

    expect(result.data).toEqual({ method: 'GET', url: '/api/me', status_code: 200 });
  });

  it('D5: breadcrumb без data не роняет функцию', () => {
    expect(() => scrubBreadcrumb({ category: 'navigation' })).not.toThrow();
    expect(() => scrubBreadcrumb({ category: 'fetch' })).not.toThrow();
    expect(() => scrubBreadcrumb({})).not.toThrow();
  });
});

// S-3 (ревью фазы 3, деплой): текст ошибки и сообщение события тоже несут URL с токеном
// во фрагменте или query и email. URL внутри текста обрезается по `?`/`#`, email маскируется —
// по смыслу правила R-21 API (`sanitizeLogText`, apps/api/src/auth/logger.ts). Значения фиктивные.
const EMAIL = 'anna@example.test';

function textCases(): [string, string, string[]][] {
  return [
    [
      'абсолютный URL с фрагментом',
      `Failed at ${ORIGIN}/invite#token=${INVITE_TOKEN}`,
      ['Failed at', `${ORIGIN}/invite`],
    ],
    [
      'абсолютный URL с query',
      `Request ${ORIGIN}/api/invitations/lookup?t=${QUERY_SECRET} failed`,
      ['Request', `${ORIGIN}/api/invitations/lookup`, 'failed'],
    ],
    [
      'относительный путь с фрагментом',
      `Cannot open /reset-password#token=${RESET_TOKEN} now`,
      ['Cannot open', '/reset-password', 'now'],
    ],
    ['email в тексте', `User ${EMAIL} not found`, ['User', 'not found']],
  ];
}

function exceptionEvent(value: string): ErrorEvent {
  return {
    type: undefined,
    exception: { values: [{ type: 'TypeError', value }] },
  };
}

function expectCleanText(text: unknown, kept: string[]) {
  expect(typeof text).toBe('string');
  for (const part of kept) expect(text).toContain(part);
  for (const secret of [INVITE_TOKEN, RESET_TOKEN, QUERY_SECRET, EMAIL]) {
    expect(text).not.toContain(secret);
  }
  expect(text).not.toMatch(/[?#]\S/);
}

describe('S-3 web scrubEvent: текст ошибки и сообщение события', () => {
  it.each(textCases())('S-3: exception.values[].value — %s', (_title, value, kept) => {
    const scrubbed = scrubEvent(exceptionEvent(value)) as ErrorEvent;
    const [exception] = scrubbed.exception?.values ?? [];

    expect(exception?.type).toBe('TypeError');
    expectCleanText(exception?.value, kept);
  });

  it('S-3: все элементы exception.values очищаются, type сохраняется', () => {
    const event: ErrorEvent = {
      type: undefined,
      exception: {
        values: [
          { type: 'Error', value: `outer ${ORIGIN}/invite#token=${INVITE_TOKEN}` },
          { type: 'TypeError', value: `cause ${EMAIL}` },
        ],
      },
    };
    const scrubbed = scrubEvent(event) as ErrorEvent;

    expect(scrubbed.exception?.values?.map((item) => item.type)).toEqual(['Error', 'TypeError']);
    expectNoSecrets(scrubbed);
    expect(JSON.stringify(scrubbed)).not.toContain(EMAIL);
  });

  it.each(textCases())('S-3: event.message (строка) — %s', (_title, message, kept) => {
    const scrubbed = scrubEvent({ type: undefined, message } satisfies ErrorEvent) as ErrorEvent;

    expectCleanText(scrubbed.message, kept);
  });

  it.each(textCases())('S-3: event.logentry.message — %s', (_title, message, kept) => {
    const scrubbed = scrubEvent({
      type: undefined,
      logentry: { message },
    } satisfies ErrorEvent) as ErrorEvent;

    expectCleanText(scrubbed.logentry?.message, kept);
  });

  it('S-3: event.logentry.params не несут URL с токеном и email', () => {
    const scrubbed = scrubEvent({
      type: undefined,
      logentry: {
        message: 'open %s for %s',
        params: [`${ORIGIN}/invite#token=${INVITE_TOKEN}`, EMAIL],
      },
    } satisfies ErrorEvent) as ErrorEvent;

    const serialized = JSON.stringify(scrubbed);
    expect(serialized).not.toContain(INVITE_TOKEN);
    expect(serialized).not.toContain(EMAIL);
  });

  it('S-3: текст без URL и email не меняется', () => {
    const scrubbed = scrubEvent(
      exceptionEvent('Cannot read properties of undefined'),
    ) as ErrorEvent;

    expect(scrubbed.exception?.values?.[0]?.value).toBe('Cannot read properties of undefined');
  });

  it('S-3: exception без value и values без элементов не роняют функцию', () => {
    expect(() =>
      scrubEvent({ type: undefined, exception: { values: [{ type: 'Error' }] } }),
    ).not.toThrow();
    expect(() => scrubEvent({ type: undefined, exception: {} })).not.toThrow();
  });
});
