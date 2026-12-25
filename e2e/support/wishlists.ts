import { expect, type Locator, type Page } from '@playwright/test';

import { expectNoHorizontalScroll, routeProfileLanguage, t, uniqueSuffix } from './app.ts';
import { translate, type Language } from './i18n.ts';
import {
  createWishViaApi,
  deleteWishesViaApi,
  profileHeaders,
  type CreatedWish,
  type ProfileScopeOptions,
  type WishRequest,
} from './wishes.ts';

// Вишлисты и события F4 без UI: L-1, L-2, L-5, L-7, EV-1, EV-2, EV-5 и L-12 F5 из контекста страницы (specs/003-wishlists/quickstart.md,
// «Автоматическая проверка»). Запрос `fetch` страницы несёт её cookie сессии и заголовок `Origin`
// приложения: без `Origin` изменяющие роуты отвечают `403` (FR-045). Лимитов частоты у роутов F4 нет.
//
// Сценарий удаляет созданные вишлисты в конце (`deleteWishlistsViaApi`): у профиля ≤ 50 вишлистов
// (D-15), и созданные события (`deleteEventsViaApi`): у профиля ≤ 50 событий (D-17).

export interface CreatedWishlist {
  id: string;
  title: string;
}

// Страница должна быть открыта на адресе приложения (любой путь): иначе `Origin` чужой.
// `eventId` — привязка к своему событию (L-2, FR-003); `options.profileId` — вишлист детского
// профиля актора (`X-Profile-Id`, F8), `eventId` — тогда событие этого профиля (FR-014).
export async function createWishlistViaApi(
  page: Page,
  title: string,
  eventId?: string,
  options: ProfileScopeOptions = {},
): Promise<CreatedWishlist> {
  const result = await page.evaluate(
    async ({ body, scope }) => {
      const response = await fetch('/api/wishlists', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...scope },
        body: JSON.stringify(body),
      });
      if (response.status !== 201) {
        // Тело отказа — конверт ошибки с кодами полей; данных сессии в нём нет.
        return { status: response.status, body: await response.text(), created: null };
      }
      const wishlist = (await response.json()) as { id: string; title: string };
      return { status: 201, body: null, created: { id: wishlist.id, title: wishlist.title } };
    },
    {
      body: eventId === undefined ? { title } : { title, eventId },
      scope: profileHeaders(options),
    },
  );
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

// L-7: желания добавляются пакетами ≤ 50 (`AddWishesInput`); новые — в конце, в порядке пула.
// `options.profileId` — вишлист и желания детского профиля актора (`X-Profile-Id`, F8).
export async function addWishesViaApi(
  page: Page,
  wishlistId: string,
  wishIds: readonly string[],
  options: ProfileScopeOptions = {},
) {
  const statuses = await page.evaluate(
    async ({ id, ids, scope }) => {
      const result: number[] = [];
      for (let start = 0; start < ids.length; start += 50) {
        const response = await fetch(`/api/wishlists/${encodeURIComponent(id)}/wishes`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', ...scope },
          body: JSON.stringify({ wishIds: ids.slice(start, start + 50) }),
        });
        result.push(response.status);
      }
      return result;
    },
    { id: wishlistId, ids: [...wishIds], scope: profileHeaders(options) },
  );
  expect(statuses, 'ответы L-7 `POST /api/wishlists/:wishlistId/wishes`').toEqual(
    statuses.map(() => 204),
  );
  return statuses.length;
}

