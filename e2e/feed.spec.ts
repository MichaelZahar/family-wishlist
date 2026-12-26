import { AxeBuilder } from '@axe-core/playwright';
import type { Locator, Page, Route } from '@playwright/test';

import {
  childProfilesResponseSchema,
  feedCountResponseSchema,
  feedResponseSchema,
  remindersResponseSchema,
  WISH_FIELDS,
  type FeedEntry,
  type FeedResponse,
} from '../packages/shared/src/index.js';
import {
  expect,
  expectLoginPage,
  expectNoHorizontalScroll,
  LANGUAGE,
  routeProfileLanguage,
  t,
  test,
  uniqueSuffix,
} from './support/app.ts';
import { profileSwitcher } from './support/children.ts';
import { translate, type Language } from './support/i18n.ts';
import {
  readSharedFamily,
  SHARED_ACCESS_OWNER_STATE,
  SHARED_ADMIN_STATE,
} from './support/shared-family.ts';
import {
  createWishesViaApi,
  deleteWishesViaApi,
  type CreatedWish,
  type WishRequest,
} from './support/wishes.ts';
import {
  addWishesViaApi,
  createWishlistViaApi,
  deleteWishlistsViaApi,
  familyProfileIdViaApi,
  shareWishlistViaApi,
  type CreatedWishlist,
} from './support/wishlists.ts';

// F14 · Лента обновлений (specs/009-updates-feed). Роли общей семьи (research.md, R-17): владелец —
// `accessOwner`, получатель — admin. Проект Playwright `feed` идёт после `children`: до него admin
// получает вишлист ребёнка (F8 US5–US7), а `access.spec.ts` US6 меняет имя `accessOwner`.
// Сценарии идут по очереди и удаляют свои вишлисты и желания в `finally` (P-12).
// Сроки не проверяются (R-16): чтобы получить «изменено» и «исчезло» без ожидания, желание
// добавляется в вишлист до его открытия (Q-96).
// Записи отбираются по вишлисту сценария, запись «вам открыли вишлист» — отдельный вид (US4).
// Выход из общих сессий ЗАПРЕЩЁН: файлы `storageState` делят все воркеры.
//
// Расход лимитов (файл): 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1, 0 × L-14, 0 × W-6.
// 60 в минуту на пользователя у каждого роута (R-17). Числа — по журналу API за прогон; FD-1 и
// FD-3 — admin + `accessOwner`, остальное — `accessOwner`. В `pnpm dev` `StrictMode` может удвоить
// FD-1 и FD-3: предел — вдвое больше.
//
// | Сценарий | W-4 | W-5 | L-5 | L-7 | L-8 | L-12 | L-13 | FD-1   | FD-3   |
// | -------- | --- | --- | --- | --- | --- | ---- | ---- | ------ | ------ |
// | US1      | 1   | 3   | 1   | 2   | 1   | 1    | 0    | 1 + 0  | 1 + 0  |
// | US2      | 2   | 1   | 1   | 1   | 0   | 1    | 1    | 2 + 1  | 2 + 1  |
// | US3      | 2   | 1   | 1   | 1   | 0   | 1    | 0    | 3 + 0  | 3 + 0  |
// | US4      | 0   | 0   | 1   | 0   | 0   | 1    | 0    | 1 + 0  | 1 + 0  |
// | US5      | 1   | 4   | 2   | 3   | 0   | 2    | 0    | 1 + 0  | 1 + 0  |
// | T092     | 1   | 3   | 1   | 2   | 1   | 1    | 0    | 2 + 0  | 2 + 0  |
// | T093     | 2   | 2   | 1   | 1   | 0   | 1    | 0    | 2 + 0  | 2 + 0  |
// | Итого    | 9   | 14  | 8   | 10  | 2   | 8    | 1    | 12 + 1 | 12 + 1 |
//
// L-5 — вишлисты сценария в `finally`. За весь прогон у `accessOwner`: L-5 — 36 из 60, L-12 — 31,
// L-13 — 4 (R-17). Без лимита — FD-2: 33 (US1 — 3, US2 — 7, US3 — 9, US4 — 4, US5 — 4, T092 — 5,
// T093 — 1). Подмены до API не доходят:
// следующая страница FD-1 (T092), FD-2 с числом 120 (T092, T093) и RM-1 (T093).

const WCAG_21_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
// Предел названий желания и вишлиста, предел отображаемого имени.
const TITLE_MAX = 200;
const NAME_MAX = 80;

function navigation(page: Page, language: Language = LANGUAGE): Locator {
  return page.getByRole('navigation', { name: translate(language, 'nav.label') });
}

// Пункт «Обновления»; со счётчиком (US3) его имя длиннее: «Обновления, …».
function feedLink(page: Page): Locator {
  return navigation(page).getByRole('link', { name: new RegExp(`^${t('nav.feed')}(,|$)`) });
}

// Записи ленты — пункты списка верхнего уровня: в пакетном «добавлено» есть вложенный список
// названий (US5), его пункты в счёт записей не попадают.
function feedList(page: Page): Locator {
  return page.getByRole('main').locator('> ul');
}

// Лента загружена: список или пустое состояние. Без этого проверка «записи нет» прошла бы
// до ответа FD-1 или на странице с ошибкой.
async function expectFeedLoaded(page: Page, language: Language = LANGUAGE) {
  await expect(page).toHaveURL('/feed');
  const main = page.getByRole('main');
  await expect(
    main.getByRole('heading', { level: 1, name: translate(language, 'feed.title') }),
  ).toBeVisible();
  await expect(
    feedList(page).or(main.getByText(translate(language, 'feed.empty'), { exact: true })),
  ).toBeVisible();
}

