import { describe, expect, it } from 'vitest';

import { scrubEvent } from './scrub.js';

// D5 (фаза 3, деплой; N-OBS-02, C14): `beforeSend` Sentry API. Из события удаляются cookie,
// заголовки запроса целиком, тело (`request.data`), query string, `user`; путь — без query
// и фрагмента; email и токены в тексте ошибки — по правилу R-21 (`sanitizeLogText`).
// Все значения фиктивные (C14).

const EMAIL = 'anna@example.test';
const QUERY_SECRET = 'query-secret-value-0001';
const FRAGMENT_SECRET = 'fragment-secret-value-0001';
const COOKIE_SECRET = 'cookie-secret-value-0001';
const HEADER_SECRET = 'header-secret-value-0001';
const BODY_SECRET = 'body-secret-value-0001';
const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const CLIENT_IP = '203.0.113.77';

type ScrubbedEvent = {
  request?: Record<string, unknown>;
  user?: unknown;
  exception?: { values?: { type?: string; value?: string }[] };
};

function makeEvent() {
  return {
    event_id: '00000000000040008000000000000001',
    level: 'error',
    exception: {
      values: [
        {
          type: 'Error',
          value: `sign-in failed for ${EMAIL} with token ${TOKEN}`,
        },
      ],
    },
    request: {
      method: 'POST',
      url: `https://app.example.test/api/invitations/accept?token=${QUERY_SECRET}#${FRAGMENT_SECRET}`,
      query_string: `token=${QUERY_SECRET}`,
      cookies: { 'better-auth.session_token': COOKIE_SECRET },
      headers: {
        cookie: `better-auth.session_token=${COOKIE_SECRET}`,
        authorization: `Bearer ${HEADER_SECRET}`,
        'x-real-ip': CLIENT_IP,
        'user-agent': 'test-agent',
      },
      data: JSON.stringify({ email: EMAIL, password: BODY_SECRET }),
    },
    user: { id: 'user-1', email: EMAIL, ip_address: CLIENT_IP },
  };
}