// L-5: очистка в конце сценария. `404` — вишлист уже удалён сценарием (через UI) или не создан.
// `options.profileId` — вишлисты детского профиля актора (`X-Profile-Id`, F8).
export async function deleteWishlistsViaApi(
  page: Page,
  wishlistIds: readonly string[],
  options: ProfileScopeOptions = {},
) {
  const statuses = await page.evaluate(
    async ({ ids, scope }) => {
      const result: number[] = [];
      for (const id of ids) {
        const response = await fetch(`/api/wishlists/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          credentials: 'include',
          headers: scope,
        });
        result.push(response.status);
      }
      return result;
    },
    { ids: [...wishlistIds], scope: profileHeaders(options) },
  );
  for (const status of statuses) {
    expect([204, 404], 'ответ L-5 `DELETE /api/wishlists/:wishlistId`').toContain(status);
  }
}

// F5 (specs/006-wishlist-access/contracts/api.md): E-4 `GET /api/family/members` — профиль
// участника семьи актора по отображаемому имени. Имена аккаунтов e2e уникальны на запуск.
export async function familyProfileIdViaApi(page: Page, displayName: string): Promise<string> {
  const result = await page.evaluate(async () => {
    const response = await fetch('/api/family/members', { credentials: 'include' });
    const body: unknown = await response.json();
    return { status: response.status, body };
  });
  expect(result.status, 'ответ E-4 `GET /api/family/members`').toBe(200);
  const members = (result.body as { members: { profileId: string; displayName: string }[] })
    .members;
  const found = members.filter((member) => member.displayName === displayName);
  expect(found, 'участник семьи с этим именем — один').toHaveLength(1);
  return found[0]?.profileId ?? '';
}

// F5, L-12 `POST /api/wishlists/:wishlistId/shares` из контекста страницы: запрос несёт cookie
// сессии и `Origin` приложения — без `Origin` L-12 отвечает `403` (FR-041). Страница открыта на
// адресе приложения. Лимита частоты у L-12 нет (R-20); `profileIds` — 1…50 профилей семьи.
// `options.profileId` — вишлист детского профиля актора (`X-Profile-Id`, F8).
export async function shareWishlistViaApi(
  page: Page,
  wishlistId: string,
  profileIds: readonly string[],
  options: ProfileScopeOptions = {},
) {
  const result = await page.evaluate(
    async ({ id, ids, scope }) => {
      const response = await fetch(`/api/wishlists/${encodeURIComponent(id)}/shares`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...scope },
        body: JSON.stringify({ profileIds: ids }),
      });
      // Тело отказа — конверт ошибки с кодами полей; данных сессии в нём нет.
      const body = response.status === 204 ? null : await response.text();
      return { status: response.status, body };
    },
    { id: wishlistId, ids: [...profileIds], scope: profileHeaders(options) },
  );
  expect(result, 'ответ L-12 `POST /api/wishlists/:wishlistId/shares`').toEqual({
    status: 204,
    body: null,
  });
}

// L-13: отзыв доступа получателя `profileId`.
export async function revokeShareViaApi(page: Page, wishlistId: string, profileId: string) {
  const status = await page.evaluate(
    async (path) => (await fetch(path, { method: 'DELETE', credentials: 'include' })).status,
    `/api/wishlists/${encodeURIComponent(wishlistId)}/shares/${encodeURIComponent(profileId)}`,
  );
  expect(status, 'ответ L-13 `DELETE /api/wishlists/:wishlistId/shares/:profileId`').toBe(204);
}

// L-15: отзыв ссылки для гостей.
export async function revokeShareLinkViaApi(page: Page, wishlistId: string) {
  const status = await page.evaluate(
    async (path) => (await fetch(path, { method: 'DELETE', credentials: 'include' })).status,
    `/api/wishlists/${encodeURIComponent(wishlistId)}/link`,
  );
  expect(status, 'ответ L-15 `DELETE /api/wishlists/:wishlistId/link`').toBe(204);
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

// Желания вишлиста на `/wishlists/:id`: строки с действием «Исключить». С F5 на странице есть
// блок «Доступ» со своими списками получателей и участников (specs/006-wishlist-access): их строки
// без «Исключить» и в состав вишлиста не входят.
export function wishlistWishItems(page: Page) {
  return listItems(page).filter({
    has: page.getByRole('button', { name: t('wishlists.view.removeWish'), exact: true }),
  });
}

export interface EventFixture {
  type: 'birthday' | 'anniversary' | 'custom';
  title: string;
  date: string;
  yearly: boolean;
}

export interface CreatedEvent extends EventFixture {
  id: string;
}

// EV-2: событие актора; страница открыта на адресе приложения. `options.profileId` — событие
// детского профиля актора (`X-Profile-Id`, F8).
export async function createEventViaApi(
  page: Page,
  input: EventFixture,
  options: ProfileScopeOptions = {},
): Promise<CreatedEvent> {
  const result = await page.evaluate(
    async ({ body, scope }) => {
      const response = await fetch('/api/events', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...scope },
        body: JSON.stringify(body),
      });
      if (response.status !== 201) {
        return { status: response.status, body: await response.text(), created: null };
      }
      return { status: 201, body: null, created: (await response.json()) as CreatedEvent };
    },
    { body: input, scope: profileHeaders(options) },
  );
  expect({ status: result.status, body: result.body }, 'ответ EV-2 `POST /api/events`').toEqual({
    status: 201,
    body: null,
  });
  if (!result.created) throw new Error('EV-2 не вернул событие');
  return result.created;
}

// EV-1: события актора, новые первыми.
export async function listEventsViaApi(page: Page): Promise<CreatedEvent[]> {
  const result = await page.evaluate(async () => {
    const response = await fetch('/api/events', { credentials: 'include' });
    const body: unknown = await response.json();
    return { status: response.status, body };
  });
  expect(result.status, 'ответ EV-1 `GET /api/events`').toBe(200);
  return (result.body as { events: CreatedEvent[] }).events;
}

// EV-5: очистка в конце сценария. `404` — событие уже удалено сценарием или не создано.
// `options.profileId` — события детского профиля актора (`X-Profile-Id`, F8).
export async function deleteEventsViaApi(
  page: Page,
  eventIds: readonly string[],
  options: ProfileScopeOptions = {},
) {
  const statuses = await page.evaluate(
    async ({ ids, scope }) => {
      const result: number[] = [];
      for (const id of ids) {
        const response = await fetch(`/api/events/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          credentials: 'include',
          headers: scope,
        });
        result.push(response.status);
      }
      return result;
    },
    { ids: [...eventIds], scope: profileHeaders(options) },
  );
  for (const status of statuses) {
    expect([204, 404], 'ответ EV-5 `DELETE /api/events/:eventId`').toContain(status);
  }
}

