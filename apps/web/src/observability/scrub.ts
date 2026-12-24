// D5 (фаза 3, деплой; N-OBS-02, C14): очистка событий и breadcrumbs Sentry web.
// Токены приглашения и сброса живут во фрагменте URL (R-3), поэтому из всех URL удаляются
// `#…` и `?…`. Тела запросов и ответов не отправляются; breadcrumbs `console` — без аргументов
// и без текста сообщения: в нём те же аргументы.

import type { Breadcrumb, ErrorEvent } from '@sentry/react';

export interface ScrubbableBreadcrumb {
  type?: string;
  category?: string;
  message?: string;
  data?: Record<string, unknown>;
}

export interface ScrubbableEvent {
  request?: {
    url?: string;
    headers?: Record<string, string>;
    query_string?: unknown;
    data?: unknown;
    cookies?: unknown;
  };
  breadcrumbs?: ScrubbableBreadcrumb[];
  message?: string;
  logentry?: { message?: string; params?: unknown[] };
  exception?: { values?: { type?: string; value?: string }[] };
}

// Поля data, в которых бывает URL.
const URL_KEYS = ['url', 'from', 'to'];
// Белый список полей data для http-breadcrumbs (fetch, xhr).
const HTTP_DATA_KEYS = ['method', 'url', 'status_code', 'request_body_size', 'response_body_size'];
// Заголовки запроса, которые остаются в событии.
const ALLOWED_HEADERS = ['user-agent'];

export function stripUrl(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

// S-3: как `sanitizeLogText` в API (R-21): email маскируется.
const EMAIL_PATTERN = /[^\s@<>()[\]{},;:"'`=]+@[^\s@<>()[\]{},;:"'`=]+/g;
// Слово с `/` — абсолютный URL или путь: query и фрагмент обрезаются.
const URL_IN_TEXT_PATTERN = /[^\s/?#]*\/[^\s?#]*[?#]\S*/g;

// Текст ошибки или сообщения: URL без `?…` и `#…`, email замаскирован.
export function scrubText(text: string): string {
  return text.replace(EMAIL_PATTERN, '[email]').replace(URL_IN_TEXT_PATTERN, stripUrl);
}

function scrubParam(value: unknown): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return value;
  return '[object]';
}

function scrubData(
  data: Record<string, unknown>,
  allowedKeys?: readonly string[],
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(data)) {
    if (allowedKeys && !allowedKeys.includes(key)) continue;
    result[key] = URL_KEYS.includes(key) && typeof value === 'string' ? stripUrl(value) : value;
  }

  return result;
}

// Сигнатуры — как у хуков Sentry: `null` отбросил бы запись; здесь запись только очищается.
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null;
export function scrubBreadcrumb(breadcrumb: ScrubbableBreadcrumb): ScrubbableBreadcrumb | null;
export function scrubBreadcrumb(breadcrumb: ScrubbableBreadcrumb): ScrubbableBreadcrumb {
  const { category } = breadcrumb;

  if (category === 'console') {
    const result: ScrubbableBreadcrumb = { ...breadcrumb };
    delete result.message;
    if (breadcrumb.data) {
      const data = { ...breadcrumb.data };
      delete data.arguments;
      result.data = data;
    }
    return result;
  }

  // F6 (specs/010-reservations/research.md, R-14, S-3): путь к элементу содержит значения
  // `aria-label`, `title`, `name`, `alt`, в них — название желания. Обрезается с первого `[`:
  // значение может содержать `"]` и `>`, разбор по атрибутам ненадёжен.
  if (category?.startsWith('ui.') && breadcrumb.message !== undefined) {
    const [path] = breadcrumb.message.split('[', 1);
    return scrubBreadcrumbData({ ...breadcrumb, message: path });
  }

  return scrubBreadcrumbData(breadcrumb);
}

function scrubBreadcrumbData(breadcrumb: ScrubbableBreadcrumb): ScrubbableBreadcrumb {
  if (!breadcrumb.data) return breadcrumb;

  const { category } = breadcrumb;
  const isHttp = breadcrumb.type === 'http' || category === 'fetch' || category === 'xhr';
  return { ...breadcrumb, data: scrubData(breadcrumb.data, isHttp ? HTTP_DATA_KEYS : undefined) };
}

export function scrubEvent(event: ErrorEvent): ErrorEvent | null;
export function scrubEvent(event: ScrubbableEvent): ScrubbableEvent | null;
export function scrubEvent(event: ScrubbableEvent): ScrubbableEvent | null {
  const result: ScrubbableEvent = { ...event };

  if (event.request) {
    const request = { ...event.request };
    delete request.query_string;
    delete request.data;
    delete request.cookies;
    if (request.url !== undefined) request.url = stripUrl(request.url);
    if (request.headers) {
      request.headers = Object.fromEntries(
        Object.entries(request.headers).filter(([name]) =>
          ALLOWED_HEADERS.includes(name.toLowerCase()),
        ),
      );
    }
    result.request = request;
  }

  if (event.message !== undefined) result.message = scrubText(event.message);

  if (event.logentry) {
    const { message, params } = event.logentry;
    result.logentry = {
      ...event.logentry,
      ...(message !== undefined ? { message: scrubText(message) } : {}),
      ...(params ? { params: params.map(scrubParam) } : {}),
    };
  }

  if (event.exception?.values) {
    result.exception = {
      ...event.exception,
      values: event.exception.values.map((item) =>
        item.value === undefined ? item : { ...item, value: scrubText(item.value) },
      ),
    };
  }

  if (event.breadcrumbs) {
    result.breadcrumbs = event.breadcrumbs.flatMap(
      (breadcrumb) => scrubBreadcrumb(breadcrumb) ?? [],
    );
  }

  return result;
}
