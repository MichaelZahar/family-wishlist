import type { QueryClient } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import { expect, vi, type Mock } from 'vitest';

import { familyMembersQueryKey, invitationsQueryKey } from '../api/query-keys';
import { translation, type FetchHandler, type FetchMock } from './render';

// Общие помощники тестов страниц (T050, T059, T066). Данные вымышленные (C14).

export type Language = 'ru' | 'en';

// Строка локали по ключу; отсутствие ключа — провал ожидания, а не `undefined` в запросе.
export function text(language: Language, key: string): string {
  const value = translation(language, key);
  expect(value, `в ${language}.json нет ключа ${key}`).toBeTruthy();
  return value ?? '';
}

export function urlOf(input: RequestInfo | URL): URL {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(url, 'http://localhost');
}

export interface SentRequest {
  method: string;
  url: URL;
  init: RequestInit;
}

export function allRequests(fetchMock: FetchMock): SentRequest[] {
  return fetchMock.mock.calls.map(([input, init]) => ({
    method: (init?.method ?? 'GET').toUpperCase(),
    url: urlOf(input),
    init: init ?? {},
  }));
}

// Запросы с данным методом и путём.
export function requestsTo(fetchMock: FetchMock, method: string, path: string): SentRequest[] {
  return allRequests(fetchMock).filter(
    (request) => request.method === method && request.url.pathname === path,
  );
}

// Запросы, меняющие состояние, в виде `'<МЕТОД> <путь>'`.
export function writeRequests(fetchMock: FetchMock): string[] {
  return allRequests(fetchMock)
    .filter((request) => request.method !== 'GET')
    .map((request) => `${request.method} ${request.url.pathname}`);
}

export function jsonBody(request: SentRequest | undefined): Record<string, unknown> {
  expect(request, 'запрос не отправлен').toBeDefined();
  const body = request?.init.body;
  expect(body).toBeTypeOf('string');
  expect(new Headers(request?.init.headers).get('Content-Type')).toContain('application/json');
  return JSON.parse(body as string) as Record<string, unknown>;
}

// Запрос без тела: `Content-Type: application/json` с пустым телом Fastify отклоняет (R-16).
export function expectNoBody(request: SentRequest | undefined): void {
  expect(request, 'запрос не отправлен').toBeDefined();
  expect(request?.init.body ?? null).toBeNull();
  expect(new Headers(request?.init.headers).get('Content-Type')).toBeNull();
}

// Текст ошибки, связанной с полем: `aria-invalid` + `aria-describedby` на элемент внутри `role="alert"`.
export function fieldErrorText(input: HTMLElement): string | undefined {
  if (input.getAttribute('aria-invalid') !== 'true') return undefined;
  const ids = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  for (const id of ids) {
    const described = document.getElementById(id);
    const message = described?.textContent.trim();
    if (described?.closest('[role="alert"]') && message) return message;
  }
  return undefined;
}

// Сообщение объявлено: элемент с текстом лежит в `role="alert"`.
export async function findAlert(message: string): Promise<HTMLElement> {
  const element = await screen.findByText(message);
  expect(element.closest('[role="alert"]')).not.toBeNull();
  return element;
}

// Сообщение объявлено вежливо: элемент с текстом лежит в `role="status"`.
export async function findStatus(message: string): Promise<HTMLElement> {
  const element = await screen.findByText(message);
  expect(element.closest('[role="status"]')).not.toBeNull();
  return element;
}

export async function findButton(name: string): Promise<HTMLButtonElement> {
  const button = await screen.findByRole('button', { name });
  expect(button).toBeInstanceOf(HTMLButtonElement);
  return button as HTMLButtonElement;
}

export async function findInput(label: string): Promise<HTMLInputElement> {
  const input = await screen.findByLabelText(label);
  expect(input).toBeInstanceOf(HTMLInputElement);
  return input as HTMLInputElement;
}

// Диалог подтверждения в разметке: `role="dialog"` или `role="alertdialog"` с доступным именем.
export async function findDialog(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const dialog =
      screen.queryByRole('dialog', { name }) ?? screen.queryByRole('alertdialog', { name });
    if (!dialog) throw new Error(`Нет диалога с именем «${name}»`);
    return dialog;
  });
}

