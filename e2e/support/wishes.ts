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

// Страница должна быть открыта на адресе приложения (любой путь): иначе `Origin` чужой.
// Желания создаются по очереди в порядке массива: последнее — первое в пуле.
export async function createWishesViaApi(
  page: Page,
  wishes: readonly WishRequest[],
): Promise<CreatedWish[]> {
  const result = await page.evaluate(async (inputs) => {
    const created: { id: string; title: string }[] = [];
    for (const input of inputs) {
      const response = await fetch('/api/wishes', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: input.title,
          description: input.description ?? null,
          url: input.url ?? null,
          price: input.price ?? null,
          currency: input.currency ?? null,
          imageUrl: input.imageUrl ?? null,
          store: input.store ?? null,
          parseStatus: input.parseStatus ?? null,
        }),
      });
      if (response.status !== 201) {
        // Тело отказа — конверт ошибки с кодами полей; данных сессии в нём нет.
        return { failedStatus: response.status, body: await response.text(), created };
      }
      const wish = (await response.json()) as { id: string; title: string };
      created.push({ id: wish.id, title: wish.title });
    }
    return { failedStatus: null, body: null, created };
  }, wishes);
  expect(
    { status: result.failedStatus, body: result.body },
    'ответ W-2 `POST /api/wishes`',
  ).toEqual({ status: null, body: null });
  return result.created;
}

export async function createWishViaApi(page: Page, wish: WishRequest): Promise<CreatedWish> {
  const [created] = await createWishesViaApi(page, [wish]);
  if (!created) throw new Error('W-2 не вернул желание');
  return created;
}

// Элементы пула `/wishes`: элемент списка в `main`.
export function poolItems(page: Page) {
  return page.getByRole('main').getByRole('listitem');
}
