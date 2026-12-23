import { expect, type Locator, type Page } from '@playwright/test';

import { LANGUAGE, t } from './app.ts';
import { translate, type Language } from './i18n.ts';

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

// CH-3 `PATCH /api/family/children/:profileId` → `200 ChildProfile` (FR-029). Управляющий
// переименовывает своего ребёнка без UI (у member действия в интерфейсе — US8). Заголовок
// `X-Profile-Id` CH-3 игнорирует (contracts/api.md, «Выбранный профиль»): запрос без него.
export async function renameChildViaApi(
  page: Page,
  profileId: string,
  displayName: string,
): Promise<CreatedChild> {
  const result = await page.evaluate(
    async ({ id, name }) => {
      const response = await fetch(`/api/family/children/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: name }),
      });
      if (response.status !== 200) {
        return { status: response.status, body: await response.text(), renamed: null };
      }
      const child = (await response.json()) as CreatedChild;
      return {
        status: 200,
        body: null,
        renamed: {
          id: child.id,
          displayName: child.displayName,
          manager: { profileId: child.manager.profileId, displayName: child.manager.displayName },
        },
      };
    },
    { id: profileId, name: displayName },
  );
  expect(
    { status: result.status, body: result.body },
    'ответ CH-3 `PATCH /api/family/children/:profileId`',
  ).toEqual({ status: 200, body: null });
  if (!result.renamed) throw new Error('CH-3 не вернул детский профиль');
  return result.renamed;
}

// Очистка семьи прогона (R-14): CH-5 без проверки исхода сценария — `204` (удалён) или `404`
// (уже удалён сценарием). Иной ответ — ошибка: детский профиль остался бы в общей семье.
export async function deleteChildIfPresentViaApi(page: Page, profileId: string): Promise<void> {
  const status = await page.evaluate(async (id) => {
    const response = await fetch(`/api/family/children/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    return response.status;
  }, profileId);
  expect([204, 404], 'ответ CH-5 очистки').toContain(status);
}

// Адрес страницы выбранного профиля (R-11, FR-041): `profilePath(id, 'wishes')` →
// `/profiles/<id>/wishes`. `path` — путь своего профиля F2–F4, с ведущим `/` или без.
export function profilePath(profileId: string, path: string): string {
  const tail = path.replace(/^\/+/, '');
  const base = `/profiles/${encodeURIComponent(profileId)}`;
  return tail === '' ? base : `${base}/${tail}`;
}

// Блок «Детские профили» на «Семья» (F8 T027): секция с заголовком `family.children.title`.
// `language` — язык интерфейса страницы (T070, `en`).
export function childrenBlock(page: Page, language: Language = LANGUAGE): Locator {
  return page
    .getByRole('main')
    .locator('section')
    .filter({
      has: page.getByRole('heading', {
        level: 2,
        name: translate(language, 'family.children.title'),
      }),
    });
}

// Список детских профилей: `<ul>` с подписью заголовка блока; строки участников не входят.
export function childrenList(page: Page, language: Language = LANGUAGE): Locator {
  return page
    .getByRole('main')
    .getByRole('list', { name: translate(language, 'family.children.title'), exact: true });
}

// Строка ребёнка — по точному имени. При открытой форме смены управляющего в строке есть
// `<option>` с именами участников: имя участника в строке искать через `managerLabel`.
export function childRow(page: Page, displayName: string, language: Language = LANGUAGE): Locator {
  return childrenList(page, language)
    .getByRole('listitem')
    .filter({ has: page.getByText(displayName, { exact: true }) });
}

export function managerLabel(name: string): string {
  return t('family.children.managerName').replace('{{name}}', name);
}

// Форма CH-2 блока. На «Семья» у admin два `<select>`: управляющий формы создания и новый
// управляющий формы CH-4 — поиск по подписи с `exact`.
export function childCreateForm(page: Page) {
  const block = childrenBlock(page);
  return {
    name: block.getByLabel(t('family.children.create.name'), { exact: true }),
    manager: block.getByLabel(t('family.children.create.manager'), { exact: true }),
    submit: block.getByRole('button', { name: t('family.children.create.submit'), exact: true }),
  };
}

// CH-2 в интерфейсе: admin на «Семья» создаёт детский профиль; возвращает его идентификатор.
export async function createChildInUi(
  page: Page,
  displayName: string,
  managerName: string,
): Promise<string> {
  const form = childCreateForm(page);
  const response = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === 'POST' &&
      new URL(candidate.url()).pathname === '/api/family/children',
  );
  await form.name.fill(displayName);
  await form.manager.selectOption({ label: managerName });
  await form.submit.click();
  const answer = await response;
  expect(answer.status(), 'ответ CH-2').toBe(201);
  const row = childRow(page, displayName);
  await expect(row).toHaveCount(1);
  await expect(row.getByText(managerLabel(managerName), { exact: true })).toBeVisible();
  return ((await answer.json()) as { id: string }).id;
}

