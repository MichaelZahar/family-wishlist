import { sanitizeLogText } from '../auth/logger.js';

// `beforeSend` Sentry API (D5; N-OBS-02, C14). Из события удаляются cookie, заголовки запроса
// целиком, тело, query string, окружение запроса и `user`; URL — без query и фрагмента. Тексты
// ошибок и сообщения — по правилу R-21 (`sanitizeLogText`): без email, токенов и SQL.

interface ScrubbableRequest {
  url?: string | undefined;
  cookies?: unknown;
  headers?: unknown;
  data?: unknown;
  query_string?: unknown;
  env?: unknown;
}

interface ScrubbableException {
  value?: string | undefined;
}

interface ScrubbableBreadcrumb {
  message?: string | undefined;
  data?: unknown;
}

export interface ScrubbableEvent {
  message?: string | undefined;
  request?: ScrubbableRequest | undefined;
  user?: unknown;
  exception?: { values?: ScrubbableException[] | undefined } | undefined;
  breadcrumbs?: ScrubbableBreadcrumb[] | undefined;
}

// URL без `?…` и `#…`: в query и фрагменте — токены приглашений и сброса.
export function stripQueryAndFragment(url: string): string {
  const end = url.search(/[?#]/);

  return end === -1 ? url : url.slice(0, end);
}

function scrubRequest(request: ScrubbableRequest): void {
  delete request.cookies;
  delete request.headers;
  delete request.data;
  delete request.query_string;
  delete request.env;

  if (typeof request.url === 'string') request.url = stripQueryAndFragment(request.url);
}

export function scrubEvent<T extends ScrubbableEvent>(event: T): T {
  delete event.user;

  if (event.request) scrubRequest(event.request);

  if (typeof event.message === 'string') event.message = sanitizeLogText(event.message);

  for (const exception of event.exception?.values ?? []) {
    if (typeof exception.value === 'string') exception.value = sanitizeLogText(exception.value);
  }

  // Breadcrumbs: только очищенный текст; данные (URL, аргументы) не отправляются.
  for (const breadcrumb of event.breadcrumbs ?? []) {
    delete breadcrumb.data;
    if (typeof breadcrumb.message === 'string') {
      breadcrumb.message = sanitizeLogText(breadcrumb.message);
    }
  }

  return event;
}