// Локальная календарная дата `YYYY-MM-DD` (quickstart.md, «Автоматическая проверка»): будущая —
// через год от сегодняшней, прошедшая — вчера.
export function localDate({ years = 0, days = 0 }: { years?: number; days?: number }): string {
  const date = new Date();
  date.setFullYear(date.getFullYear() + years);
  date.setDate(date.getDate() + days);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Текст `EventDate` (R-18) для языка ru: разовое — полная дата, ежегодное — день и месяц.
export function eventDateText(date: string, yearly: boolean): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const options: Intl.DateTimeFormatOptions = yearly
    ? { timeZone: 'UTC', day: 'numeric', month: 'long' }
    : { timeZone: 'UTC', dateStyle: 'long' };
  return new Intl.DateTimeFormat('ru', options).format(Date.UTC(year, month - 1, day));
}

// Набор для страниц F4 (a11y, мобильная ширина): желание, будущее событие и вишлист с этим
// событием и желанием. Удаляется `deleteWishlistFixture` в `finally`.
export interface WishlistFixture {
  wish: CreatedWish;
  event: CreatedEvent;
  wishlist: CreatedWishlist;
}

export async function createWishlistFixture(
  page: Page,
  titles: { wish: WishRequest; event: string; wishlist: string },
): Promise<WishlistFixture> {
  const wish = await createWishViaApi(page, titles.wish);
  const event = await createEventViaApi(page, {
    type: 'birthday',
    title: titles.event,
    date: localDate({ years: 1 }),
    yearly: true,
  });
  const wishlist = await createWishlistViaApi(page, titles.wishlist, event.id);
  await addWishesViaApi(page, wishlist.id, [wish.id]);
  return { wish, event, wishlist };
}

export async function deleteWishlistFixture(page: Page, fixture: Partial<WishlistFixture>) {
  if (fixture.wishlist) await deleteWishlistsViaApi(page, [fixture.wishlist.id]);
  if (fixture.event) await deleteEventsViaApi(page, [fixture.event.id]);
  if (fixture.wish) await deleteWishesViaApi(page, [fixture.wish.id]);
}

// Ручной проход F3, шаг 27 (2026-12-06): длинное название (200) и ссылка (2000 символов, без мест
// переноса) — кнопка «Исключить» в строке желания сжималась, подпись переносилась по слогам.
export const LONG_LINK_URL_LENGTH = 2000;

export function longLinkWish(suffix: string): WishRequest {
  const title = `Длинное название ${suffix} ${'оченьдлинноеназваниежелания'.repeat(10)}`
    .slice(0, 200)
    .trim();
  const head = `https://shop.example.test/item/${suffix}/`;
  const tail = `?run=${suffix}`;
  const url = `${head}${'a'.repeat(LONG_LINK_URL_LENGTH - head.length - tail.length)}${tail}`;
  return { title, url, store: `Магазин-${'м'.repeat(100)}`.slice(0, 100), parseStatus: 'success' };
}

interface ButtonMeasure {
  // Число строк подписи: строки текста — разные `top` прямоугольников Range.
  lines: number;
  scrollWidth: number;
  clientWidth: number;
  left: number;
  right: number;
  height: number;
}

async function measureButton(button: Locator): Promise<ButtonMeasure> {
  return button.evaluate((element) => {
    type Rect = { top: number; left: number; right: number; width: number; height: number };
    type Range = { selectNodeContents(node: unknown): void; getClientRects(): ArrayLike<Rect> };
    const { document } = globalThis as unknown as { document: { createRange(): Range } };
    const box = element as unknown as {
      scrollWidth: number;
      clientWidth: number;
      getBoundingClientRect(): Rect;
    };
    const range = document.createRange();
    range.selectNodeContents(element);
    const tops = new Set(
      Array.from(range.getClientRects())
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map((rect) => Math.round(rect.top)),
    );
    const rect = box.getBoundingClientRect();
    return {
      lines: tops.size,
      scrollWidth: box.scrollWidth,
      clientWidth: box.clientWidth,
      left: rect.left,
      right: rect.right,
      height: rect.height,
    };
  });
}