export function queryDialog(): HTMLElement | null {
  return screen.queryByRole('dialog') ?? screen.queryByRole('alertdialog');
}

export function deferredResponse() {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Адрес окна jsdom: страница может читать фрагмент и из `window.location`, и из роутера.
// Тест задаёт оба; `resetWindowLocation` — в `afterEach`.
export function setWindowLocation(pathWithHash: string): void {
  window.history.replaceState(null, '', pathWithHash);
}

export function resetWindowLocation(): void {
  window.history.replaceState(null, '', '/');
}

export type ClipboardWriteMock = Mock<(value: string) => Promise<void>>;

// В jsdom нет `navigator.clipboard`. `removeClipboard` — в `afterEach`.
export function stubClipboard(
  writeText: (value: string) => Promise<void> = () => Promise.resolve(),
): ClipboardWriteMock {
  const mock: ClipboardWriteMock = vi.fn(writeText);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mock },
  });
  return mock;
}

export function removeClipboard(): void {
  Reflect.deleteProperty(navigator, 'clipboard');
}

function storageDump(storage: Storage): string {
  const entries: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index) ?? '';
    entries.push(`${key}=${storage.getItem(key) ?? ''}`);
  }
  return entries.join('\n');
}

// Секрет (токен, ссылка с токеном) не сохранён в хранилищах браузера, cookie и кэше запросов.
export function expectNotPersisted(secret: string, queryClient: QueryClient): void {
  expect(storageDump(window.localStorage)).not.toContain(secret);
  expect(storageDump(window.sessionStorage)).not.toContain(secret);
  expect(document.cookie).not.toContain(secret);
  const cached = queryClient
    .getQueryCache()
    .getAll()
    .map((query) => JSON.stringify(query.state.data ?? null) + JSON.stringify(query.queryKey));
  expect(cached.join('\n')).not.toContain(secret);
}

// Секрета нет в разметке: ни в тексте, ни в атрибутах, ни в значениях полей.
export function expectNotInMarkup(secret: string): void {
  expect(document.body.innerHTML).not.toContain(secret);
  for (const field of document.body.querySelectorAll('input, textarea')) {
    expect((field as HTMLInputElement | HTMLTextAreaElement).value).not.toContain(secret);
  }
}

// Секрет не уходит в адресе запроса; в теле — только у запросов из `allowedBodies` (`'<МЕТОД> <путь>'`).
export function expectSecretOnlyInBodies(
  fetchMock: FetchMock,
  secret: string,
  allowedBodies: readonly string[],
): void {
  for (const request of allRequests(fetchMock)) {
    const key = `${request.method} ${request.url.pathname}`;
    expect(request.url.href, key).not.toContain(secret);
    expect(JSON.stringify([...new Headers(request.init.headers).entries()]), key).not.toContain(
      secret,
    );
    if (allowedBodies.includes(key)) continue;
    const body = typeof request.init.body === 'string' ? request.init.body : '';
    expect(body, key).not.toContain(secret);
  }
}

// F-28 (ревью T080): данные прежней сессии в кэше запросов. Значения — заведомо чужие метки,
// не данные по контракту: проверяется только их отсутствие.
export const STALE_FAMILY_MEMBER = 'участник прежней сессии';
export const STALE_INVITATION = 'приглашение прежней сессии';

export function seedPreviousSessionCache(queryClient: QueryClient): void {
  queryClient.setQueryData(familyMembersQueryKey, { members: [STALE_FAMILY_MEMBER] });
  queryClient.setQueryData(invitationsQueryKey, { invitations: [STALE_INVITATION] });
}

// Кэш прежней сессии удалён, а не помечен устаревшим: устаревшие данные страница показала бы
// до ответа нового запроса.
export function expectPreviousSessionCacheRemoved(queryClient: QueryClient): void {
  expect(queryClient.getQueryData(familyMembersQueryKey)).toBeUndefined();
  expect(queryClient.getQueryData(invitationsQueryKey)).toBeUndefined();
  const cached = queryClient
    .getQueryCache()
    .getAll()
    .map((query) => JSON.stringify(query.state.data ?? null));
  expect(cached.join('\n')).not.toContain(STALE_FAMILY_MEMBER);
  expect(cached.join('\n')).not.toContain(STALE_INVITATION);
}

