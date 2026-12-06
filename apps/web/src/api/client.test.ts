import { afterEach, describe, expect, it, vi } from 'vitest';

import { errorResponse, jsonResponse, makeMe } from '../test/render';
import { ApiError, apiFetch } from './client';

type FetchArgs = [input: RequestInfo | URL, init?: RequestInit];

function stubFetchOnce(response: Response | Error) {
  const fetchMock = vi.fn<(...args: FetchArgs) => Promise<Response>>(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function onlyCall(fetchMock: ReturnType<typeof stubFetchOnce>): {
  input: RequestInfo | URL;
  init: RequestInit;
} {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [input, init] = fetchMock.mock.calls[0] ?? [];
  if (input === undefined || init === undefined) throw new Error('fetch вызван без аргументов');
  return { input, init };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Ожидалось отклонение промиса');
}

describe('apiFetch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('T023: GET уходит на переданный путь с credentials: include, без тела и Content-Type', async () => {
    const fetchMock = stubFetchOnce(jsonResponse(200, makeMe()));

    await apiFetch('/api/me');

    const { input, init } = onlyCall(fetchMock);
    expect(input).toBe('/api/me');
    expect(init.credentials).toBe('include');
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.body ?? null).toBeNull();
    expect(new Headers(init.headers).has('Content-Type')).toBe(false);
  });

  it('T023: ответ 2xx возвращается разобранным JSON', async () => {
    const me = makeMe();
    stubFetchOnce(jsonResponse(200, me));

    await expect(apiFetch('/api/me')).resolves.toEqual(me);
  });

  it('T023: тело сериализуется в JSON с Content-Type: application/json', async () => {
    const body = { displayName: 'Анна', language: 'en' };
    const fetchMock = stubFetchOnce(jsonResponse(200, makeMe()));

    await apiFetch('/api/me', { method: 'PATCH', body });

    const { init } = onlyCall(fetchMock);
    expect(init.method).toBe('PATCH');
    expect(init.credentials).toBe('include');
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
    expect(init.body).toBe(JSON.stringify(body));
  });

  it('T023: запрос с методом без тела не ставит Content-Type', async () => {
    const fetchMock = stubFetchOnce(new Response(null, { status: 204 }));

    await apiFetch('/api/invitations/00000000-0000-4000-8000-000000000009', { method: 'DELETE' });

    const { init } = onlyCall(fetchMock);
    expect(init.method).toBe('DELETE');
    expect(init.body ?? null).toBeNull();
    expect(new Headers(init.headers).has('Content-Type')).toBe(false);
  });

  it('F2 T014 R-10: PUT отправляет JSON-тело с Content-Type и credentials: include', async () => {
    const body = { title: 'Книга', description: null, url: null, price: null, currency: null };
    const fetchMock = stubFetchOnce(jsonResponse(200, { id: 'w' }));

    await apiFetch('/api/wishes/00000000-0000-4000-8000-000000000010', { method: 'PUT', body });

    const { input, init } = onlyCall(fetchMock);
    expect(input).toBe('/api/wishes/00000000-0000-4000-8000-000000000010');
    expect(init.method).toBe('PUT');
    expect(init.credentials).toBe('include');
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
    expect(init.body).toBe(JSON.stringify(body));
  });

  it('F2 T014 R-10: ответ 204 без тела на PUT разбирается без ошибки', async () => {
    stubFetchOnce(new Response(null, { status: 204 }));

    await expect(
      apiFetch('/api/wishes/00000000-0000-4000-8000-000000000010', {
        method: 'PUT',
        body: { title: 'Книга' },
      }),
    ).resolves.toBeUndefined();
  });

  it('T023: 204 возвращает undefined', async () => {
    stubFetchOnce(new Response(null, { status: 204 }));

    await expect(apiFetch('/api/invitations/decline', { method: 'POST' })).resolves.toBeUndefined();
  });

  it('T023: не-2xx с конвертом контракта отклоняется ApiError с его code и status', async () => {
    stubFetchOnce(errorResponse(409, 'EMAIL_TAKEN'));

    const error = await rejection(apiFetch('/api/register', { method: 'POST', body: {} }));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ code: 'EMAIL_TAKEN', status: 409 });
    expect((error as ApiError).fields).toBeUndefined();
  });

  it('T023: VALIDATION_ERROR переносит fields конверта в ApiError', async () => {
    const fields = [
      { path: 'password', code: 'too_small' },
      { path: 'email', code: 'invalid_format' },
    ];
    stubFetchOnce(errorResponse(400, 'VALIDATION_ERROR', fields));

    const error = await rejection(apiFetch('/api/register', { method: 'POST', body: {} }));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'VALIDATION_ERROR', status: 400, fields });
  });

  it('T023: не-2xx с JSON без конверта даёт ApiError с кодом UNKNOWN', async () => {
    stubFetchOnce(jsonResponse(500, { message: 'Internal Server Error' }));

    const error = await rejection(apiFetch('/api/me'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'UNKNOWN', status: 500 });
  });

  it('T023: код вне ERROR_CODES не считается конвертом контракта — UNKNOWN', async () => {
    stubFetchOnce(jsonResponse(418, { error: { code: 'TEAPOT', message: 'TEAPOT' } }));

    const error = await rejection(apiFetch('/api/me'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'UNKNOWN', status: 418 });
  });

  it('T023: не-2xx с телом не в формате JSON даёт ApiError с кодом UNKNOWN', async () => {
    stubFetchOnce(
      new Response('<html>Bad Gateway</html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }),
    );

    const error = await rejection(apiFetch('/api/me'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'UNKNOWN', status: 502 });
  });

  it('T023: сетевая ошибка даёт ApiError с кодом UNKNOWN и status 0', async () => {
    stubFetchOnce(new TypeError('Failed to fetch'));

    const error = await rejection(apiFetch('/api/me'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'UNKNOWN', status: 0 });
  });

  // F3 T016 (specs/004-link-parsing/research.md, R-21; FR-006; contracts/api.md, «Страницы web»):
  // отмена запроса W-6.
  it('F3 T016 R-21: POST с body и signal передаёт тот же signal в fetch', async () => {
    const controller = new AbortController();
    const body = { url: 'https://shop.example.test/item' };
    const fetchMock = stubFetchOnce(jsonResponse(200, { status: 'failed' }));

    await apiFetch('/api/wishes/parse', { method: 'POST', body, signal: controller.signal });

    const { input, init } = onlyCall(fetchMock);
    expect(input).toBe('/api/wishes/parse');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify(body));
    expect(init.signal).toBe(controller.signal);
  });

  it('F3 T016 R-21, FR-006: отменённый запрос отклоняется AbortError, а не ApiError', async () => {
    // Заглушка ведёт себя как fetch браузера: висит до ответа и отклоняется AbortError по сигналу.
    // Без переданного сигнала она отвечает 200 — тогда тест падает на отсутствии отклонения.
    const fetchMock = vi.fn<(...args: FetchArgs) => Promise<Response>>(
      (_input, init) =>
        new Promise<Response>((resolve, reject) => {
          const signal = init?.signal;
          if (!signal) {
            resolve(jsonResponse(200, { status: 'failed' }));
            return;
          }
          signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();

    const pending = rejection(
      apiFetch('/api/wishes/parse', {
        method: 'POST',
        body: { url: 'https://shop.example.test/item' },
        signal: controller.signal,
      }),
    );
    controller.abort();
    const error = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ name: 'AbortError' });
  });
});