describe('D5 API scrubEvent (beforeSend)', () => {
  it('D5: cookie, заголовки, тело, query string и user удалены', () => {
    const scrubbed = scrubEvent(makeEvent()) as ScrubbedEvent;

    expect(scrubbed.request?.cookies).toBeUndefined();
    expect(scrubbed.request?.headers).toBeUndefined();
    expect(scrubbed.request?.data).toBeUndefined();
    expect(scrubbed.request?.query_string).toBeUndefined();
    expect(scrubbed.user).toBeUndefined();
  });

  it('D5: URL запроса — без query и фрагмента', () => {
    const scrubbed = scrubEvent(makeEvent()) as ScrubbedEvent;

    expect(scrubbed.request?.url).toBe('https://app.example.test/api/invitations/accept');
  });

  it('D5, R-21, C14: email и токен в тексте ошибки не остаются; тип ошибки сохранён', () => {
    const scrubbed = scrubEvent(makeEvent()) as ScrubbedEvent;
    const [value] = scrubbed.exception?.values ?? [];

    expect(value?.type).toBe('Error');
    expect(value?.value).toContain('sign-in failed');
    expect(value?.value).not.toContain(EMAIL);
    expect(value?.value).not.toContain(TOKEN);
  });

  it('C14: в сериализованном событии нет ни одного секрета', () => {
    const serialized = JSON.stringify(scrubEvent(makeEvent()));

    for (const secret of [
      EMAIL,
      QUERY_SECRET,
      FRAGMENT_SECRET,
      COOKIE_SECRET,
      HEADER_SECRET,
      BODY_SECRET,
      TOKEN,
      CLIENT_IP,
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('D5: пустое событие и событие без полей запроса не роняют функцию', () => {
    expect(() => scrubEvent({})).not.toThrow();
    expect(scrubEvent({})).toEqual(expect.any(Object));
    expect(() => scrubEvent({ request: {} })).not.toThrow();
    expect(() => scrubEvent({ exception: {} })).not.toThrow();
    expect(() => scrubEvent({ exception: { values: [{}] } })).not.toThrow();
  });

  // F3 T068 (specs/004-link-parsing/research.md, R-20; находка M-1): второй рубеж после
  // `httpIntegration({ breadcrumbs: false })` — `url` удаляется из `data` каждого breadcrumb.
  // Ревью R6: принято строгое поведение — `data` breadcrumb удаляется целиком.
  it('T068 M-1, R-20: data каждого breadcrumb удалено целиком; остальные поля breadcrumb не меняются', () => {
    const PAGE_URL = `https://shop.example.test/item?ref=${QUERY_SECRET}#${FRAGMENT_SECRET}`;
    const breadcrumbs = [
      {
        type: 'http',
        category: 'http',
        level: 'info',
        timestamp: 1_765_000_000,
        message: 'GET request',
        data: { url: PAGE_URL, method: 'GET', status_code: 200 },
      },
      {
        type: 'default',
        category: 'console',
        level: 'warning',
        timestamp: 1_765_000_001,
        message: 'parse attempt',
        data: { url: `http://10.0.0.1/${QUERY_SECRET}` },
      },
      { type: 'navigation', category: 'navigation', timestamp: 1_765_000_002 },
    ];
    const expectedRest = breadcrumbs.map(({ type, category, level, timestamp, message }) => ({
      type,
      category,
      level,
      timestamp,
      message,
    }));

    const scrubbed = scrubEvent({ breadcrumbs: structuredClone(breadcrumbs) });

    expect(scrubbed.breadcrumbs).toHaveLength(breadcrumbs.length);
    scrubbed.breadcrumbs?.forEach((breadcrumb, index) => {
      expect(breadcrumb.data, `breadcrumb ${index}: data`).toBeUndefined();

      const rest: Record<string, unknown> = { ...breadcrumb };
      delete rest.data;
      expect(JSON.parse(JSON.stringify(rest)), `breadcrumb ${index}: прочие поля`).toEqual(
        JSON.parse(JSON.stringify(expectedRest[index])),
      );
    });
    const serialized = JSON.stringify(scrubbed);
    expect(serialized).not.toContain('shop.example.test');
    expect(serialized).not.toContain(QUERY_SECRET);
    expect(serialized).not.toContain(FRAGMENT_SECRET);
  });

  it('D5: URL без query остаётся прежним', () => {
    const scrubbed = scrubEvent({
      request: { url: 'https://app.example.test/api/health' },
    }) as ScrubbedEvent;

    expect(scrubbed.request?.url).toBe('https://app.example.test/api/health');
  });
});

// F5 T044 (R-15; FR-030, SC-007): токен ссылки G-1 передаётся заголовком `Authorization` (ADR-009).
// Событие Sentry ошибки G-1 не содержит токена: заголовки удаляются целиком. Реализация уже есть —
// падение подтверждено временной поломкой `scrub.ts` (P-8). Токен вымышленный (C14).
describe('F5 T044 R-15 scrubEvent: токен ссылки G-1', () => {
  const SHARE_TOKEN = 'ShArEtOkEn0123456789abcdefghijklmnopqrstu_-';

  it('F5 T044 R-15, FR-030, SC-007: событие с Authorization: Bearer <token> — заголовков нет, токена нет в событии', () => {
    const scrubbed = scrubEvent({
      event_id: '00000000000040008000000000000002',
      level: 'error',
      exception: { values: [{ type: 'Error', value: 'G-1 failed' }] },
      request: {
        method: 'GET',
        url: 'https://app.example.test/api/public/wishlist',
        headers: {
          authorization: `Bearer ${SHARE_TOKEN}`,
          'user-agent': 'test-agent',
        },
      },
    }) as ScrubbedEvent;

    expect(SHARE_TOKEN).toHaveLength(43);
    expect(scrubbed.request?.headers).toBeUndefined();
    expect(scrubbed.request?.url).toBe('https://app.example.test/api/public/wishlist');
    expect(JSON.stringify(scrubbed)).not.toContain(SHARE_TOKEN);
  });
});
