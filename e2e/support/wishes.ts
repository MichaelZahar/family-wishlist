import { expect, type Page } from '@playwright/test';

// Желания F2 без UI: W-2 `POST /api/wishes` из контекста страницы (quickstart.md, «Автоматическая
// проверка»). Запрос `fetch` страницы несёт её cookie сессии и заголовок `Origin` приложения:
// без `Origin` W-2 отвечает `403` (FR-033). Лимитов у роутов желаний нет.
// F3 (T061): поля `imageUrl`, `store`, `parseStatus` присылает клиент; W-2 по `url` и `imageUrl`
// не обращается (specs/004-link-parsing/contracts/api.md): желание с картинкой — без W-6.

export interface WishRequest {
  title: string;
  description?: string;
  url?: string;
  price?: string;
  currency?: string;
  imageUrl?: string;
  store?: string;
  parseStatus?: 'not_parsed' | 'success' | 'partial' | 'failed';
}

export interface CreatedWish {
  id: string;
  title: string;
}

// F8 (specs/007-child-profiles, R-11, R-14): `profileId` — запрос в области детского профиля,
// которым управляет актор (заголовок `X-Profile-Id`); без него — свой профиль, как F2–F4.
export interface ProfileScopeOptions {
  profileId?: string;
}

export function profileHeaders(options: ProfileScopeOptions): Record<string, string> {
  return options.profileId === undefined ? {} : { 'X-Profile-Id': options.profileId };
}

// Тело W-2 и W-4 (`WishInput`): поля, которых сценарий не задал, — `null`.
function wishBody(input: WishRequest) {
  return {
    title: input.title,
    description: input.description ?? null,
    url: input.url ?? null,
    price: input.price ?? null,
    currency: input.currency ?? null,
    imageUrl: input.imageUrl ?? null,
    store: input.store ?? null,
    parseStatus: input.parseStatus ?? null,
  };
}

// Страница должна быть открыта на адресе приложения (любой путь): иначе `Origin` чужой.
// Желания создаются по очереди в порядке массива: последнее — первое в пуле.
export async function createWishesViaApi(
  page: Page,
  wishes: readonly WishRequest[],
  options: ProfileScopeOptions = {},
): Promise<CreatedWish[]> {
  const result = await page.evaluate(
    async ({ inputs, scope }) => {
      const created: { id: string; title: string }[] = [];
      for (const input of inputs) {
        const response = await fetch('/api/wishes', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', ...scope },
          body: JSON.stringify(input),
        });
        if (response.status !== 201) {
          // Тело отказа — конверт ошибки с кодами полей; данных сессии в нём нет.
          return { failedStatus: response.status, body: await response.text(), created };
        }
        const wish = (await response.json()) as { id: string; title: string };
        created.push({ id: wish.id, title: wish.title });
      }
      return { failedStatus: null, body: null, created };
    },
    { inputs: wishes.map(wishBody), scope: profileHeaders(options) },
  );
  expect(
    { status: result.failedStatus, body: result.body },
    'ответ W-2 `POST /api/wishes`',
  ).toEqual({ status: null, body: null });
  return result.created;
}

export async function createWishViaApi(
  page: Page,
  wish: WishRequest,
  options: ProfileScopeOptions = {},
): Promise<CreatedWish> {
  const [created] = await createWishesViaApi(page, [wish], options);
  if (!created) throw new Error('W-2 не вернул желание');
  return created;
}

// W-4 `PUT /api/wishes/:wishId`: полная замена полей своего желания.
export async function updateWishViaApi(page: Page, wishId: string, wish: WishRequest) {
  const result = await page.evaluate(
    async ({ id, input }) => {
      const response = await fetch(`/api/wishes/${encodeURIComponent(id)}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      // Тело отказа — конверт ошибки с кодами полей; данных сессии в нём нет.
      return { status: response.status, body: response.ok ? null : await response.text() };
    },
    { id: wishId, input: wishBody(wish) },
  );
  expect(result, 'ответ W-4 `PUT /api/wishes/:wishId`').toEqual({ status: 200, body: null });
}

// W-5: очистка желаний сценария в конце (пул admin общей семьи делят сценарии). `404` — желание
// уже удалено сценарием. `options.profileId` — желания детского профиля актора (`X-Profile-Id`, F8).
export async function deleteWishesViaApi(
  page: Page,
  wishIds: readonly string[],
  options: ProfileScopeOptions = {},
) {
  const statuses = await page.evaluate(
    async ({ ids, scope }) => {
      const result: number[] = [];
      for (const id of ids) {
        const response = await fetch(`/api/wishes/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          credentials: 'include',
          headers: scope,
        });
        result.push(response.status);
      }
      return result;
    },
    { ids: [...wishIds], scope: profileHeaders(options) },
  );
  for (const status of statuses) {
    expect([204, 404], 'ответ W-5 `DELETE /api/wishes/:wishId`').toContain(status);
  }
}

// Элементы пула `/wishes`: элемент списка в `main`.
export function poolItems(page: Page) {
  return page.getByRole('main').getByRole('listitem');
}

// Желания пула в порядке W-1 (F2: `created_at` и `id` по убыванию) — обходом всех страниц.
export async function listPoolIdsViaApi(page: Page): Promise<string[]> {
  const result = await page.evaluate(async () => {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string =
        cursor === null ? '/api/wishes' : `/api/wishes?cursor=${encodeURIComponent(cursor)}`;
      const response = await fetch(url, { credentials: 'include' });
      if (response.status !== 200) return { status: response.status, ids };
      const page = (await response.json()) as {
        wishes: { id: string }[];
        nextCursor: string | null;
      };
      ids.push(...page.wishes.map((wish) => wish.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    return { status: 200, ids };
  });
  expect(result.status, 'ответ W-1 `GET /api/wishes`').toBe(200);
  return result.ids;
}
