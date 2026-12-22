import { expect, type Page } from '@playwright/test';

// Детские профили F8 без UI (specs/007-child-profiles/contracts/api.md, CH-2, CH-5; research.md,
// R-13, R-14). Запрос `fetch` из контекста страницы несёт её cookie сессии и заголовок `Origin`
// приложения: без `Origin` CH-2…CH-5 отвечают `403 ORIGIN_NOT_ALLOWED` (FR-036). Страница ДОЛЖНА
// быть открыта на адресе приложения (любой путь). Создаёт и удаляет детские профили admin общей
// семьи (`SHARED_ADMIN_STATE`, R-14). Лимитов частоты у CH-1…CH-5 нет; в семье ≤ 20 детских
// профилей (FR-005): временный профиль сценария удаляется в конце.

export interface CreatedChild {
  id: string;
  displayName: string;
  manager: { profileId: string; displayName: string };
}

export interface ChildRequest {
  displayName: string;
  managerProfileId: string;
}

// CH-2 `POST /api/family/children` → `201 ChildProfile`.
export async function createChildViaApi(page: Page, request: ChildRequest): Promise<CreatedChild> {
  const result = await page.evaluate(async (body) => {
    const response = await fetch('/api/family/children', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.status !== 201) {
      // Тело отказа — конверт ошибки с кодами полей; данных сессии в нём нет.
      return { status: response.status, body: await response.text(), created: null };
    }
    const child = (await response.json()) as CreatedChild;
    return {
      status: 201,
      body: null,
      created: {
        id: child.id,
        displayName: child.displayName,
        manager: { profileId: child.manager.profileId, displayName: child.manager.displayName },
      },
    };
  }, request);
  expect(
    { status: result.status, body: result.body },
    'ответ CH-2 `POST /api/family/children`',
  ).toEqual({ status: 201, body: null });
  if (!result.created) throw new Error('CH-2 не вернул детский профиль');
  expect(result.created.manager.profileId, 'управляющий созданного профиля').toBe(
    request.managerProfileId,
  );
  return result.created;
}

// CH-5 `DELETE /api/family/children/:profileId` → `204` (роут — F8 T061).
export async function deleteChildViaApi(page: Page, profileId: string): Promise<void> {
  const result = await page.evaluate(async (id) => {
    const response = await fetch(`/api/family/children/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    const body = response.status === 204 ? null : await response.text();
    return { status: response.status, body };
  }, profileId);
  expect(result, 'ответ CH-5 `DELETE /api/family/children/:profileId`').toEqual({
    status: 204,
    body: null,
  });
}

// Адрес страницы выбранного профиля (R-11, FR-041): `profilePath(id, 'wishes')` →
// `/profiles/<id>/wishes`. `path` — путь своего профиля F2–F4, с ведущим `/` или без.
export function profilePath(profileId: string, path: string): string {
  const tail = path.replace(/^\/+/, '');
  const base = `/profiles/${encodeURIComponent(profileId)}`;
  return tail === '' ? base : `${base}/${tail}`;
}
