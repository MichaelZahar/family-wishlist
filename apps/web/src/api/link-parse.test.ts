import type { LinkParseResult } from '@family-wishlist/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { errorResponse, jsonResponse } from '../test/render';
import { ApiError } from './client';
import { parseLink } from './link-parse';

// F3 T036: запрос W-6 из web (specs/004-link-parsing/contracts/api.md, W-6, «Страницы web»;
// research.md R-1, R-4, R-21).
//
// Интерфейс модуля (реализует T047):
//   parseLink(url: string, signal?: AbortSignal): Promise<LinkParseResult>
//     — `POST /api/wishes/parse` через `apiFetch` с телом `{ url }` и `signal`; ответ разбирается
//       `linkParseResultSchema`. Ответ вне схемы, `429`, `401`, сетевой сбой — отклонение: форма
//       показывает его как сбой разбора (FR-040, R-21). Отмена — отклонение `AbortError`.
//
// Данные вымышленные (C14).

type FetchArgs = [input: RequestInfo | URL, init?: RequestInit];

const LINK = 'https://www.shop.test/item/1?color=black';

const FOUND: LinkParseResult = {
  status: 'success',
  title: 'Наушники',
  price: '34990',
  currency: 'RUB',
  imageUrl: 'https://img.shop.test/a.jpg',
  store: 'Shop',
};

function stubFetch(response: Response | Error | (() => Promise<Response>)) {
  const fetchMock = vi.fn<(...args: FetchArgs) => Promise<Response>>(() => {
    if (typeof response === 'function') return response();
    return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Ожидалось отклонение промиса');
}

describe('F3 T036 parseLink', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('R-1: POST /api/wishes/parse с телом { url }, credentials: include, signal передаётся', async () => {
    const fetchMock = stubFetch(jsonResponse(200, FOUND));
    const controller = new AbortController();

    await parseLink(LINK, controller.signal);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(input).toBe('/api/wishes/parse');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('include');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    expect(init?.body).toBe(JSON.stringify({ url: LINK }));
    expect(init?.signal).toBe(controller.signal);
  });

  it.each<[string, LinkParseResult]>([
    ['success', FOUND],
    [
      'partial',
      {
        status: 'partial',
        title: 'Наушники',
        price: null,
        currency: null,
        imageUrl: null,
        store: 'shop.test',
      },
    ],
    ['failed', { status: 'failed' }],
  ])('R-4: ответ %s разбирается linkParseResultSchema', async (_title, result) => {
    stubFetch(jsonResponse(200, result));

    await expect(parseLink(LINK)).resolves.toEqual(result);
  });

  it('R-4: поля вне схемы в ответе отбрасываются', async () => {
    stubFetch(jsonResponse(200, { ...FOUND, reservedBy: 'кто-то', html: '<b>x</b>' }));

    await expect(parseLink(LINK)).resolves.toEqual(FOUND);
  });

  it.each<[string, unknown]>([
    ['success без картинки', { ...FOUND, imageUrl: null }],
    ['partial с названием и картинкой', { ...FOUND, status: 'partial' }],
    [
      'partial без полей',
      {
        status: 'partial',
        title: null,
        price: null,
        currency: null,
        imageUrl: null,
        store: 'x.test',
      },
    ],
    ['цена без валюты', { ...FOUND, currency: null }],
    ['без store', { ...FOUND, store: undefined }],
    ['картинка http:', { ...FOUND, imageUrl: 'http://img.shop.test/a.jpg' }],
    ['неизвестный status', { status: 'ok' }],
    ['не объект', 'failed'],
  ])('R-4: ответ, нарушающий контракт (%s), — отклонение', async (_title, body) => {
    stubFetch(jsonResponse(200, body));

    await expect(parseLink(LINK)).rejects.toBeDefined();
  });

  it.each<[string, Response]>([
    ['429 RATE_LIMITED', errorResponse(429, 'RATE_LIMITED')],
    ['401 UNAUTHENTICATED', errorResponse(401, 'UNAUTHENTICATED')],
    ['403 ORIGIN_NOT_ALLOWED', errorResponse(403, 'ORIGIN_NOT_ALLOWED')],
    [
      '400 VALIDATION_ERROR',
      errorResponse(400, 'VALIDATION_ERROR', [{ path: 'url', code: 'invalid_format' }]),
    ],
    ['500 без конверта', new Response('oops', { status: 500 })],
  ])('FR-040, R-21: %s — отклонение ApiError', async (_title, response) => {
    stubFetch(response);

    const error = await rejection(parseLink(LINK));

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(response.status);
  });

  it('R-21: сетевой сбой — отклонение ApiError UNKNOWN', async () => {
    stubFetch(new TypeError('Failed to fetch'));

    const error = await rejection(parseLink(LINK));

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('UNKNOWN');
  });

  it('R-21: отменённый запрос отклоняется AbortError', async () => {
    const controller = new AbortController();
    stubFetch(() => {
      controller.abort();
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
    });

    const error = await rejection(parseLink(LINK, controller.signal));

    expect((error as { name?: unknown }).name).toBe('AbortError');
  });
});
