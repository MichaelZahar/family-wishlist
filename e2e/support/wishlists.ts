import { expect, type Page } from '@playwright/test';

import { t } from './app.ts';

// Вишлисты F4 без UI: L-1, L-2 из контекста страницы (specs/003-wishlists/quickstart.md,
// «Автоматическая проверка»). Запрос `fetch` страницы несёт её cookie сессии и заголовок `Origin`
// приложения: без `Origin` L-2 отвечает `403` (FR-045). Лимитов частоты у роутов F4 нет.
//
// Удаление созданных вишлистов (L-5) и создание событий (EV-2) появятся с US4 и US5: помощник
// дополняется в T058 и T070. До этого сценарии не удаляют свои вишлисты (лимит 50, D-15).

export interface CreatedWishlist {
  id: string;
  title: string;
}

// Страница должна быть открыта на адресе приложения (любой путь): иначе `Origin` чужой.
export async function createWishlistViaApi(page: Page, title: string): Promise<CreatedWishlist> {
  const result = await page.evaluate(async (wishlistTitle) => {
    const response = await fetch('/api/wishlists', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: wishlistTitle }),
    });
    if (response.status !== 201) {
      // Тело отказа — конверт ошибки с кодами полей; данных сессии в нём нет.
      return { status: response.status, body: await response.text(), created: null };
    }
    const wishlist = (await response.json()) as { id: string; title: string };
    return { status: 201, body: null, created: { id: wishlist.id, title: wishlist.title } };
  }, title);
  expect({ status: result.status, body: result.body }, 'ответ L-2 `POST /api/wishlists`').toEqual({
    status: 201,
    body: null,
  });
  if (!result.created) throw new Error('L-2 не вернул вишлист');
  return result.created;
}

// Вишлисты актора из L-1 в порядке списка.
export async function listWishlistsViaApi(page: Page): Promise<CreatedWishlist[]> {
  const result = await page.evaluate(async () => {
    const response = await fetch('/api/wishlists', { credentials: 'include' });
    const body: unknown = await response.json();
    return { status: response.status, body };
  });
  expect(result.status, 'ответ L-1 `GET /api/wishlists`').toBe(200);
  return (result.body as { wishlists: CreatedWishlist[] }).wishlists.map(({ id, title }) => ({
    id,
    title,
  }));
}

export async function openWishlists(page: Page) {
  await page
    .getByRole('navigation', { name: t('nav.label') })
    .getByRole('link', { name: t('nav.wishlists') })
    .click();
  await expect(page).toHaveURL('/wishlists');
  await expect(
    page.getByRole('heading', { level: 1, name: t('wishlists.list.title') }),
  ).toBeVisible();
}

// Элементы списка на странице: вишлисты на `/wishlists`, желания на `/wishlists/:id`,
// желания пула на `/wishlists/:id/add`.
export function listItems(page: Page) {
  return page.getByRole('main').getByRole('listitem');
}