async function openFeed(page: Page, language: Language = LANGUAGE) {
  await page.goto('/feed');
  await expectFeedLoaded(page, language);
}

// Текст с формой числа: суффикс ключа — по `Intl.PluralRules`, как у i18next.
function countText(
  key: 'feed.newCount' | 'feed.added' | 'reminders.count',
  count: number,
  language: Language = LANGUAGE,
): string {
  const suffix = new Intl.PluralRules(language).select(count);
  return translate(language, `${key}_${suffix}`).replace('{{count}}', String(count));
}

// Доступное имя пункта «Обновления» при `count` новых записях (R-15); 0 — без счётчика.
function feedLinkName(count: number): string {
  return count === 0 ? t('nav.feed') : `${t('nav.feed')}, ${countText('feed.newCount', count)}`;
}

async function expectFeedCount(page: Page, count: number) {
  await expect(
    navigation(page).getByRole('link', { name: feedLinkName(count), exact: true }),
  ).toBeVisible();
}

// Открывает `/wishes` полной загрузкой и возвращает число FD-2. Ожидание ответа обязательно:
// до него счётчика нет, и проверка «счётчика нет» прошла бы сама.
async function openPoolAndReadCount(page: Page): Promise<number> {
  const loaded = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/api/feed/count',
  );
  await page.goto('/wishes');
  const response = await loaded;
  expect(response.status(), 'ответ FD-2 `GET /api/feed/count`').toBe(200);
  const { count } = (await response.json()) as { count: number };
  await page.waitForLoadState('networkidle');
  await expectFeedCount(page, count);
  return count;
}

// Переход в ленту по пункту навигации, без перезагрузки страницы.
async function clickFeed(page: Page) {
  await feedLink(page).click();
  await expectFeedLoaded(page);
}

// Все записи вишлиста.
function wishlistRows(page: Page, wishlistTitle: string): Locator {
  return feedList(page)
    .locator('> li')
    .filter({
      has: page.getByRole('link', { name: wishlistTitle, exact: true }),
    });
}

// Записи об изменениях желаний вишлиста, без «вам открыли вишлист» (US4).
function changeRows(page: Page, wishlistTitle: string): Locator {
  return wishlistRows(page, wishlistTitle).filter({ hasNotText: t('feed.opened') });
}

function openedRows(page: Page, wishlistTitle: string): Locator {
  return wishlistRows(page, wishlistTitle).filter({ hasText: t('feed.opened') });
}

// Пометка «Новое» (US3).
function newMark(scope: Locator): Locator {
  return scope.getByText(t('feed.new'), { exact: true });
}

// Строка с текстом записи: первая после пометки «Новое», если она есть.
function entryLine(row: Locator): Locator {
  return row
    .locator('p')
    .filter({ hasNotText: new RegExp(`^${t('feed.new')}$`) })
    .first();
}

// Текст записи из локали: теги `<bdi>` в тексте страницы не видны.
function entryText(
  key: 'feed.addedOne' | 'feed.updated' | 'feed.removed',
  title: string,
  fields: readonly string[] = [],
): string {
  return t(key)
    .replace(/<\/?bdi>/g, '')
    .replace('{{title}}', title)
    .replace('{{fields}}', fields.map((field) => t(`feed.field.${field}`)).join(', '));
}

// Изменяющий запрос владельца из контекста страницы: cookie сессии и `Origin` приложения.
async function sendViaApi(page: Page, method: 'PUT' | 'DELETE', path: string, body?: WishRequest) {
  return page.evaluate(
    async (request) => {
      const response = await fetch(request.path, {
        method: request.method,
        credentials: 'include',
        ...(request.body === null
          ? {}
          : { headers: { 'Content-Type': 'application/json' }, body: request.body }),
      });
      return response.status;
    },
    { method, path, body: body === undefined ? null : JSON.stringify(body) },
  );
}

// W-4 — полная замена полей: непереданное необязательное поле очищается.
async function updateWishViaApi(page: Page, wishId: string, wish: WishRequest) {
  const status = await sendViaApi(page, 'PUT', `/api/wishes/${encodeURIComponent(wishId)}`, wish);
  expect(status, 'ответ W-4 `PUT /api/wishes/:wishId`').toBe(200);
}

// L-8: желание исключено из вишлиста и остаётся в пуле.
async function removeWishViaApi(page: Page, wishlistId: string, wishId: string) {
  const path = `/api/wishlists/${encodeURIComponent(wishlistId)}/wishes/${encodeURIComponent(wishId)}`;
  const status = await sendViaApi(page, 'DELETE', path);
  expect(status, 'ответ L-8 `DELETE /api/wishlists/:wishlistId/wishes/:wishId`').toBe(204);
}

// L-13: отзыв доступа получателя.
async function revokeShareViaApi(page: Page, wishlistId: string, profileId: string) {
  const path = `/api/wishlists/${encodeURIComponent(wishlistId)}/shares/${encodeURIComponent(profileId)}`;
  const status = await sendViaApi(page, 'DELETE', path);
  expect(status, 'ответ L-13 `DELETE /api/wishlists/:wishlistId/shares/:profileId`').toBe(204);
}

