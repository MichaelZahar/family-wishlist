import {
  SELECTED_PROFILE_HEADER,
  type ChildProfile,
  type ChildProfilesResponse,
  type Me,
} from '@family-wishlist/shared';
import { screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';

import { allRequests, type SentRequest } from './page';
import { jsonResponse, makeMe, type FetchHandler, type FetchMock } from './render';

// F8 · помощники тестов выбранного профиля (specs/007-child-profiles/research.md, R-2, R-11;
// contracts/api.md, «Выбранный профиль», «Страницы web»). Данные вымышленные (C14).

export const CHILDREN_PATH = '/api/family/children';
export const CHILDREN_ROUTE = `GET ${CHILDREN_PATH}`;

// Управляющий — вошедший пользователь `makeMe()`: «Анна», member.
export const MANAGER: Me = makeMe({ role: 'member' });
export const OTHER_MANAGER_ID = '00000000-0000-4000-8000-000000000a90';

function child(id: string, displayName: string, managerId: string, managerName: string) {
  return { id, displayName, manager: { profileId: managerId, displayName: managerName } };
}

// Управляемые актором — в порядке CH-1.
export const CHILD: ChildProfile = child(
  '00000000-0000-4000-8000-000000000a01',
  'Маша',
  MANAGER.profile.id,
  MANAGER.profile.displayName,
);
export const SECOND_CHILD: ChildProfile = child(
  '00000000-0000-4000-8000-000000000a02',
  'Петя',
  MANAGER.profile.id,
  MANAGER.profile.displayName,
);
// Ребёнок семьи под управлением другого участника.
export const FOREIGN_CHILD: ChildProfile = child(
  '00000000-0000-4000-8000-000000000a03',
  'Вася',
  OTHER_MANAGER_ID,
  'Борис',
);
// UUID, которого нет в CH-1.
export const UNKNOWN_PROFILE_ID = '00000000-0000-4000-8000-000000000a99';

export function childrenResponse(...children: ChildProfile[]): ChildProfilesResponse {
  return { children };
}

export function childrenHandler(...children: ChildProfile[]): FetchHandler {
  return () => jsonResponse(200, childrenResponse(...children));
}

// Роуты выбранного профиля — W-1…W-5, L-1…L-15, EV-1…EV-5: пути под `/api/wishes`,
// `/api/wishlists`, `/api/events`, кроме W-6 `POST /api/wishes/parse` (R-2).
export function isProfileScoped(request: SentRequest): boolean {
  const path = request.url.pathname;
  if (request.method === 'POST' && path === '/api/wishes/parse') return false;
  return (
    path === '/api/wishes' ||
    path.startsWith('/api/wishes/') ||
    path === '/api/wishlists' ||
    path.startsWith('/api/wishlists/') ||
    path === '/api/events' ||
    path.startsWith('/api/events/')
  );
}

export function profileScopedRequests(fetchMock: FetchMock): SentRequest[] {
  return allRequests(fetchMock).filter(isProfileScoped);
}

// Значение `X-Profile-Id` запроса; `null` — заголовка нет. Запрос не отправлен — провал.
export function profileHeaderOf(request: SentRequest | undefined): string | null {
  expect(request, 'запрос не отправлен').toBeDefined();
  return new Headers(request?.init.headers).get(SELECTED_PROFILE_HEADER);
}

function label(request: SentRequest): string {
  return `${request.method} ${request.url.pathname}`;
}

// Каждый запрос W-, L-, EV- несёт `X-Profile-Id` = `profileId`; `null` — заголовка нет ни у одного.
// Пустой список запросов — провал: проверка без запросов ничего не доказывает.
export function expectProfileHeader(fetchMock: FetchMock, profileId: string | null): void {
  const requests = profileScopedRequests(fetchMock);
  expect(requests.length, 'нет запросов W-, L-, EV-').toBeGreaterThan(0);
  for (const request of requests) {
    expect(profileHeaderOf(request), label(request)).toBe(profileId);
  }
}

// Запросы вне роутов выбранного профиля (E-, CH-, SH-, W-6) заголовок не несут (R-2, FR-010).
export function expectNoProfileHeaderOutsideScope(fetchMock: FetchMock): void {
  for (const request of allRequests(fetchMock)) {
    if (isProfileScoped(request)) continue;
    expect(profileHeaderOf(request), label(request)).toBeNull();
  }
}

export function requestCount(fetchMock: FetchMock, method: string, path: string): number {
  return allRequests(fetchMock).filter(
    (request) => request.method === method && request.url.pathname === path,
  ).length;
}

export function currentPath(): string {
  return screen.getByTestId('location').textContent;
}

// Строка ключа с подстановкой `{{name}}` (`profiles.label`, `profiles.switcher.own`).
export function withName(template: string, name: string): string {
  return template.replace('{{name}}', name);
}

// Метка профиля `profiles.label` (FR-009, R-17): имя — в `<bdi>`, текст метки — «Профиль: {{name}}»;
// метка — не заголовок. Возвращает элемент метки.
export async function findProfileLabel(template: string, name: string): Promise<HTMLElement> {
  const expected = withName(template, name);
  const element = await waitFor(() => {
    const found = Array.from(document.body.querySelectorAll('bdi'))
      .filter((bdi) => bdi.textContent === name)
      .map((bdi) => bdi.parentElement)
      .find((parent) => parent?.textContent.trim() === expected);
    if (!found) throw new Error(`Нет метки «${expected}» с именем в <bdi>`);
    return found;
  });
  expect(element.closest('h1, h2, h3, h4, h5, h6, [role="heading"]')).toBeNull();
  return element;
}

// Метки нет: ни одного элемента с текстом начала шаблона `profiles.label`.
export function expectNoProfileLabel(template: string): void {
  const prefix = template.split('{{name}}')[0]?.trim() ?? '';
  expect(prefix, 'пустой шаблон profiles.label').not.toBe('');
  const labels = Array.from(document.body.querySelectorAll('*')).filter((element) =>
    element.textContent.trim().startsWith(prefix),
  );
  expect(labels.map((element) => element.textContent)).toEqual([]);
}