// Кнопка «Исключить» строки желания на `/wishlists/:wishlistId` видна целиком: подпись в одну
// строку и не обрезана, кнопка внутри строки, высота — как у кнопки строки-образца с коротким
// названием. `label` — подпись в языке страницы.
export async function expectRemoveButtonFits(row: Locator, reference: Locator, label: string) {
  const button = row.getByRole('button', { name: label, exact: true });
  const referenceButton = reference.getByRole('button', { name: label, exact: true });
  await expect(button).toBeVisible();
  await expect(button).toHaveText(label);
  await expect(referenceButton).toBeVisible();

  const measure = await measureButton(button);
  const sample = await measureButton(referenceButton);
  const rowBox = await row.boundingBox();
  expect(rowBox, 'строка желания на странице').not.toBeNull();
  const { x, width } = rowBox ?? { x: 0, width: 0 };

  expect(sample.lines, `подпись «${label}» строки-образца — одна строка`).toBe(1);
  expect(measure.lines, `подпись «${label}» — одна строка`).toBe(1);
  expect(
    measure.scrollWidth,
    `подпись «${label}» не обрезана: scrollWidth ≤ clientWidth`,
  ).toBeLessThanOrEqual(measure.clientWidth);
  expect(
    Math.abs(measure.height - sample.height),
    `высота кнопки «${label}» (${String(measure.height)}) — как у строки-образца (${String(sample.height)})`,
  ).toBeLessThanOrEqual(1);
  expect(measure.left, 'кнопка не выходит за левый край строки').toBeGreaterThanOrEqual(x - 0.5);
  expect(measure.right, 'кнопка не выходит за правый край строки').toBeLessThanOrEqual(
    x + width + 0.5,
  );
}

// Сценарий шага 27 на текущей ширине окна: вишлист из желания `longLinkWish` и желания-образца
// с коротким названием (L-2, L-7, W-2), страница — на языке `language` (`routeProfileLanguage`).
// Данные создаются внутри `try` и удаляются в `finally` (пул admin делят сценарии).
// Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6.
export async function expectLongLinkRemoveButtonFits(page: Page, language: Language) {
  const label = translate(language, 'wishlists.view.removeWish');
  await routeProfileLanguage(page, language);
  const run = uniqueSuffix();
  await page.goto('/');
  const wishIds: string[] = [];
  const wishlistIds: string[] = [];
  try {
    const long = await createWishViaApi(page, longLinkWish(run));
    wishIds.push(long.id);
    const short = await createWishViaApi(page, { title: `Коротко ${run}` });
    wishIds.push(short.id);
    const wishlist = await createWishlistViaApi(page, `Длинная ссылка ${run}`);
    wishlistIds.push(wishlist.id);
    await addWishesViaApi(page, wishlist.id, [long.id, short.id]);

    await page.goto(`/wishlists/${wishlist.id}`);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
    // Состав загружен: проверки строк — после ответа L-6.
    await expect(page.getByRole('main').getByRole('status')).toHaveCount(0);
    const rowOf = (title: string) =>
      listItems(page).filter({ has: page.getByRole('link', { name: title, exact: true }) });
    const row = rowOf(long.title);
    const reference = rowOf(short.title);
    await expect(row).toHaveCount(1);
    await expect(reference).toHaveCount(1);
    await expect(row.getByRole('link', { name: long.title, exact: true })).toBeVisible();

    await expectRemoveButtonFits(row, reference, label);
    await expectNoHorizontalScroll(page);
  } finally {
    await deleteWishlistsViaApi(page, wishlistIds);
    await deleteWishesViaApi(page, wishIds);
  }
}

// F5 (T070, T071; specs/006-wishlist-access/research.md, R-24): описание желания из 2000 символов
// (максимум F2) — слова и участок без мест переноса.
export const LONG_DESCRIPTION_LENGTH = 2000;

export function longDescription(suffix: string): string {
  const head = `Описание ${suffix}. ${'Подробное описание подарка. '.repeat(60)}`;
  return `${head}${'ж'.repeat(LONG_DESCRIPTION_LENGTH - head.length)}`;
}

// F5: вишлист владельца с событием и желанием со всеми полями (W-2, EV-2, L-2, L-7), открытый
// получателю `recipientName` (E-4, L-12). Удаляется `deleteWishlistFixture` в `finally`.
export async function createSharedWishlistFixture(
  page: Page,
  titles: { wish: WishRequest; event: string; wishlist: string },
  recipientName: string,
): Promise<WishlistFixture> {
  const fixture = await createWishlistFixture(page, titles);
  try {
    await shareWishlistViaApi(page, fixture.wishlist.id, [
      await familyProfileIdViaApi(page, recipientName),
    ]);
  } catch (error) {
    await deleteWishlistFixture(page, fixture);
    throw error;
  }
  return fixture;
}