const MANAGER_PATH = /^\/api\/family\/children\/[^/]+\/manager$/;

// CH-4 в интерфейсе (FR-023, FR-043): admin в строке ребёнка — «Сменить управляющего», выбор,
// «Сохранить» → `200`; в блоке — сообщение `manager.linksKept`, в строке — новый управляющий.
// Кнопки формы ищутся внутри строки: «Отмена» и «Сохранить» есть и в других местах страницы.
export async function changeChildManagerInUi(
  page: Page,
  childName: string,
  managerName: string,
): Promise<void> {
  const row = childRow(page, childName);
  await row.getByRole('button', { name: t('family.children.manager.action'), exact: true }).click();
  const select = row.getByLabel(t('family.children.manager.select'), { exact: true });
  await expect(select).toBeFocused();
  await select.selectOption({ label: managerName });
  const response = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === 'PUT' &&
      MANAGER_PATH.test(new URL(candidate.url()).pathname),
  );
  await row.getByRole('button', { name: t('family.children.manager.save'), exact: true }).click();
  const answer = await response;
  expect(answer.status(), 'ответ CH-4').toBe(200);
  await expect(
    childrenBlock(page)
      .getByRole('status')
      .filter({ hasText: t('family.children.manager.linksKept') }),
  ).toBeVisible();
  await expect(select).toHaveCount(0);
  await expect(row.getByText(managerLabel(managerName), { exact: true })).toBeVisible();
}

// F8 T069, T070 (R-17): переключатель профиля в шапке (`<header>`, вне `<nav>`; R-11, FR-008).
export function profileSwitcher(page: Page, language: Language = LANGUAGE): Locator {
  return page
    .getByRole('banner')
    .getByRole('combobox', { name: translate(language, 'profiles.switcher.label'), exact: true });
}

// Метка «Профиль: <имя>» в `main` (FR-009); `label` — шаблон `profiles.label` в языке страницы.
export function profileLabel(page: Page, name: string, label = t('profiles.label')): Locator {
  return page.getByRole('main').getByText(label.replace('{{name}}', name), { exact: true });
}

// CH-1 `GET /api/family/children` открыт и получен: переключатель, метка и блок «Детские
// профили» уже отрисованы. Возвращает ожидание до `goto`, чтобы не пропустить ответ.
export function waitForChildren(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/api/family/children',
  );
}

// F8 T070 (R-17, SC-011): имя детского профиля `childId` в ответах CH-1 страницы подменяется
// на `displayName` (до 80 символов, FR-006). Постоянные детские профили НЕ ДОЛЖНЫ
// переименовываться (`shared-family.ts`), а временный ребёнок у `accessOwner` или `parseMember2`
// изменил бы варианты переключателя, которые проверяет `children.spec.ts` (US2, US6, US7).
// Запросы CH-2…CH-5 подмена не трогает.
export async function routeChildName(page: Page, childId: string, displayName: string) {
  await page.route('**/api/family/children', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    if (response.status() !== 200) {
      await route.fulfill({ response });
      return;
    }
    const body = (await response.json()) as { children: { id: string; displayName: string }[] };
    const children = body.children.map((child) =>
      child.id === childId ? { ...child, displayName } : child,
    );
    await route.fulfill({ response, json: { ...body, children } });
  });
}

// Запросы CH-2…CH-5 страницы: сценарии T069, T070 их не отправляют (состояние не меняется).
export function trackChildWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== 'GET' && pathname.startsWith('/api/family/children')) {
      writes.push(`${request.method()} ${pathname}`);
    }
  });
  return writes;
}