// Данные сценария у `accessOwner`; удаляются `remove` в `finally` (P-12).
function ownerData(page: Page) {
  const wishIds: string[] = [];
  const wishlistIds: string[] = [];
  return {
    async createWish(wish: WishRequest): Promise<CreatedWish> {
      const [created] = await createWishesViaApi(page, [wish]);
      if (!created) throw new Error('W-2 не вернул желание');
      wishIds.push(created.id);
      return created;
    },
    async createWishlist(title: string): Promise<CreatedWishlist> {
      const wishlist = await createWishlistViaApi(page, title);
      wishlistIds.push(wishlist.id);
      return wishlist;
    },
    async remove() {
      try {
        await deleteWishlistsViaApi(page, wishlistIds);
      } finally {
        await deleteWishesViaApi(page, wishIds);
      }
    },
  };
}

// --- T092, T093: доступность и 360 px ---

// Ответ FD-1 изменяет `change`: запрос первой страницы доходит до API, следующих — нет. Ответ
// проверяет схема контракта: подмена, которая с ним разошлась, роняет сценарий.
async function routeFeed(
  page: Page,
  change: (first: FeedResponse) => FeedResponse,
  nextPage?: FeedResponse,
) {
  await page.route(
    (url) => url.pathname === '/api/feed',
    async (route: Route) => {
      if (new URL(route.request().url()).searchParams.has('cursor')) {
        if (!nextPage) throw new Error('следующая страница FD-1 не ожидается');
        await route.fulfill({ json: feedResponseSchema.parse(nextPage) });
        return;
      }
      const response = await route.fetch();
      expect(response.status(), 'ответ FD-1 `GET /api/feed`').toBe(200);
      const first = feedResponseSchema.parse(await response.json());
      await route.fulfill({ response, json: feedResponseSchema.parse(change(first)) });
    },
  );
}

const FEED_COUNT_URL = '**/api/feed/count';

// Ответ FD-2 целиком — подмена, до API запрос не доходит.
async function routeFeedCount(page: Page, count: number) {
  await page.route(FEED_COUNT_URL, async (route) => {
    await route.fulfill({ json: feedCountResponseSchema.parse({ count }) });
  });
}

// Записи только для вёрстки и разметки: в БД их нет, ссылки не открываются.
const fakeId = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

const fakeWishlists = (titles: readonly string[], firstId: number) =>
  titles.map((title, index) => ({ id: fakeId(firstId + index), title }));

function fakeEntries(input: {
  ownerDisplayName: string;
  batchTitles: string[];
  batchWishlist: string;
  updatedTitle: string;
  updatedWishlists: string[];
  removedTitle: string;
  removedWishlists: string[];
}): FeedEntry[] {
  const base = { time: new Date().toISOString(), ownerDisplayName: input.ownerDisplayName };
  return [
    {
      ...base,
      id: fakeId(1),
      type: 'wish_added',
      wishCount: 12,
      wishTitles: input.batchTitles,
      wishlists: fakeWishlists([input.batchWishlist], 11),
    },
    {
      ...base,
      id: fakeId(2),
      type: 'wish_updated',
      wishTitle: input.updatedTitle,
      changedFields: [...WISH_FIELDS],
      wishlists: fakeWishlists(input.updatedWishlists, 21),
    },
    {
      ...base,
      id: fakeId(3),
      type: 'wish_removed',
      wishTitle: input.removedTitle,
      wishlists: fakeWishlists(input.removedWishlists, 31),
    },
  ];
}

const longWord = (prefix: string) =>
  `${prefix}${'длинноеназваниебезпробелов'.repeat(8)}`.slice(0, TITLE_MAX);
const hebrewTitle = (prefix: string) =>
  `${prefix} ${'רשימת משאלות ארוכה '.repeat(12)}`.slice(0, TITLE_MAX - 1).padEnd(TITLE_MAX, 'ת');

// SC-011: 0 нарушений любого уровня. В отчёт — правило, уровень и селекторы узлов.
async function expectNoViolations(page: Page, selector: string, state: string) {
  const { violations } = await new AxeBuilder({ page })
    .include(selector)
    .withTags(WCAG_21_AA)
    .analyze();
  expect(
    violations.map(({ id, impact, nodes }) => ({
      rule: id,
      impact,
      targets: nodes.map((node) => node.target.join(' ')),
    })),
    `нарушения WCAG 2.1 AA: ${state}`,
  ).toEqual([]);
}

// `Tab` с текущего места, пока фокус не окажется на `target`.
async function tabTo(page: Page, target: Locator, name: string) {
  let reached = false;
  for (let step = 0; step < 40 && !reached; step += 1) {
    await page.keyboard.press('Tab');
    reached = await target.evaluate((element) => {
      const scope = globalThis as unknown as { document: { activeElement: unknown } };
      return scope.document.activeElement === element;
    });
  }
  expect(reached, `${name}: достижимо \`Tab\``).toBe(true);
}