// Пробелы Intl (U+00A0, U+202F) → обычный пробел: сравнение видимого текста.
export function visibleText(value: string | null | undefined): string {
  return (value ?? '').replace(/[\u00A0\u202F]/g, ' ').trim();
}

// Ожидаемый текст даты события (F4, R-18, FR-038): по `Date.UTC` в часовом поясе UTC; разовое —
// `dateStyle: 'long'`, ежегодное — день и месяц. Пометку `events.yearly` тест проверяет отдельно.
export function eventDateText(language: Language, date: string, yearly: boolean): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const options: Intl.DateTimeFormatOptions = yearly
    ? { timeZone: 'UTC', day: 'numeric', month: 'long' }
    : { timeZone: 'UTC', dateStyle: 'long' };
  return visibleText(
    new Intl.DateTimeFormat(language, options).format(Date.UTC(year, month - 1, day)),
  );
}

// Локальная календарная дата `YYYY-MM-DD` со сдвигом в днях от текущей (FR-032, FR-048).
export function localDay(offsetDays = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// F5 S-10, R-17: пользовательская строка изолирована от окружающего текста — элемент, текст которого
// ровно `value`, — `<bdi>` или с `unicode-bidi: isolate`. Строки до F5 могут содержать U+202E:
// без изоляции символ меняет порядок соседнего текста. Изолирующий элемент — сама строка, а не
// строка вместе с соседним текстом.
export function expectBidiIsolated(value: string, container: ParentNode = document.body): void {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>('*')).filter(
    (element) => element.textContent === value,
  );
  expect(candidates.length, `нет элемента с текстом «${value}»`).toBeGreaterThan(0);
  const isolated = candidates.some(
    (element) =>
      element.tagName === 'BDI' ||
      element.style.unicodeBidi === 'isolate' ||
      getComputedStyle(element).unicodeBidi === 'isolate',
  );
  expect(isolated, `строка «${value}» не в <bdi> и без unicode-bidi: isolate`).toBe(true);
}

// F5 T061 · FR-043…FR-045, R-16: значения с символами FR-043 для тестов форм. Удаление — в схемах
// входа `packages/shared` (`.overwrite(stripInvisible)`), форма отправляет результат схемы.
// Пример AC-18: U+202E и U+200B внутри названия удаляются.
export const INVISIBLE_MIXED = 'А\u202EБ\u200BВ';
export const INVISIBLE_MIXED_CLEAN = 'АБВ';

// Значения только из символов FR-043 и пробелов. В каждом есть символ, который `String.trim` не
// удаляет (U+FEFF удаляется и обрезкой): без удаления FR-043 значение прошло бы проверку `min(1)`.
export const INVISIBLE_ONLY: readonly (readonly [string, string])[] = [
  ['U+200B', '\u200B'],
  ['U+202E, U+2066, U+2069, U+FEFF с пробелами', ' \u202E\u2066 \u2069\uFEFF '],
  [
    'U+061C, U+200E, U+200F, U+2060, U+2064, теги U+E0001, U+E007F',
    '\u061C\u200E\u200F\u2060\u2064\u{E0001}\u{E007F}',
  ],
];

// FR-044: U+200D (ZWJ эмодзи), U+200C, U+00AD не входят в набор FR-043 и сохраняются.
export const INVISIBLE_KEPT = '👨\u200D👩\u200D👧 пере\u00ADнос\u200Cа';

// F5 T065: ответы одного роута по порядку вызовов — первая, вторая, … страница. Адрес запроса
// тест проверяет отдельно (`requestsTo`): обработчик заглушки адреса не получает. Вызов сверх
// списка — ошибка запроса.
export function respondInOrder(
  ...responses: readonly (() => Response | Promise<Response>)[]
): FetchHandler {
  let index = 0;
  return () => {
    const next = responses[index];
    index += 1;
    if (!next) throw new Error(`Лишний запрос: ожидалось ${String(responses.length)}`);
    return next();
  };
}
