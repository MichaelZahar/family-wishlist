import type { Locator, Page } from '@playwright/test';

import { expect, expectLoginPage, LANGUAGE, t, test, uniqueSuffix } from './support/app.ts';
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
// 60 в минуту на пользователя (R-17), кроме FD-3 — у него лимита нет. Числа — по журналу API за
// прогон; FD-1 и FD-3 — admin + `accessOwner`. В `pnpm dev` `StrictMode` может удвоить FD-1:
// предел — вдвое больше.
//
// | Сценарий | W-4 | W-5 | L-7 | L-8 | FD-1  | FD-3  |
// | -------- | --- | --- | --- | --- | ----- | ----- |
// | US1      | 1   | 3   | 2   | 1   | 1 + 0 | 1 + 0 |
// | US2      | 2   | 1   | 1   | 0   | 2 + 1 | 2 + 1 |
// | US3      | 2   | 1   | 1   | 0   | 3 + 0 | 3 + 0 |
// | US4      | 0   | 0   | 0   | 0   | 1 + 0 | 1 + 0 |
// | US5      | 1   | 4   | 3   | 0   | 1 + 0 | 1 + 0 |
// | Итого    | 6   | 9   | 7   | 1   | 8 + 1 | 8 + 1 |
//
// Без лимита также FD-2 — 27 (US1 — 3, US2 — 7, US3 — 9, US4 — 4, US5 — 4) и L-12 — 6 (US5 — 2,
// остальные — по одному).

function navigation(page: Page): Locator {
  return page.getByRole('navigation', { name: t('nav.label') });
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
async function expectFeedLoaded(page: Page) {
  await expect(page).toHaveURL('/feed');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1, name: t('feed.title') })).toBeVisible();
  await expect(feedList(page).or(main.getByText(t('feed.empty'), { exact: true }))).toBeVisible();
}

async function openFeed(page: Page) {
  await page.goto('/feed');
  await expectFeedLoaded(page);
}

// Текст с формой числа: суффикс ключа — по `Intl.PluralRules`, как у i18next.
function countText(key: 'feed.newCount' | 'feed.added', count: number): string {
  const suffix = new Intl.PluralRules(LANGUAGE).select(count);
  return t(`${key}_${suffix}`).replace('{{count}}', String(count));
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
});
