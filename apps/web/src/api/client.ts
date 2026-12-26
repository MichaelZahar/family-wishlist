import {
  errorEnvelopeSchema,
  SELECTED_PROFILE_HEADER,
  type ErrorCode,
  type ErrorField,
} from '@family-wishlist/shared';

// Клиент собственных роутов (contracts/api.md, «Общие правила»).

export type ApiErrorCode = ErrorCode | 'UNKNOWN';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly fields?: ErrorField[];

  constructor(code: ApiErrorCode, status: number, fields?: ErrorField[]) {
    // Текст для пользователя берётся из i18n по `code`, не из `message`.
    super(code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    if (fields) this.fields = fields;
  }
}

export interface ApiFetchInit {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  // Отмена запроса (R-21): отменённый запрос отклоняется `AbortError` как есть.
  signal?: AbortSignal;
  // Выбранный профиль (F8, specs/007-child-profiles/research.md, R-2, R-11): задан — заголовок
  // `X-Profile-Id`; нет — свой профиль, заголовка нет (FR-011). Только роуты W-1…W-5, L-, EV-.
  profileId?: string | undefined;
}

export function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

export async function apiFetch<T>(path: string, init: ApiFetchInit = {}): Promise<T> {
  const request: RequestInit = { method: init.method ?? 'GET', credentials: 'include' };
  const headers: Record<string, string> = {};
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    request.body = JSON.stringify(init.body);
  }
  if (init.profileId !== undefined) headers[SELECTED_PROFILE_HEADER] = init.profileId;
  if (Object.keys(headers).length > 0) request.headers = headers;
  if (init.signal) request.signal = init.signal;

  let response: Response;
  try {
    response = await fetch(path, request);
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError('UNKNOWN', 0);
  }

  if (!response.ok) {
    const envelope = errorEnvelopeSchema.safeParse(await readJson(response));
    if (!envelope.success) throw new ApiError('UNKNOWN', response.status);
    throw new ApiError(envelope.data.error.code, response.status, envelope.data.error.fields);
  }

  if (response.status === 204) return undefined as T;

  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError('UNKNOWN', response.status);
  }
}

// Отказ `404 NOT_FOUND`: ресурс не найден или уже удалён в другой вкладке.
export function isNotFoundError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'NOT_FOUND';
}

// F9: вишлист ушёл в архив (L-4, L-7, L-8, L-12, L-14) или событие меняют у архивного вишлиста (EV-4).
export function isWishlistArchivedError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'WISHLIST_ARCHIVED';
}

// F9: среди новых желаний L-7 есть подаренное.
export function isWishGiftedError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'WISH_GIFTED';
}

// F6: желание уже занято (RS-1, G-3).
export function isAlreadyReservedError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'WISH_ALREADY_RESERVED';
}