// N-UX-01, P-18: в шапке и записях ленты элементы не выходят за край окна, не обрезаны и не
// пересекаются; короткие подписи — в одну строку. Отсутствия прокрутки страницы недостаточно:
// обрезанный или перекрытый текст её не даёт. Возвращает найденные нарушения.
async function layoutProblems(page: Page): Promise<string[]> {
  return page.evaluate<string[]>(`(() => {
    const problems = [];
    const width = document.documentElement.clientWidth;
    const name = (element) => element.tagName.toLowerCase() + ' «' + element.textContent.trim().slice(0, 24) + '»';
    const shown = (element) => !element.closest('.visually-hidden, .nav-count-separator, option');
    const check = (group, blocks) => {
      for (const element of group.querySelectorAll('*')) {
        if (!shown(element)) continue;
        for (const rect of element.getClientRects()) {
          if (rect.left < -0.5 || rect.right > width + 0.5) problems.push('за краем окна: ' + name(element));
        }
        if (getComputedStyle(element).display !== 'inline' && element.scrollWidth > element.clientWidth + 1) {
          problems.push('содержимое шире элемента: ' + name(element));
        }
      }
      const boxes = blocks.map((element) => [element, element.getBoundingClientRect()]);
      boxes.forEach(([first, a], index) => {
        for (const [second, b] of boxes.slice(index + 1)) {
          if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) {
            problems.push('пересекаются: ' + name(first) + ' и ' + name(second));
          }
        }
      });
    };
    const header = document.querySelector('header');
    const headerBlocks = [...header.querySelectorAll('nav a, nav button, .profile-switcher label, .profile-switcher select')];
    check(header, headerBlocks);
    // F11: число — у значка вкладки: внутри неё, подпись не закрывает.
    for (const count of header.querySelectorAll('.nav-tabs .nav-count')) {
      const box = count.getBoundingClientRect();
      const tab = count.closest('a').getBoundingClientRect();
      const label = document.createRange();
      label.selectNode(count.parentElement.firstChild);
      if (box.left < tab.left || box.right > tab.right || box.top < tab.top) problems.push('число вне вкладки');
      if (box.bottom > label.getBoundingClientRect().top + 2) problems.push('число закрывает подпись');
    }
    const rows = [...document.querySelectorAll('main > ul > li')];
    for (const row of rows) check(row, [...row.querySelectorAll('p, a, li')]);

    const oneLine = [
      ...header.querySelectorAll('nav a, nav button, .profile-switcher label'),
      ...document.querySelectorAll('main > ul > li .feed-new, main button'),
    ];
    for (const element of oneLine) {
      const tops = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        // F11: число — у значка вкладки, над подписью; его место проверяет check.
        if (!shown(walker.currentNode.parentElement) || walker.currentNode.parentElement.closest('.nav-count')) continue;
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        for (const rect of range.getClientRects()) {
          if (rect.width > 0) tops.push((rect.top + rect.bottom) / 2);
        }
      }
      if (tops.length === 0) problems.push('нет текста: ' + element.outerHTML.slice(0, 60));
      else if (Math.max(...tops) - Math.min(...tops) > 8) problems.push('не в одну строку: ' + name(element));
    }
    return problems;
  })()`);
}

test.describe.serial('F14: лента обновлений', () => {
  // `page` — владелец `accessOwner`; получатель admin — отдельный контекст.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  let adminId = '';

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    adminId = await familyProfileIdViaApi(page, readSharedFamily().admin.displayName);
  });

  // T042 · US1 (сценарии 1, 2, 4).
  test('F14 US1 (AC-1, AC-2, AC-3, FR-002, FR-003, FR-004, FR-008, SC-001): владелец добавил, изменил и исключил желания — у admin три записи, новые первыми; вишлист из записи — за ≤ 2 действия', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    const run = uniqueSuffix();

    try {
      const priced: WishRequest = { title: `F14 цена ${run}`, price: '1111', currency: 'RUB' };
      const updated = await data.createWish(priced);
      const removed = await data.createWish({ title: `F14 исключено ${run}` });
      const added = await data.createWish({ title: `F14 добавлено ${run}` });
      const wishlist = await data.createWishlist(`F14 вишлист US1 ${run}`);
      await addWishesViaApi(page, wishlist.id, [updated.id, removed.id]);
      await shareWishlistViaApi(page, wishlist.id, [adminId]);

      await addWishesViaApi(page, wishlist.id, [added.id]);
      await updateWishViaApi(page, updated.id, { ...priced, price: '2222' });
      await removeWishViaApi(page, wishlist.id, removed.id);

      await test.step('SC-001: действие 1 — «Обновления» в навигации с `/wishes`', async () => {
        await adminPage.goto('/wishes');
        await feedLink(adminPage).click();
        await expectFeedLoaded(adminPage);
      });

      const rows = changeRows(adminPage, wishlist.title);

      await test.step('AC-1…AC-3: «больше нет», «изменено», «добавлено» — новые первыми; владелец и время', async () => {
        await expect(rows).toHaveCount(3);
        await expect(rows.nth(0)).toContainText(entryText('feed.removed', removed.title));
        await expect(rows.nth(1)).toContainText(
          entryText('feed.updated', updated.title, ['price']),
        );
        await expect(rows.nth(2)).toContainText(entryText('feed.addedOne', added.title));
        const owner = t('shared.owner').replace(
          '{{name}}',
          readSharedFamily().accessOwner.displayName,
        );
        for (const row of await rows.all()) {
          await expect(row).toContainText(owner);
          await expect(row.locator('time')).toBeVisible();
        }
      });

      await test.step('FR-003: прежней и новой цены в записи нет', async () => {
        // Название и имя содержат случайные цифры прогона: проверяется только текст об изменении.
        const text = await entryLine(rows.nth(1)).innerText();
        expect(text).toContain(updated.title);
        expect(text.replace(updated.title, '')).not.toMatch(/\d/);
      });

      await test.step('FR-008, SC-001: действие 2 — ссылка записи открывает вишлист', async () => {
        await rows.nth(2).getByRole('link', { name: wishlist.title, exact: true }).click();
        await expect(adminPage).toHaveURL(`/shared/${wishlist.id}`);
        await expect(
          adminPage.getByRole('heading', { level: 1, name: wishlist.title }),
        ).toBeVisible();
      });
    } finally {
      await data.remove();
    }
  });

  // T054 · US2 (сценарии 1, 2, 3, 4, 5).
  test('F14 US2 (AC-5, AC-6, AC-7, FR-010, FR-011, FR-012, FR-015): правка до открытия не видна; у владельца записей нет; доступ отозван — записей нет без повторного входа; без сессии — вход', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    const run = uniqueSuffix();

    try {
      const input: WishRequest = { title: `F14 желание ${run}`, price: '1111', currency: 'RUB' };
      const wish = await data.createWish(input);
      const wishlist = await data.createWishlist(`F14 вишлист US2 ${run}`);
      await addWishesViaApi(page, wishlist.id, [wish.id]);

      const beforeSharing: WishRequest = { ...input, price: '2222' };
      await updateWishViaApi(page, wish.id, beforeSharing);
      await shareWishlistViaApi(page, wishlist.id, [adminId]);
      await updateWishViaApi(page, wish.id, {
        ...beforeSharing,
        url: 'https://shop.example.test/f14',
      });

      await test.step('AC-5, AC-6, FR-011: у admin одна запись — ссылка; цены, изменённой до открытия, и «добавлено» нет', async () => {
        await openFeed(adminPage);
        const rows = changeRows(adminPage, wishlist.title);
        await expect(rows).toHaveCount(1);
        await expect(entryLine(rows)).toHaveText(entryText('feed.updated', wish.title, ['url']));
      });

      await test.step('AC-5, FR-010: у владельца записей своего вишлиста нет', async () => {
        await openFeed(page);
        await expect(page.getByRole('main')).not.toContainText(wishlist.title);
        await expect(page.getByRole('main')).not.toContainText(wish.title);
      });

      await test.step('AC-7, FR-012: доступ отозван — в той же сессии admin записей нет, записи об отзыве тоже', async () => {
        await revokeShareViaApi(page, wishlist.id, adminId);
        await openFeed(adminPage);
        await expect(adminPage.getByRole('main')).not.toContainText(wishlist.title);
        await expect(adminPage.getByRole('main')).not.toContainText(wish.title);
      });

      await test.step('AC-5, FR-015: `/feed` без сессии — страница входа', async () => {
        const guestPage = await (await openContext()).newPage();
        await guestPage.goto('/feed');
        await expectLoginPage(guestPage);
      });
    } finally {
      await data.remove();
    }
  });

  // T067 · US3 (сценарии 2–5). Число сверяется после его смены на странице (P-25): открытие
  // ленты обнуляет и записи, которые были у admin до сценария.
  test('F14 US3 (AC-15, FR-025, FR-026, FR-027, SC-006): лента открыта на одном устройстве — счётчика нет на обоих; правка — счётчик 1 на `/wishes`, запись «Новое»; после ухода и возврата пометок нет', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const [deviceA, deviceB] = await Promise.all(
      [1, 2].map(async () => (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage()),
    );
    if (!deviceA || !deviceB) throw new Error('страницы устройств admin не открыты');
    const run = uniqueSuffix();

    try {
      const input: WishRequest = { title: `F14 счётчик ${run}`, price: '1111', currency: 'RUB' };
      const wish = await data.createWish(input);
      const wishlist = await data.createWishlist(`F14 вишлист US3 ${run}`);
      await addWishesViaApi(page, wishlist.id, [wish.id]);
      await shareWishlistViaApi(page, wishlist.id, [adminId]);
      const firstEdit: WishRequest = { ...input, price: '2222' };
      await updateWishViaApi(page, wish.id, firstEdit);

      await test.step('FR-025: на обоих устройствах одинаковый счётчик — открытие вишлиста и правка', async () => {
        const count = await openPoolAndReadCount(deviceA);
        expect(count).toBeGreaterThanOrEqual(2);
        expect(await openPoolAndReadCount(deviceB)).toBe(count);
      });

      await test.step('AC-15, FR-026, FR-027: лента открыта на устройстве 1 — записи «Новое», счётчика нет на обоих', async () => {
        await clickFeed(deviceA);
        await expect(newMark(changeRows(deviceA, wishlist.title))).toHaveCount(1);
        await expect(newMark(openedRows(deviceA, wishlist.title))).toHaveCount(1);
        await expectFeedCount(deviceA, 0);
        expect(await openPoolAndReadCount(deviceB)).toBe(0);
      });

      await test.step('SC-006: владелец меняет желание — счётчик 1 на `/wishes` обоих устройств', async () => {
        await updateWishViaApi(page, wish.id, {
          ...firstEdit,
          url: 'https://shop.example.test/f14',
        });
        expect(await openPoolAndReadCount(deviceB)).toBe(1);
        expect(await openPoolAndReadCount(deviceA)).toBe(1);
      });

      await test.step('FR-026: «Новое» — только у записи о правке; просмотренное открытие вишлиста без пометки', async () => {
        await clickFeed(deviceA);
        const rows = changeRows(deviceA, wishlist.title);
        await expect(rows).toHaveCount(1);
        await expect(entryLine(rows)).toHaveText(
          entryText('feed.updated', wish.title, ['url', 'price']),
        );
        await expect(newMark(rows)).toHaveCount(1);
        await expect(openedRows(deviceA, wishlist.title)).toHaveCount(1);
        await expect(newMark(deviceA.getByRole('main'))).toHaveCount(1);
        await expectFeedCount(deviceA, 0);
      });

      await test.step('AC-15: уход со страницы и возврат — записи на месте, пометок нет', async () => {
        await navigation(deviceA)
          .getByRole('link', { name: t('nav.wishes'), exact: true })
          .click();
        await expect(deviceA).toHaveURL('/wishes');
        await clickFeed(deviceA);
        await expect(wishlistRows(deviceA, wishlist.title)).toHaveCount(2);
        await expect(newMark(deviceA.getByRole('main'))).toHaveCount(0);
      });
    } finally {
      await data.remove();
    }
  });

  // T073 · US4 (сценарий 1). Вишлист пустой: в ленте только его открытие.
  test('F14 US4 (AC-16, FR-022, FR-025, SC-001): владелец открыл вишлист — счётчик +1, запись «Вам открыли вишлист», переход в вишлист', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();

    try {
      const wishlist = await data.createWishlist(`F14 вишлист US4 ${uniqueSuffix()}`);
      const before = await openPoolAndReadCount(adminPage);

      await test.step('FR-025: вишлист открыт — счётчик больше на 1', async () => {
        await shareWishlistViaApi(page, wishlist.id, [adminId]);
        expect(await openPoolAndReadCount(adminPage)).toBe(before + 1);
      });

      await test.step('AC-16, FR-022: одна запись «Вам открыли вишлист», «Новое», владелец и время; счётчика нет', async () => {
        await clickFeed(adminPage);
        const row = wishlistRows(adminPage, wishlist.title);
        await expect(row).toHaveCount(1);
        await expect(entryLine(row)).toHaveText(t('feed.opened'));
        await expect(newMark(row)).toHaveCount(1);
        await expect(row).toContainText(
          t('shared.owner').replace('{{name}}', readSharedFamily().accessOwner.displayName),
        );
        await expect(row.locator('time')).toBeVisible();
        await expectFeedCount(adminPage, 0);
      });

      await test.step('FR-008, SC-001: ссылка записи открывает вишлист', async () => {
        await wishlistRows(adminPage, wishlist.title)
          .getByRole('link', { name: wishlist.title, exact: true })
          .click();
        await expect(adminPage).toHaveURL(`/shared/${wishlist.id}`);
        await expect(
          adminPage.getByRole('heading', { level: 1, name: wishlist.title }),
        ).toBeVisible();
      });
    } finally {
      await data.remove();
    }
  });

  // T079 · US5 (сценарии 5, 7, 12).
  test('F14 US5 (AC-19, AC-20, FR-035, FR-037): три желания одним действием — одна запись с числом и названиями; правка желания из двух вишлистов — одна запись с двумя ссылками; счётчик +2', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    const run = uniqueSuffix();

    try {
      const input: WishRequest = { title: `F14 общее ${run}`, price: '1111', currency: 'RUB' };
      const common = await data.createWish(input);
      const batch: CreatedWish[] = [];
      for (const number of [1, 2, 3]) {
        batch.push(await data.createWish({ title: `F14 пакет ${String(number)} ${run}` }));
      }
      const first = await data.createWishlist(`F14 вишлист US5-1 ${run}`);
      const second = await data.createWishlist(`F14 вишлист US5-2 ${run}`);
      for (const wishlist of [first, second]) {
        await addWishesViaApi(page, wishlist.id, [common.id]);
        await shareWishlistViaApi(page, wishlist.id, [adminId]);
      }
      const before = await openPoolAndReadCount(adminPage);

      await test.step('одно добавление трёх желаний и одна правка — счётчик больше на 2', async () => {
        await addWishesViaApi(
          page,
          first.id,
          batch.map(({ id }) => id),
        );
        await updateWishViaApi(page, common.id, { ...input, price: '2222' });
        expect(await openPoolAndReadCount(adminPage)).toBe(before + 2);
      });

      await clickFeed(adminPage);
      // Новые первыми: правка, затем пакет.
      const firstRows = changeRows(adminPage, first.title);

      await test.step('AC-19, FR-035: одна запись «Добавлено 3 желания» с названиями в порядке вишлиста', async () => {
        await expect(firstRows).toHaveCount(2);
        const row = firstRows.nth(1);
        await expect(entryLine(row)).toHaveText(countText('feed.added', 3));
        // L-7 добавляет в порядке пула: созданное последним — первое.
        await expect(row.getByRole('listitem')).toHaveText(
          batch.map(({ title }) => title).reverse(),
        );
        await expect(row.getByRole('link')).toHaveText([first.title]);
      });

      await test.step('AC-20, FR-037: правка — одна запись со ссылками на оба вишлиста, открытый последним — первый', async () => {
        const rows = changeRows(adminPage, second.title);
        await expect(rows).toHaveCount(1);
        await expect(entryLine(rows)).toHaveText(
          entryText('feed.updated', common.title, ['price']),
        );
        await expect(entryLine(firstRows.nth(0))).toHaveText(
          entryText('feed.updated', common.title, ['price']),
        );
        const links = rows.getByRole('link');
        await expect(links).toHaveText([second.title, first.title]);
        await expect(links.nth(0)).toHaveAttribute('href', `/shared/${second.id}`);
        await expect(links.nth(1)).toHaveAttribute('href', `/shared/${first.id}`);
      });

      await test.step('FR-008: вторая ссылка записи открывает свой вишлист', async () => {
        await changeRows(adminPage, second.title)
          .getByRole('link', { name: first.title, exact: true })
          .click();
        await expect(adminPage).toHaveURL(`/shared/${first.id}`);
        await expect(adminPage.getByRole('heading', { level: 1, name: first.title })).toBeVisible();
      });
    } finally {
      await data.remove();
    }
  });

  // T092.
  test('F14 T092 (SC-011, N-UX-02): «Обновления» пустые, с записью каждого вида и со следующей страницей — 0 нарушений WCAG 2.1 AA; ссылки и «Показать ещё» работают с клавиатуры', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    const run = uniqueSuffix();

    try {
      await test.step('пустая лента: 0 нарушений', async () => {
        await openFeed(adminPage);
        await expect(adminPage.getByText(t('feed.empty'), { exact: true })).toBeVisible();
        await expectFeedCount(adminPage, 0);
        await expectNoViolations(adminPage, 'html', 'пустая лента');
      });

      const input: WishRequest = { title: `F14 a11y цена ${run}`, price: '1111', currency: 'RUB' };
      const updated = await data.createWish(input);
      const removed = await data.createWish({ title: `F14 a11y исключено ${run}` });
      const added = await data.createWish({ title: `F14 a11y добавлено ${run}` });
      const wishlist = await data.createWishlist(`F14 вишлист a11y ${run}`);
      await addWishesViaApi(page, wishlist.id, [updated.id, removed.id]);
      await shareWishlistViaApi(page, wishlist.id, [adminId]);
      await addWishesViaApi(page, wishlist.id, [added.id]);
      await updateWishViaApi(page, updated.id, { ...input, price: '2222' });
      await removeWishViaApi(page, wishlist.id, removed.id);

      await test.step('счётчик в навигации: 0 нарушений', async () => {
        expect(await openPoolAndReadCount(adminPage)).toBe(4);
        // Контраст axe не проверяет у текста из одного символа и у `aria-hidden`, а число такое
        // (R-15). Поэтому «99+» — подменой FD-2, атрибут на время проверки снят; цвета прежние.
        await routeFeedCount(adminPage, 120);
        await adminPage.goto('/wishes');
        await expectFeedCount(adminPage, 120);
        const visibleCount = feedLink(adminPage).getByText('99+', { exact: true });
        await expect(visibleCount).toHaveAttribute('aria-hidden', 'true');
        await visibleCount.evaluate((element) => {
          (element as unknown as { removeAttribute(name: string): void }).removeAttribute(
            'aria-hidden',
          );
        });
        await expectNoViolations(adminPage, 'header', 'счётчик «Обновления»');
        await adminPage.unroute(FEED_COUNT_URL);
      });

      // Вторая страница — подмена (R-17): пакет и записи с несколькими вишлистами.
      const updatedWishlists = ['F14 первый', 'F14 второй', 'F14 третий'];
      await routeFeed(adminPage, (first) => ({ ...first, nextCursor: 'e2e-next' }), {
        entries: fakeEntries({
          ownerDisplayName: 'Галина',
          batchTitles: ['Атлас мира', 'Гамак', 'Глобус'],
          batchWishlist: 'F14 пакет',
          updatedTitle: 'Настольная игра',
          updatedWishlists,
          removedTitle: 'Палатка',
          removedWishlists: ['F14 четвёртый'],
        }),
        nextCursor: null,
        asOf: null,
        viewedAt: null,
      });

      const rows = feedList(adminPage).locator('> li');

      await test.step('записи каждого вида: 0 нарушений', async () => {
        await clickFeed(adminPage);
        await expect(rows).toHaveCount(4);
        for (const [index, text] of [
          entryText('feed.removed', removed.title),
          entryText('feed.updated', updated.title, ['price']),
          entryText('feed.addedOne', added.title),
          t('feed.opened'),
        ].entries()) {
          await expect(entryLine(rows.nth(index))).toHaveText(text);
        }
        await expect(newMark(rows)).toHaveCount(4);
        // Счётчик исчезает после FD-3: до этого шапка меняется во время проверки.
        await expectFeedCount(adminPage, 0);
        await expectNoViolations(adminPage, 'html', 'записи каждого вида');
      });

      await test.step('`Tab` проходит ссылку каждой записи и «Показать ещё»; `Enter` загружает следующую страницу', async () => {
        for (const row of await rows.all()) {
          await tabTo(adminPage, row.getByRole('link'), 'ссылка записи');
        }
        const loadMore = adminPage.getByRole('button', { name: t('feed.loadMore'), exact: true });
        await tabTo(adminPage, loadMore, '«Показать ещё»');
        await adminPage.keyboard.press('Enter');
        await expect(rows).toHaveCount(7);
        await expect(loadMore).toHaveCount(0);
      });

      await test.step('пакет и несколько вишлистов: 0 нарушений; `Tab` проходит каждую ссылку', async () => {
        await expectNoViolations(adminPage, 'html', 'пакет и несколько вишлистов');
        await rows.nth(3).getByRole('link').focus();
        for (const title of ['F14 пакет', ...updatedWishlists, 'F14 четвёртый']) {
          await tabTo(
            adminPage,
            rows.getByRole('link', { name: title, exact: true }),
            `ссылка «${title}»`,
          );
        }
      });

      await test.step('`Enter` на ссылке записи открывает вишлист', async () => {
        await rows.nth(0).getByRole('link').focus();
        await adminPage.keyboard.press('Enter');
        await expect(adminPage).toHaveURL(`/shared/${wishlist.id}`);
        await expect(
          adminPage.getByRole('heading', { level: 1, name: wishlist.title }),
        ).toBeVisible();
      });
    } finally {
      await data.remove();
    }
  });

  // T093. Язык — подмена E-2 (`routeProfileLanguage`). Переключатель F8, счётчик F15, «99+» и
  // записи с предельными названиями — подмены CH-1, RM-1, FD-2 и FD-1 (R-17): проверяется вёрстка.
  test('F14 T093 (US1.8, SC-010, N-UX-01, P-18): «Обновления» при 360 px на ru и en — названия из 200 символов и на иврите, пакет, несколько вишлистов, оба счётчика и переключатель профиля без прокрутки, обрезки и пересечений; подписи в одну строку', async ({
    page,
    openContext,
  }) => {
    const { admin } = readSharedFamily();
    const data = ownerData(page);
    const adminPage = await (
      await openContext({
        storageState: SHARED_ADMIN_STATE,
        viewport: { width: 360, height: 740 },
      })
    ).newPage();
    const run = uniqueSuffix();

    await adminPage.route('**/api/family/children', async (route) => {
      const response = await route.fetch();
      const { children } = childProfilesResponseSchema.parse(await response.json());
      const child = {
        id: fakeId(41),
        displayName: 'Ж'.repeat(NAME_MAX),
        manager: { profileId: adminId, displayName: admin.displayName },
      };
      const json = childProfilesResponseSchema.parse({ children: [...children, child] });
      await route.fulfill({ response, json });
    });
    await adminPage.route(
      (url) => url.pathname === '/api/reminders',
      async (route) => {
        const today = new URL(route.request().url()).searchParams.get('today');
        const reminder = {
          eventId: fakeId(42),
          eventTitle: 'F14 событие',
          yearly: false,
          occurrenceDate: today,
          daysLeft: 0,
          ownerDisplayName: 'Галина',
          wishlists: fakeWishlists(['F14 напоминание'], 43),
        };
        await route.fulfill({ json: remindersResponseSchema.parse({ reminders: [reminder] }) });
      },
    );
    await routeFeedCount(adminPage, 120);
    const batchTitles = [longWord('Первое'), 'W'.repeat(TITLE_MAX), hebrewTitle('3')];
    const updatedWishlists = ['Книги', longWord('Длинный'), 'Дача', 'На Новый год'];
    for (const title of [...batchTitles, longWord('Длинный')]) {
      expect(title).toHaveLength(TITLE_MAX);
    }
    await routeFeed(adminPage, (first) => ({
      ...first,
      viewedAt: null,
      nextCursor: 'e2e-next',
      entries: [
        ...first.entries,
        ...fakeEntries({
          ownerDisplayName: 'Б'.repeat(NAME_MAX),
          batchTitles,
          batchWishlist: longWord('Пакет'),
          updatedTitle: longWord('Желание'),
          updatedWishlists,
          removedTitle: hebrewTitle('4'),
          removedWishlists: [hebrewTitle('5'), longWord('Исчезло')],
        }),
      ],
    }));

    try {
      const wishes: { id: string; input: WishRequest }[] = [];
      for (const title of [longWord(`F14${run}`), hebrewTitle(run)]) {
        const input: WishRequest = { title, price: '1111', currency: 'RUB' };
        wishes.push({ id: (await data.createWish(input)).id, input });
      }
      const wishlist = await data.createWishlist(longWord(`F14вишлист${run}`));
      await addWishesViaApi(
        page,
        wishlist.id,
        wishes.map(({ id }) => id),
      );
      await shareWishlistViaApi(page, wishlist.id, [adminId]);
      for (const { id, input } of wishes) {
        await updateWishViaApi(page, id, { ...input, price: '2222' });
      }

      for (const language of ['ru', 'en'] as const) {
        await test.step(language, async () => {
          await routeProfileLanguage(adminPage, language);
          await openFeed(adminPage, language);
          await expect(adminPage.locator('html')).toHaveAttribute('lang', language);

          // Всё, что проверяет вёрстка, на странице: иначе проверка прошла бы впустую.
          const rows = feedList(adminPage).locator('> li');
          await expect(rows).toHaveCount(6);
          for (const { input } of wishes) {
            await expect(rows.filter({ hasText: input.title })).toHaveCount(1);
          }
          await expect(
            rows.getByText(translate(language, 'feed.new'), { exact: true }),
          ).toHaveCount(6);
          await expect(
            rows.getByText(countText('feed.added', 12, language), { exact: true }),
          ).toHaveCount(1);
          await expect(
            adminPage.getByRole('button', { name: translate(language, 'feed.loadMore') }),
          ).toBeVisible();
          for (const name of [
            `${translate(language, 'nav.shared')}, ${countText('reminders.count', 1, language)}`,
            `${translate(language, 'nav.feed')}, ${countText('feed.newCount', 120, language)}`,
          ]) {
            await expect(
              navigation(adminPage, language).getByRole('link', { name, exact: true }),
            ).toBeVisible();
          }
          await expect(profileSwitcher(adminPage, language)).toBeVisible();

          await expectNoHorizontalScroll(adminPage);
          // F11: на узком экране часть пунктов — под «Меню».
          await adminPage
            .getByRole('button', { name: translate(language, 'nav.menu'), exact: true })
            .click();
          expect(await layoutProblems(adminPage), 'нарушения вёрстки при 360 px').toEqual([]);
        });
      }
    } finally {
      await data.remove();
    }
  });
});
