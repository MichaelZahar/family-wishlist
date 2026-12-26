import type { Locator, Page } from '@playwright/test';

import {
  describeSecretLink,
  expect,
  expectLoginPage,
  expectRowButtonFits,
  LOCALE,
  openSecretLink,
  readSecretLink,
  secretToken,
  t,
  test,
  uniqueSuffix,
  watchTokenInRequestUrls,
  type SecretLink,
} from './support/app.ts';
import { translate } from './support/i18n.ts';
import {
  CLIPBOARD_PERMISSIONS,
  LINK_PAGE_IMAGE_ORIGIN,
  routeLinkImages,
} from './support/link-pages.ts';
import {
  readSharedFamily,
  SHARED_ACCESS_OWNER_STATE,
  SHARED_EMPTY_POOL_STATE,
  SHARED_PARSE_MEMBER_1_STATE,
  SHARED_PARSE_MEMBER_2_STATE,
} from './support/shared-family.ts';
import { createWishesViaApi, deleteWishesViaApi, type WishRequest } from './support/wishes.ts';
import {
  addWishesViaApi,
  createEventViaApi,
  createWishlistViaApi,
  deleteEventsViaApi,
  deleteWishlistsViaApi,
  eventDateText,
  familyProfileIdViaApi,
  listItems,
  localDate,
  openWishlists,
  shareWishlistViaApi,
  wishlistWishItems,
} from './support/wishlists.ts';

// F5 · Доступ к вишлисту (specs/006-wishlist-access). Роли общей семьи (research.md, R-20):
// владелец вишлистов — `accessOwner` (`SHARED_ACCESS_OWNER_STATE`), получатель — `parseMember1`,
// пустое «Открытые мне» — `emptyPoolMember`. Вишлисты admin и `member` сценарии F5 не создают.
// Сценарии файла идут по очереди в одном воркере: место вишлиста в «Открытые мне» `parseMember1`
// не пересекается между сценариями. Каждый сценарий удаляет свои вишлисты, события и желания (L-5).
// Выход из общих сессий ЗАПРЕЩЁН: файлы `storageState` делят все воркеры.

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

function formatPrice(amount: number, currency: string): string {
  return new Intl.NumberFormat(LOCALE, { style: 'currency', currency }).format(amount);
}

// Цена на гостевой странице `/s` — по локали браузера (FR-031, R-17), 2 знака после запятой.
function formatGuestPrice(locale: string, amount: string, currency: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(amount));
}

// G-1 `GET /api/public/wishlist` (specs/006-wishlist-access/contracts/api.md): токен — только
// в заголовке `Authorization`.
const PUBLIC_WISHLIST_PATH = '/api/public/wishlist';

function ownerText(displayName: string): string {
  return t('shared.owner').replace('{{name}}', displayName);
}

async function expectImageLoaded(image: Locator) {
  await expect
    .poll(() =>
      image.evaluate((element) => (element as unknown as { naturalWidth: number }).naturalWidth),
    )
    .toBeGreaterThan(0);
}

// Строка вишлиста на `/wishlists` и на «Открытые мне»: элемент списка со ссылкой-названием.
function rowOf(page: Page, title: string): Locator {
  return listItems(page).filter({ has: page.getByRole('link', { name: title, exact: true }) });
}

test.describe('US1: открыть вишлист участнику семьи', () => {
  // T029 · User Story 1 · quickstart.md, шаги 1–4 (AC-1, SC-001, SC-002; FR-001, FR-002, FR-007…
  // FR-012, FR-015). Вишлист, событие и 3 желания `accessOwner` — через W-2, EV-2, L-2, L-7;
  // открытие `parseMember1` — через UI блока «Доступ» (L-12). Данные удаляются в `finally`.
  // Расход лимитов: 0 × E-1, 0 × E-10 (1 × E-10 — участник `accessOwner` в `setup`), 0 × G-1,
  // 0 × L-14.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('AC-1, SC-001, SC-002: владелец открывает вишлист участнику за ≤ 3 действия; получатель видит его за ≤ 2 действия без действий изменения', async ({
    page,
    openContext,
  }) => {
    const { accessOwner, parseMember1 } = readSharedFamily();
    const run = uniqueSuffix();
    const wishlistTitle = `Для получателя ${run}`;
    const event = {
      type: 'birthday' as const,
      title: `День рождения ${run}`,
      date: localDate({ years: 1 }),
      yearly: true,
    };
    // Все поля желания (FR-012): картинка, магазин, цена, ссылка, описание.
    const wishInputs: WishRequest[] = [1, 2, 3].map((index) => ({
      title: `Подарок ${String(index)} ${run}`,
      description: `Описание подарка ${String(index)} ${run}`,
      url: `https://shop.example.test/item/${String(index)}?run=${run}`,
      price: String(1000 * index),
      currency: 'EUR',
      imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/access/${String(index)}-${run}.png`,
      store: `Магазин ${String(index)} ${run}`,
      parseStatus: 'success',
    }));

    const wishlistOrder = [...wishInputs].reverse();

    const wishIds: string[] = [];
    const eventIds: string[] = [];
    const wishlistIds: string[] = [];
    let wishlistId = '';

    try {
      await test.step('quickstart, шаг 1 (FR-007): вишлист с событием и 3 желаниями — пометки «Открыт» нет', async () => {
        await page.goto('/');
        const wishes = await createWishesViaApi(page, wishInputs);
        wishIds.push(...wishes.map((wish) => wish.id));
        const created = await createEventViaApi(page, event);
        eventIds.push(created.id);
        const wishlist = await createWishlistViaApi(page, wishlistTitle, created.id);
        wishlistIds.push(wishlist.id);
        wishlistId = wishlist.id;
        // L-7: желания одного запроса встают в порядке пула — созданное последним первым
        // (F4 AC-2). Порядок вишлиста — `wishlistOrder`.
        await addWishesViaApi(page, wishlist.id, wishIds);

        await openWishlists(page);
        const row = rowOf(page, wishlistTitle);
        await expect(row).toHaveCount(1);
        await expect(row).not.toContainText(t('wishlists.list.open'));
      });

      await test.step('quickstart, шаг 2 (FR-009): у участника без открытых ему вишлистов «Открытые мне» пусто', async () => {
        const emptyPage = await (
          await openContext({ storageState: SHARED_EMPTY_POOL_STATE })
        ).newPage();
        await emptyPage.goto('/');
        await emptyPage
          .getByRole('navigation', { name: t('nav.label') })
          .getByRole('link', { name: t('nav.shared') })
          .click();
        await expect(emptyPage).toHaveURL('/shared');
        await expect(
          emptyPage.getByRole('heading', { level: 1, name: t('shared.list.title') }),
        ).toBeVisible();
        await expect(emptyPage.getByText(t('shared.list.empty'), { exact: true })).toBeVisible();
        await expect(listItems(emptyPage)).toHaveCount(0);
      });

      await test.step('quickstart, шаг 3 (AC-1, FR-001, FR-002, FR-007, SC-001): блок «Доступ» — получатель за ≤ 3 действия, в списке «Открыт»', async () => {
        await rowOf(page, wishlistTitle)
          .getByRole('link', { name: wishlistTitle, exact: true })
          .click();
        await expect(page).toHaveURL(`/wishlists/${wishlistId}`);
        await expect(page.getByRole('heading', { level: 1, name: wishlistTitle })).toBeVisible();

        const access = page.getByRole('region', { name: t('wishlists.access.title') });
        await expect(access).toBeVisible();
        await expect(
          access.getByText(t('wishlists.access.noRecipients'), { exact: true }),
        ).toBeVisible();

        // SC-001: действия считаются со страницы вишлиста.
        let actions = 0;
        const checkbox = access.getByRole('checkbox', {
          name: parseMember1.displayName,
          exact: true,
        });
        // P-13: флажок с асинхронным состоянием — `click()` и ожидание отметки.
        await checkbox.click();
        actions += 1;
        await expect(checkbox).toBeChecked();
        await access.getByRole('button', { name: t('wishlists.access.open'), exact: true }).click();
        actions += 1;
        expect(actions, 'SC-001: действий со страницы вишлиста').toBeLessThanOrEqual(3);

        // Получатель — в списке «Кому открыт»; среди кандидатов его больше нет.
        await expect(
          access.getByRole('checkbox', { name: parseMember1.displayName, exact: true }),
        ).toHaveCount(0);
        await expect(
          access.getByRole('listitem').filter({ hasText: parseMember1.displayName }),
        ).toHaveCount(1);
        await expect(
          access.getByText(t('wishlists.access.noRecipients'), { exact: true }),
        ).toHaveCount(0);

        await openWishlists(page);
        await expect(rowOf(page, wishlistTitle)).toContainText(t('wishlists.list.open'));
      });

      await test.step('quickstart, шаг 4 (AC-1, FR-008, FR-010…FR-012, FR-015, SC-002): получатель открывает вишлист за ≤ 2 действия; все поля, действий изменения нет', async () => {
        const recipientContext = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
        // Картинки `https://images.example.test/…` — из файла (PNG 1 × 1), без сети.
        await routeLinkImages(recipientContext);
        const recipientPage = await recipientContext.newPage();
        await recipientPage.goto('/');
        await expect(recipientPage.getByRole('main')).toBeVisible();

        // SC-002: с любой страницы приложения.
        let actions = 0;
        await recipientPage
          .getByRole('navigation', { name: t('nav.label') })
          .getByRole('link', { name: t('nav.shared') })
          .click();
        actions += 1;
        await expect(recipientPage).toHaveURL('/shared');
        const listRow = rowOf(recipientPage, wishlistTitle);
        await expect(listRow).toHaveCount(1);
        // FR-008: в списке — владелец и событие.
        await expect(listRow).toContainText(ownerText(accessOwner.displayName));
        await expect(listRow).toContainText(
          `${event.title} · ${eventDateText(event.date, event.yearly)}`,
        );
        await listRow.getByRole('link', { name: wishlistTitle, exact: true }).click();
        actions += 1;
        expect(actions, 'SC-002: действий до открытого вишлиста').toBeLessThanOrEqual(2);
        await expect(recipientPage).toHaveURL(new RegExp(`/shared/${UUID}$`));
        expect(new URL(recipientPage.url()).pathname).toBe(`/shared/${wishlistId}`);

        const main = recipientPage.getByRole('main');
        // FR-010: название, имя владельца, событие.
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: wishlistTitle }),
        ).toBeVisible();
        await expect(main).toContainText(ownerText(accessOwner.displayName));
        await expect(main).toContainText(
          `${event.title} · ${eventDateText(event.date, event.yearly)}`,
        );

        // FR-011, FR-012: 3 желания в порядке вишлиста, все поля.
        const rows = listItems(recipientPage);
        await expect(rows).toHaveCount(wishInputs.length);
        for (const [index, input] of wishlistOrder.entries()) {
          const row = rows.nth(index);
          await expect(row).toContainText(input.title);
          await expect(row).toContainText(input.store ?? '');
          await expect(row.getByText(formatPrice(Number(input.price), 'EUR'))).toBeVisible();
          await expect(row.getByRole('link', { name: input.url, exact: true })).toHaveAttribute(
            'href',
            input.url ?? '',
          );
          const image = row.locator('img');
          await expect(image).toHaveCount(1);
          await expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
          await expectImageLoaded(image);

          // Описание свёрнуто; раскрывается на месте, адрес страницы не меняется.
          const description = row.getByText(input.description ?? '', { exact: true });
          await expect(description).toBeHidden();
          await row
            .getByRole('button', { name: t('shared.wish.showDescription'), exact: true })
            .click();
          await expect(description).toBeVisible();
          await expect(recipientPage).toHaveURL(`/shared/${wishlistId}`);
        }

        // FR-015: действий изменения нет — только кнопки описания, «Забронировать» (F6 R-15) и ссылки
        // желаний. Общее число кнопок равно сумме названных: другой кнопки на странице нет.
        const buttons = main.getByRole('button');
        await expect(buttons).toHaveCount(wishInputs.length * 2);
        await expect(
          main.getByRole('button', { name: t('shared.wish.hideDescription'), exact: true }),
        ).toHaveCount(wishInputs.length);
        for (const [index, input] of wishlistOrder.entries()) {
          const reserveName = t('reservations.reserveLabel').replace('{{title}}', input.title);
          await expect(
            rows.nth(index).getByRole('button', { name: reserveName, exact: true }),
          ).toHaveCount(1);
        }
        // F11 (R-PWA-08): кроме ссылок желаний — одна, на «Открытые мне».
        await expect(
          main.getByRole('link', { name: t('shared.view.backToList'), exact: true }),
        ).toHaveAttribute('href', '/shared');
        const links = main.getByRole('link').and(recipientPage.locator(':not([href="/shared"])'));
        await expect(links).toHaveCount(wishInputs.length);
        for (const [index, input] of wishlistOrder.entries()) {
          await expect(links.nth(index)).toHaveAttribute('href', input.url ?? '');
        }
        await expect(main.getByRole('checkbox')).toHaveCount(0);
        await expect(main.getByRole('textbox')).toHaveCount(0);
        for (const key of [
          'wishlists.view.addWishes',
          'wishlists.view.removeWish',
          'wishlists.view.edit',
          'wishlists.view.delete',
          'wishlists.access.title',
        ]) {
          await expect(main.getByText(t(key), { exact: true })).toHaveCount(0);
        }
      });
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteEventsViaApi(page, eventIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});

test.describe('US2: вишлист видят только получатели', () => {
  // T035 · User Story 2 · quickstart.md, шаги 6 и 22 (AC-3, FR-014, FR-038, FR-042). Вишлист и
  // желание `accessOwner` — через W-2, L-2, L-7; открытие `parseMember1` — через L-12
  // (`shareWishlistViaApi`). Член семьи без доступа — `parseMember2`; гость — контекст
  // `openContext` без `storageState`: выход из общих сессий ЗАПРЕЩЁН. Данные удаляются в `finally`.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × G-1, 0 × L-14.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('AC-3, FR-014, FR-042: член семьи без доступа — «Вишлист недоступен» и «не найдено»; получатель без действий изменения; без сессии — `/login`', async ({
    page,
    openContext,
  }) => {
    const { parseMember1 } = readSharedFamily();
    const run = uniqueSuffix();
    const wishlistTitle = `Только для получателя ${run}`;
    const wishTitle = `Тайный подарок ${run}`;

    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    let wishlistId = '';

    try {
      await test.step('подготовка: вишлист `accessOwner` с желанием открыт `parseMember1` (L-12)', async () => {
        await page.goto('/');
        const wishes = await createWishesViaApi(page, [{ title: wishTitle }]);
        wishIds.push(...wishes.map((wish) => wish.id));
        const wishlist = await createWishlistViaApi(page, wishlistTitle);
        wishlistIds.push(wishlist.id);
        wishlistId = wishlist.id;
        await addWishesViaApi(page, wishlist.id, wishIds);
        await shareWishlistViaApi(page, wishlist.id, [
          await familyProfileIdViaApi(page, parseMember1.displayName),
        ]);
      });

      await test.step('quickstart, шаг 6 (AC-3, FR-038): член семьи без доступа — `/shared/<id>` «Вишлист недоступен», `/wishlists/<id>` «не найдено», данных нет', async () => {
        const otherPage = await (
          await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })
        ).newPage();

        await otherPage.goto(`/shared/${wishlistId}`);
        await expect(otherPage).toHaveURL(`/shared/${wishlistId}`);
        const sharedMain = otherPage.getByRole('main');
        await expect(sharedMain.getByRole('alert')).toHaveText(t('shared.view.unavailable'));
        await expect(sharedMain.getByRole('heading', { level: 1 })).toHaveCount(0);
        await expect(sharedMain).not.toContainText(wishlistTitle);
        await expect(sharedMain).not.toContainText(wishTitle);
        await expect(listItems(otherPage)).toHaveCount(0);

        await otherPage.goto(`/wishlists/${wishlistId}`);
        await expect(otherPage).toHaveURL(`/wishlists/${wishlistId}`);
        const ownerMain = otherPage.getByRole('main');
        await expect(ownerMain.getByRole('alert')).toHaveText(t('errors.notFound'));
        await expect(ownerMain.getByRole('heading', { level: 1 })).toHaveCount(0);
        await expect(ownerMain).not.toContainText(wishlistTitle);
        await expect(ownerMain).not.toContainText(wishTitle);
        await expect(
          ownerMain.getByRole('region', { name: t('wishlists.access.title') }),
        ).toHaveCount(0);

        // «Открытые мне» члена семьи без доступа не содержат вишлиста.
        await otherPage.goto('/shared');
        await expect(
          otherPage.getByRole('heading', { level: 1, name: t('shared.list.title') }),
        ).toBeVisible();
        await expect(otherPage.getByRole('main')).not.toContainText(wishlistTitle);
      });

      await test.step('AC-3, FR-014: получатель видит вишлист без действий изменения и блока «Доступ»; страница владельца — «не найдено»', async () => {
        const recipientPage = await (
          await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
        ).newPage();

        await recipientPage.goto(`/shared/${wishlistId}`);
        const main = recipientPage.getByRole('main');
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: wishlistTitle }),
        ).toBeVisible();
        await expect(listItems(recipientPage)).toHaveCount(1);
        await expect(listItems(recipientPage).first()).toContainText(wishTitle);
        await expect(main.getByRole('region', { name: t('wishlists.access.title') })).toHaveCount(
          0,
        );
        await expect(main.getByRole('checkbox')).toHaveCount(0);
        await expect(main.getByRole('textbox')).toHaveCount(0);
        for (const key of [
          'wishlists.view.addWishes',
          'wishlists.view.removeWish',
          'wishlists.view.edit',
          'wishlists.view.delete',
          'wishlists.access.title',
        ]) {
          await expect(main.getByText(t(key), { exact: true })).toHaveCount(0);
        }

        // Страница владельца `/wishlists/<id>` получателю недоступна: L-3 → `404`.
        await recipientPage.goto(`/wishlists/${wishlistId}`);
        const ownerMain = recipientPage.getByRole('main');
        await expect(ownerMain.getByRole('alert')).toHaveText(t('errors.notFound'));
        await expect(ownerMain).not.toContainText(wishlistTitle);
        await expect(
          ownerMain.getByRole('region', { name: t('wishlists.access.title') }),
        ).toHaveCount(0);
      });

      await test.step('quickstart, шаг 22 (FR-042): без сессии `/shared` и `/shared/<id>` — переход на `/login`', async () => {
        // Контекст без `storageState` вместо выхода получателя: общие сессии не завершаются.
        const guestPage = await (await openContext()).newPage();
        await guestPage.goto('/shared');
        await expectLoginPage(guestPage);
        await guestPage.goto(`/shared/${wishlistId}`);
        await expectLoginPage(guestPage);
        await expect(guestPage.getByRole('main')).not.toContainText(wishlistTitle);
      });
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});

test.describe('US3: ссылка для гостя', () => {
  // T051 · User Story 3 · quickstart.md, шаги 7, 8, 10, 16, 19 (AC-5, AC-14, AC-15, SC-001; FR-017,
  // FR-018, FR-023, FR-024, FR-026, FR-028, FR-031, U2). Без мессенджера; заголовки документа `/s`
  // проверяет только тест API T044: dev-сервер Vite их не ставит (R-14). Вишлист, событие
  // и желания `accessOwner` — через W-2, EV-2, L-2, L-7; ссылка — через UI блока «Доступ» (L-14).
  // Гость — контексты `openContext` без `storageState`; получатель `parseMember1` открывает ссылку
  // со своей сессией. Выход из общих сессий ЗАПРЕЩЁН. Данные удаляются в `finally` (L-5).
  // Расход лимитов: 0 × E-1, 0 × E-10, 3 × G-1 (гость, `parseMember1`, гость `de-DE`; `/s`, `/s#`,
  // `/s#<укороченный токен>` G-1 не запрашивают — U2) из ≤ 5, 1 × L-14 у `accessOwner`.
  test.use({
    storageState: SHARED_ACCESS_OWNER_STATE,
    permissions: CLIPBOARD_PERMISSIONS,
  });

  test('AC-5, AC-14, AC-15, FR-017, FR-031, SC-001: владелец выпускает ссылку за ≤ 2 действия; гость видит вишлист без навигации приложения; токена нет в адресах запросов', async ({
    page,
    openContext,
    baseURL,
  }) => {
    const { accessOwner } = readSharedFamily();
    const run = uniqueSuffix();
    const wishlistTitle = `Для гостей ${run}`;
    const event = {
      type: 'birthday' as const,
      title: `Праздник ${run}`,
      date: localDate({ years: 1 }),
      yearly: true,
    };
    const wishInputs: WishRequest[] = [
      { title: `Гостевой подарок 1 ${run}`, price: '1234.50', currency: 'EUR' },
      { title: `Гостевой подарок 2 ${run}` },
    ];
    // L-7: желания одного запроса встают в порядке пула — созданное последним первым (F4 AC-2).
    const wishlistOrder = [...wishInputs].reverse();
    const pricedWish = wishInputs[0];
    if (!pricedWish) throw new Error('нет желания с ценой');

    const wishIds: string[] = [];
    const eventIds: string[] = [];
    const wishlistIds: string[] = [];
    let wishlistId = '';
    let link: SecretLink = { url: '' };
    // G-1 за сценарий по всем страницам (R-20: T051 — ≤ 5).
    let publicRequests = 0;
    const countPublicRequests = (target: Page) => {
      target.on('request', (request) => {
        if (new URL(request.url()).pathname === PUBLIC_WISHLIST_PATH) publicRequests += 1;
      });
    };

    // Вид гостевой страницы (AC-5, FR-023): название, имя владельца, событие, желания в порядке
    // вишлиста; навигации приложения и ссылок на страницы семьи нет.
    async function expectGuestView(
      target: Page,
      expected: { owner: string; event: string; price: string },
    ) {
      const main = target.getByRole('main');
      await expect(target.getByRole('heading', { level: 1, name: wishlistTitle })).toBeVisible();
      await expect(main).toContainText(expected.owner);
      await expect(main).toContainText(expected.event);
      const rows = listItems(target);
      await expect(rows).toHaveCount(wishInputs.length);
      for (const [index, input] of wishlistOrder.entries()) {
        await expect(rows.nth(index)).toContainText(input.title);
      }
      await expect(
        rows
          .filter({ hasText: pricedWish?.title ?? '' })
          .getByText(expected.price, { exact: true }),
      ).toBeVisible();
      await expect(target.getByRole('navigation')).toHaveCount(0);
      for (const path of ['/wishes', '/wishlists', '/events', '/family', '/settings']) {
        await expect(target.locator(`a[href^="${path}"]`)).toHaveCount(0);
      }
      await expect(main.getByRole('checkbox')).toHaveCount(0);
      await expect(main.getByRole('textbox')).toHaveCount(0);
    }

    try {
      await test.step('подготовка: вишлист `accessOwner` с событием и 2 желаниями (W-2, EV-2, L-2, L-7)', async () => {
        await page.goto('/');
        const wishes = await createWishesViaApi(page, wishInputs);
        wishIds.push(...wishes.map((wish) => wish.id));
        const created = await createEventViaApi(page, event);
        eventIds.push(created.id);
        const wishlist = await createWishlistViaApi(page, wishlistTitle, created.id);
        wishlistIds.push(wishlist.id);
        wishlistId = wishlist.id;
        await addWishesViaApi(page, wishlist.id, wishIds);
      });

      await test.step('quickstart, шаг 7 (AC-5, FR-017, SC-001): «Выпустить ссылку» → «Скопировать ссылку» за ≤ 2 действия; после закрытия и обновления — «Ссылка активна» без ссылки', async () => {
        await page.goto(`/wishlists/${wishlistId}`);
        await expect(page.getByRole('heading', { level: 1, name: wishlistTitle })).toBeVisible();
        const access = page.getByRole('region', { name: t('wishlists.access.title') });
        await expect(
          access.getByText(t('wishlists.access.link.none'), { exact: true }),
        ).toBeVisible();

        // SC-001: действия считаются со страницы вишлиста.
        let actions = 0;
        await access
          .getByRole('button', { name: t('wishlists.access.link.issue'), exact: true })
          .click();
        actions += 1;
        link = await readSecretLink(page, t('wishlists.access.link.panelLink'));
        // ADR-009: токен — во фрагменте адреса `/s` приложения, не в пути и не в query.
        expect(describeSecretLink(link, baseURL)).toEqual({
          sameOrigin: true,
          pathname: '/s',
          hasQuery: false,
          hasTokenInFragment: true,
        });
        await access
          .getByRole('button', { name: t('wishlists.access.link.copy'), exact: true })
          .click();
        actions += 1;
        expect(actions, 'SC-001: действий до копирования ссылки').toBeLessThanOrEqual(2);
        await expect(
          access.getByText(t('wishlists.access.link.copied'), { exact: true }),
        ).toBeVisible();
        const clipboard = await page.evaluate<string>('navigator.clipboard.readText()');
        expect(clipboard === link.url).toBe(true);

        // FR-017: ссылка показана один раз — после закрытия панели и обновления её нет.
        await access
          .getByRole('button', { name: t('wishlists.access.link.close'), exact: true })
          .click();
        await expect(
          page.getByLabel(t('wishlists.access.link.panelLink'), { exact: true }),
        ).toHaveCount(0);
        await page.reload();
        await expect(
          access.getByText(t('wishlists.access.link.active'), { exact: true }),
        ).toBeVisible();
        await expect(
          access.getByRole('button', { name: t('wishlists.access.link.reissue'), exact: true }),
        ).toBeVisible();
        await expect(
          page.getByLabel(t('wishlists.access.link.panelLink'), { exact: true }),
        ).toHaveCount(0);
        const pageText = await page.getByRole('main').innerText();
        expect(pageText.includes(secretToken(link))).toBe(false);
      });

      await test.step('quickstart, шаги 8, 9 (AC-5, AC-15, FR-018, FR-023, FR-028): гость видит вишлист без навигации; токена нет в адресах запросов; ответ G-1 — `no-referrer`, `noindex`, `no-store`', async () => {
        const guestPage = await (await openContext()).newPage();
        countPublicRequests(guestPage);
        const leaks = watchTokenInRequestUrls(guestPage, link);
        const response = guestPage.waitForResponse(
          (candidate) => new URL(candidate.url()).pathname === PUBLIC_WISHLIST_PATH,
        );
        await openSecretLink(guestPage, link);
        const headers = (await response).headers();
        expect((await response).status()).toBe(200);
        expect({
          referrerPolicy: headers['referrer-policy'],
          robots: headers['x-robots-tag'],
          cacheControl: headers['cache-control'],
        }).toEqual({ referrerPolicy: 'no-referrer', robots: 'noindex', cacheControl: 'no-store' });

        await expectGuestView(guestPage, {
          owner: ownerText(accessOwner.displayName),
          event: `${event.title} · ${eventDateText(event.date, event.yearly)}`,
          price: formatGuestPrice(LOCALE, pricedWish.price ?? '', 'EUR'),
        });
        // Гость без сессии — подсказки «Открыть в приложении» нет (FR-026).
        await expect(
          guestPage.getByRole('link', { name: t('guest.openInApp'), exact: true }),
        ).toHaveCount(0);
        await guestPage.waitForLoadState('networkidle');
        expect(leaks(), 'запросов с токеном в адресе').toBe(0);
      });

      await test.step('quickstart, шаг 10 (AC-14, FR-026): участник семьи открывает ссылку — гостевой интерфейс и «Открыть в приложении» → «Открытые мне»', async () => {
        const memberPage = await (
          await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
        ).newPage();
        countPublicRequests(memberPage);
        const leaks = watchTokenInRequestUrls(memberPage, link);
        await openSecretLink(memberPage, link);
        await expectGuestView(memberPage, {
          owner: ownerText(accessOwner.displayName),
          event: `${event.title} · ${eventDateText(event.date, event.yearly)}`,
          price: formatGuestPrice(LOCALE, pricedWish.price ?? '', 'EUR'),
        });
        const openInApp = memberPage.getByRole('link', {
          name: t('guest.openInApp'),
          exact: true,
        });
        await expect(openInApp).toHaveAttribute('href', '/shared');
        expect(leaks(), 'запросов с токеном в адресе').toBe(0);
        await openInApp.click();
        await expect(memberPage).toHaveURL('/shared');
        await expect(
          memberPage.getByRole('heading', { level: 1, name: t('shared.list.title') }),
        ).toBeVisible();
        await expect(memberPage.getByRole('navigation', { name: t('nav.label') })).toBeVisible();
      });

      await test.step('quickstart, шаг 16 (FR-024, U2): `/s`, `/s#`, `/s#<укороченный токен>` — «Ссылка недействительна» без запроса G-1', async () => {
        const guestPage = await (await openContext()).newPage();
        let requests = 0;
        guestPage.on('request', (request) => {
          if (new URL(request.url()).pathname === PUBLIC_WISHLIST_PATH) requests += 1;
        });
        const origin = new URL(link.url).origin;
        const shortened: SecretLink = {
          url: `${origin}/s#${secretToken(link).slice(0, -1)}`,
        };
        for (const [label, target] of [
          ['/s', { url: `${origin}/s` }],
          ['/s#', { url: `${origin}/s#` }],
          ['/s#<укороченный токен>', shortened],
        ] as const) {
          await openSecretLink(guestPage, target);
          await expect(
            guestPage.getByRole('heading', { level: 1, name: t('guest.invalid.title') }),
            label,
          ).toBeVisible();
          await expect(guestPage.getByRole('main')).toContainText(t('guest.invalid.text'));
          await expect(guestPage.getByRole('main')).not.toContainText(wishlistTitle);
          await expect(guestPage.getByRole('navigation')).toHaveCount(0);
          await guestPage.waitForLoadState('networkidle');
          expect(requests, `запросов G-1 на ${label}`).toBe(0);
        }
      });

      await test.step('quickstart, шаг 19 (FR-031, N-UX-05): язык браузера `de` — интерфейс на английском, даты и цены по `de`', async () => {
        const guestPage = await (await openContext({ locale: 'de-DE' })).newPage();
        countPublicRequests(guestPage);
        await openSecretLink(guestPage, link);
        const en = (key: string) => translate('en', key);
        const [year, month, day] = event.date.split('-').map(Number) as [number, number, number];
        const deDate = new Intl.DateTimeFormat('de-DE', {
          timeZone: 'UTC',
          day: 'numeric',
          month: 'long',
        }).format(Date.UTC(year, month - 1, day));
        await expectGuestView(guestPage, {
          owner: en('shared.owner').replace('{{name}}', accessOwner.displayName),
          event: `${event.title} · ${deDate} · ${en('events.yearly')}`,
          price: formatGuestPrice('de-DE', pricedWish.price ?? '', 'EUR'),
        });
        await expect(guestPage.locator('html')).toHaveAttribute('lang', 'en');
      });

      expect(publicRequests, 'R-20: запросов G-1 за сценарий T051').toBeLessThanOrEqual(5);
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteEventsViaApi(page, eventIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});

// Вид «Ссылка недействительна» гостевой страницы (FR-024): данных вишлиста и навигации нет.
async function expectInvalidLink(target: Page, hidden: readonly string[]) {
  const main = target.getByRole('main');
  await expect(
    target.getByRole('heading', { level: 1, name: t('guest.invalid.title') }),
  ).toBeVisible();
  await expect(main).toContainText(t('guest.invalid.text'));
  for (const text of hidden) await expect(main).not.toContainText(text);
  await expect(listItems(target)).toHaveCount(0);
  await expect(target.getByRole('navigation')).toHaveCount(0);
}

// Получатель после отзыва доступа или удаления вишлиста (FR-006, FR-033): «Вишлист недоступен»
// на прежнем адресе, без перехода на `/login`; на «Открытые мне» вишлиста нет.
async function expectRecipientUnavailable(target: Page, wishlistId: string, hidden: string[]) {
  await target.goto(`/shared/${wishlistId}`);
  await expect(target).toHaveURL(`/shared/${wishlistId}`);
  const main = target.getByRole('main');
  await expect(main.getByRole('alert')).toHaveText(t('shared.view.unavailable'));
  await expect(main.getByRole('heading', { level: 1 })).toHaveCount(0);
  for (const text of hidden) await expect(main).not.toContainText(text);

  await target
    .getByRole('navigation', { name: t('nav.label') })
    .getByRole('link', { name: t('nav.shared') })
    .click();
  await expect(target).toHaveURL('/shared');
  await expect(
    target.getByRole('heading', { level: 1, name: t('shared.list.title') }),
  ).toBeVisible();
  for (const text of hidden) await expect(target.getByRole('main')).not.toContainText(text);
}

// Счётчик запросов G-1 по всем страницам сценария (R-20).
function publicRequestCounter() {
  let count = 0;
  return {
    watch(target: Page) {
      target.on('request', (request) => {
        if (new URL(request.url()).pathname === PUBLIC_WISHLIST_PATH) count += 1;
      });
    },
    count: () => count,
  };
}

test.describe('US4: отзыв доступа и ссылки', () => {
  // T056 · User Story 4 · quickstart.md, шаги 12–15 (AC-4, AC-6, AC-7; FR-006, FR-020, FR-021,
  // FR-024; US4 сценарий 6). Вишлист и желание `accessOwner` — через W-2, L-2, L-7; открытие
  // `parseMember1` — через L-12 (`shareWishlistViaApi`); ссылки — через UI блока «Доступ» (L-14,
  // L-15). Гость — контекст `openContext` без `storageState`; выход из общих сессий ЗАПРЕЩЁН.
  // Данные удаляются в `finally` (L-5).
  // Расход лимитов: 0 × E-1, 0 × E-10, 4 × G-1 (гость: прежняя ссылка до и после «Новая ссылка»,
  // новая ссылка до и после «Отозвать ссылку»; `/s#abc` G-1 не запрашивает — U2) из ≤ 5,
  // 2 × L-14 у `accessOwner` («Выпустить ссылку», «Новая ссылка» → подтвердить).
  test.use({
    storageState: SHARED_ACCESS_OWNER_STATE,
    permissions: CLIPBOARD_PERMISSIONS,
  });

  test('AC-4, AC-6, AC-7, FR-006, FR-020, FR-021: «Новая ссылка» заменяет прежнюю; «Отозвать доступ» — получатель видит «Вишлист недоступен»; повторное открытие — вишлист первым; «Отозвать ссылку» — гость видит «ссылка недействительна»', async ({
    page,
    openContext,
  }) => {
    const { parseMember1 } = readSharedFamily();
    const run = uniqueSuffix();
    const wishlistTitle = `Отзыв доступа ${run}`;
    const wishTitle = `Подарок для отзыва ${run}`;

    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    let wishlistId = '';
    let firstLink: SecretLink = { url: '' };
    let secondLink: SecretLink = { url: '' };
    const publicRequests = publicRequestCounter();

    const access = page.getByRole('region', { name: t('wishlists.access.title') });
    const linkButton = (key: string) =>
      access.getByRole('button', { name: t(`wishlists.access.link.${key}`), exact: true });
    const recipientRow = () =>
      access.getByRole('listitem').filter({
        has: page.getByRole('button', { name: t('wishlists.access.revoke'), exact: true }),
        hasText: parseMember1.displayName,
      });

    // Гость: одна страница на сценарий; ссылка открывается полной загрузкой.
    const guestPage = await (await openContext()).newPage();
    publicRequests.watch(guestPage);
    const leaks: (() => number)[] = [];

    async function expectGuestWishlist() {
      await expect(guestPage.getByRole('heading', { level: 1, name: wishlistTitle })).toBeVisible();
      await expect(listItems(guestPage)).toHaveCount(1);
      await expect(listItems(guestPage).first()).toContainText(wishTitle);
    }

    try {
      await test.step('подготовка: вишлист `accessOwner` с желанием открыт `parseMember1` (W-2, L-2, L-7, L-12)', async () => {
        await page.goto('/');
        const wishes = await createWishesViaApi(page, [{ title: wishTitle }]);
        wishIds.push(...wishes.map((wish) => wish.id));
        const wishlist = await createWishlistViaApi(page, wishlistTitle);
        wishlistIds.push(wishlist.id);
        wishlistId = wishlist.id;
        await addWishesViaApi(page, wishlist.id, wishIds);
        await shareWishlistViaApi(page, wishlist.id, [
          await familyProfileIdViaApi(page, parseMember1.displayName),
        ]);
      });

      await test.step('quickstart, шаг 12 (AC-7, FR-020): «Новая ссылка» → «Отмена» — ссылка прежняя и работает у гостя', async () => {
        await page.goto(`/wishlists/${wishlistId}`);
        await expect(page.getByRole('heading', { level: 1, name: wishlistTitle })).toBeVisible();
        await linkButton('issue').click();
        firstLink = await readSecretLink(page, t('wishlists.access.link.panelLink'));
        leaks.push(watchTokenInRequestUrls(guestPage, firstLink));
        await linkButton('close').click();
        await expect(
          access.getByText(t('wishlists.access.link.active'), { exact: true }),
        ).toBeVisible();

        await linkButton('reissue').click();
        const dialog = page.getByRole('alertdialog', {
          name: t('wishlists.access.link.reissueConfirmTitle'),
        });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(t('wishlists.access.link.reissueConfirmText'));
        await dialog
          .getByRole('button', { name: t('wishlists.access.link.reissueCancel'), exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await expect(linkButton('reissue')).toBeFocused();
        // Отмена не выпускает ссылку: панели нет, ссылка активна.
        await expect(
          page.getByLabel(t('wishlists.access.link.panelLink'), { exact: true }),
        ).toHaveCount(0);
        await expect(
          access.getByText(t('wishlists.access.link.active'), { exact: true }),
        ).toBeVisible();

        await openSecretLink(guestPage, firstLink);
        await expectGuestWishlist();
      });

      await test.step('quickstart, шаг 12 (AC-7, FR-020): «Новая ссылка» → подтвердить — прежняя ссылка «недействительна», новая работает', async () => {
        await linkButton('reissue').click();
        const dialog = page.getByRole('alertdialog', {
          name: t('wishlists.access.link.reissueConfirmTitle'),
        });
        await dialog
          .getByRole('button', { name: t('wishlists.access.link.reissueConfirm'), exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        secondLink = await readSecretLink(page, t('wishlists.access.link.panelLink'));
        leaks.push(watchTokenInRequestUrls(guestPage, secondLink));
        expect(secondLink.url === firstLink.url, 'новая ссылка совпадает с прежней').toBe(false);
        await linkButton('close').click();
        await expect(
          access.getByText(t('wishlists.access.link.active'), { exact: true }),
        ).toBeVisible();

        await openSecretLink(guestPage, firstLink);
        await expectInvalidLink(guestPage, [wishlistTitle, wishTitle]);

        await openSecretLink(guestPage, secondLink);
        await expectGuestWishlist();
      });

      const recipientPage = await (
        await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
      ).newPage();

      await test.step('quickstart, шаг 13 (AC-4, FR-006, N-UX-01): «Отозвать доступ» у `parseMember1` без подтверждения — получатель видит «Вишлист недоступен» без повторного входа, на «Открытые мне» вишлиста нет', async () => {
        await recipientPage.goto(`/shared/${wishlistId}`);
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: wishlistTitle }),
        ).toBeVisible();

        await expect(recipientRow()).toHaveCount(1);
        // Строка получателя с кнопкой — от 360 px (T055): подпись не сжата и не наезжает на имя.
        const viewport = page.viewportSize();
        await page.setViewportSize({ width: 360, height: 800 });
        await expectRowButtonFits(
          recipientRow(),
          recipientRow().getByText(parseMember1.displayName, { exact: true }),
          t('wishlists.access.revoke'),
        );
        if (viewport) await page.setViewportSize(viewport);

        await recipientRow()
          .getByRole('button', { name: t('wishlists.access.revoke'), exact: true })
          .click();
        // Без диалога подтверждения (Clarifications).
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        await expect(recipientRow()).toHaveCount(0);
        await expect(
          access.getByText(t('wishlists.access.noRecipients'), { exact: true }),
        ).toBeVisible();
        // Отозванный получатель снова среди кандидатов.
        await expect(
          access.getByRole('checkbox', { name: parseMember1.displayName, exact: true }),
        ).toBeVisible();

        await expectRecipientUnavailable(recipientPage, wishlistId, [wishlistTitle, wishTitle]);
      });

      await test.step('quickstart, шаг 14 (US4 сценарий 6, Clarifications): повторное открытие — вишлист первым на «Открытые мне» `parseMember1`', async () => {
        const checkbox = access.getByRole('checkbox', {
          name: parseMember1.displayName,
          exact: true,
        });
        // P-13: флажок с асинхронным состоянием — `click()` и ожидание отметки.
        await checkbox.click();
        await expect(checkbox).toBeChecked();
        await access.getByRole('button', { name: t('wishlists.access.open'), exact: true }).click();
        await expect(recipientRow()).toHaveCount(1);

        await recipientPage.reload();
        await expect(recipientPage).toHaveURL('/shared');
        const rows = listItems(recipientPage);
        await expect(rows.first()).toBeVisible();
        await expect(
          rows.first().getByRole('link', { name: wishlistTitle, exact: true }),
        ).toBeVisible();
        await expect(rowOf(recipientPage, wishlistTitle)).toHaveCount(1);
      });

      await test.step('quickstart, шаг 15 (AC-6, FR-021, FR-024): «Отозвать ссылку» → подтвердить — гость видит «Ссылка недействительна», вид как у `/s#abc`; получатель доступ не теряет', async () => {
        await linkButton('revoke').click();
        const dialog = page.getByRole('alertdialog', {
          name: t('wishlists.access.link.revokeConfirmTitle'),
        });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(t('wishlists.access.link.revokeConfirmText'));
        await dialog
          .getByRole('button', { name: t('wishlists.access.link.revokeConfirm'), exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await expect(
          access.getByText(t('wishlists.access.link.none'), { exact: true }),
        ).toBeVisible();
        await expect(linkButton('issue')).toBeVisible();
        await expect(linkButton('reissue')).toHaveCount(0);
        await expect(linkButton('revoke')).toHaveCount(0);

        await openSecretLink(guestPage, secondLink);
        await expectInvalidLink(guestPage, [wishlistTitle, wishTitle]);
        const revokedView = await guestPage.getByRole('main').innerText();

        // `/s#abc` — не токен по формату: G-1 не запрашивается (U2).
        const before = publicRequests.count();
        await openSecretLink(guestPage, { url: `${new URL(secondLink.url).origin}/s#abc` });
        await expectInvalidLink(guestPage, [wishlistTitle, wishTitle]);
        expect(await guestPage.getByRole('main').innerText()).toBe(revokedView);
        await guestPage.waitForLoadState('networkidle');
        expect(publicRequests.count() - before, 'запросов G-1 на `/s#abc`').toBe(0);

        // Отзыв ссылки не трогает получателей (FR-021).
        await recipientPage.goto(`/shared/${wishlistId}`);
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: wishlistTitle }),
        ).toBeVisible();
      });

      for (const leak of leaks) expect(leak(), 'запросов с токеном в адресе').toBe(0);
      expect(publicRequests.count(), 'R-20: запросов G-1 за сценарий T056').toBeLessThanOrEqual(5);
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});

test.describe('US5: изменения вишлиста видны получателям и гостю', () => {
  // T058 · User Story 5 · quickstart.md, шаги 11 и 20 (AC-10, AC-11; FR-032, FR-033). Вишлист
  // и 4 желания `accessOwner` — через W-2, L-2, L-7; открытие `parseMember1` — через L-12
  // (`shareWishlistViaApi`); ссылка — через UI блока «Доступ» (L-14). Изменения — через UI F2, F4:
  // «Исключить», изменение желания, удаление желания из пула, изменение названия, удаление
  // вишлиста. Гость — контекст `openContext` без `storageState`; выход из общих сессий ЗАПРЕЩЁН.
  // Данные удаляются в `finally` (L-5): вишлист удаляет сам сценарий, `404` допустим.
  // Расход лимитов: 0 × E-1, 0 × E-10, 3 × G-1 (гость: до изменений, после изменений, после
  // удаления вишлиста) из ≤ 3, 1 × L-14 у `accessOwner`.
  test.use({
    storageState: SHARED_ACCESS_OWNER_STATE,
    permissions: CLIPBOARD_PERMISSIONS,
  });

  test('AC-10, AC-11, FR-032, FR-033: получатель и гость после обновления видят текущий состав и новое название; после удаления вишлиста — «Вишлист недоступен» и «ссылка недействительна»', async ({
    page,
    openContext,
  }) => {
    const { parseMember1 } = readSharedFamily();
    const run = uniqueSuffix();
    const wishlistTitle = `Меняющийся вишлист ${run}`;
    const renamedWishlist = `Переименованный вишлист ${run}`;
    const kept = { title: `Неизменное желание ${run}` };
    const excluded = { title: `Исключаемое желание ${run}` };
    const renamed = { title: `Желание до правки ${run}` };
    const renamedTitle = `Желание после правки ${run}`;
    const removed = { title: `Удаляемое из пула ${run}` };
    // L-7: желания одного запроса встают в порядке пула — созданное последним первым (F4 AC-2).
    const wishInputs: WishRequest[] = [kept, excluded, renamed, removed];
    const initialOrder = [removed.title, renamed.title, excluded.title, kept.title];
    const finalOrder = [renamedTitle, kept.title];
    const goneTexts = [wishlistTitle, excluded.title, renamed.title, removed.title];

    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    const ids = new Map<string, string>();
    let wishlistId = '';
    let link: SecretLink = { url: '' };
    const publicRequests = publicRequestCounter();

    async function expectWishes(target: Page, title: string, order: readonly string[]) {
      await expect(target.getByRole('heading', { level: 1, name: title })).toBeVisible();
      const rows = listItems(target);
      await expect(rows).toHaveCount(order.length);
      for (const [index, wishTitle] of order.entries()) {
        await expect(rows.nth(index)).toContainText(wishTitle);
      }
    }

    try {
      await test.step('подготовка: вишлист `accessOwner` с 4 желаниями открыт `parseMember1` (W-2, L-2, L-7, L-12)', async () => {
        await page.goto('/');
        const wishes = await createWishesViaApi(page, wishInputs);
        for (const wish of wishes) ids.set(wish.title, wish.id);
        wishIds.push(...wishes.map((wish) => wish.id));
        const wishlist = await createWishlistViaApi(page, wishlistTitle);
        wishlistIds.push(wishlist.id);
        wishlistId = wishlist.id;
        await addWishesViaApi(page, wishlist.id, wishIds);
        await shareWishlistViaApi(page, wishlist.id, [
          await familyProfileIdViaApi(page, parseMember1.displayName),
        ]);

        await page.goto(`/wishlists/${wishlistId}`);
        const access = page.getByRole('region', { name: t('wishlists.access.title') });
        await access
          .getByRole('button', { name: t('wishlists.access.link.issue'), exact: true })
          .click();
        link = await readSecretLink(page, t('wishlists.access.link.panelLink'));
        await access
          .getByRole('button', { name: t('wishlists.access.link.close'), exact: true })
          .click();
      });

      const recipientPage = await (
        await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
      ).newPage();
      const guestPage = await (await openContext()).newPage();
      publicRequests.watch(guestPage);
      const leaks = watchTokenInRequestUrls(guestPage, link);

      await test.step('до изменений: получатель и гость видят 4 желания в порядке вишлиста', async () => {
        await recipientPage.goto(`/shared/${wishlistId}`);
        await expectWishes(recipientPage, wishlistTitle, initialOrder);
        await openSecretLink(guestPage, link);
        await expectWishes(guestPage, wishlistTitle, initialOrder);
      });

      await test.step('quickstart, шаг 11 (AC-10, FR-032): владелец исключает желание, меняет название другого, удаляет третье из пула, переименовывает вишлист', async () => {
        await page.goto(`/wishlists/${wishlistId}`);
        await wishlistWishItems(page)
          .filter({ has: page.getByRole('link', { name: excluded.title, exact: true }) })
          .getByRole('button', { name: t('wishlists.view.removeWish'), exact: true })
          .click();
        await expect(
          page.getByRole('main').getByRole('link', { name: excluded.title, exact: true }),
        ).toHaveCount(0);

        const renamedId = ids.get(renamed.title) ?? '';
        await page.goto(`/wishes/${renamedId}/edit`);
        const title = page.getByLabel(t('wishes.form.title'), { exact: true });
        await expect(title).toHaveValue(renamed.title);
        await title.fill(renamedTitle);
        await page.getByRole('button', { name: t('wishes.form.save') }).click();
        await expect(page).toHaveURL(`/wishes/${renamedId}`);
        await expect(page.getByRole('heading', { level: 1, name: renamedTitle })).toBeVisible();

        await page.goto(`/wishes/${ids.get(removed.title) ?? ''}`);
        await page
          .getByRole('main')
          .getByRole('button', { name: t('wishes.view.delete'), exact: true })
          .click();
        await page
          .getByRole('alertdialog', { name: t('wishes.delete.confirmTitle') })
          .getByRole('button', { name: t('wishes.delete.confirm'), exact: true })
          .click();
        await expect(page).toHaveURL('/wishes');

        await page.goto(`/wishlists/${wishlistId}/edit`);
        const field = page.getByLabel(t('wishlists.form.title'), { exact: true });
        await expect(field).toHaveValue(wishlistTitle);
        await field.fill(renamedWishlist);
        await page.getByRole('button', { name: t('wishlists.form.save') }).click();
        await expect(page).toHaveURL(`/wishlists/${wishlistId}`);
        await expect(page.getByRole('heading', { level: 1, name: renamedWishlist })).toBeVisible();
      });

      await test.step('quickstart, шаг 11 (AC-10, FR-032): получатель и гость после обновления видят текущий состав и новое название', async () => {
        await recipientPage.reload();
        await expectWishes(recipientPage, renamedWishlist, finalOrder);
        for (const text of goneTexts) {
          await expect(recipientPage.getByRole('main')).not.toContainText(text);
        }
        await recipientPage
          .getByRole('navigation', { name: t('nav.label') })
          .getByRole('link', { name: t('nav.shared') })
          .click();
        await expect(recipientPage).toHaveURL('/shared');
        await expect(rowOf(recipientPage, renamedWishlist)).toHaveCount(1);
        await expect(recipientPage.getByRole('main')).not.toContainText(wishlistTitle);

        await openSecretLink(guestPage, link);
        await expectWishes(guestPage, renamedWishlist, finalOrder);
        for (const text of goneTexts) {
          await expect(guestPage.getByRole('main')).not.toContainText(text);
        }
      });

      await test.step('quickstart, шаг 20 (AC-11, FR-033): удаление вишлиста с подтверждением — получатель «Вишлист недоступен», гость «Ссылка недействительна»', async () => {
        await page
          .getByRole('main')
          .getByRole('button', { name: t('wishlists.view.delete'), exact: true })
          .click();
        await page
          .getByRole('alertdialog', { name: t('wishlists.delete.confirmTitle') })
          .getByRole('button', { name: t('wishlists.delete.confirm'), exact: true })
          .click();
        await expect(page).toHaveURL('/wishlists');
        await expect(page.getByRole('main')).not.toContainText(renamedWishlist);

        await expectRecipientUnavailable(recipientPage, wishlistId, [
          renamedWishlist,
          renamedTitle,
          kept.title,
        ]);

        await openSecretLink(guestPage, link);
        await expectInvalidLink(guestPage, [renamedWishlist, renamedTitle, kept.title]);
      });

      expect(leaks(), 'запросов с токеном в адресе').toBe(0);
      expect(publicRequests.count(), 'R-20: запросов G-1 за сценарий T058').toBeLessThanOrEqual(3);
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});

// Символы FR-043, которые подставляет сценарий US6: U+202E, U+200B, U+FEFF.
const INVISIBLE_SAMPLE = ['\u202E', '\u200B', '\uFEFF'] as const;

// Текст элемента как есть: `toHaveText` и `toContainText` Playwright удаляют U+200B и обрезают
// U+FEFF по краям, поэтому для FR-043 сравнивается `textContent`.
async function rawText(locator: Locator): Promise<string> {
  return locator.evaluate(
    (element) => (element as unknown as { textContent: string | null }).textContent ?? '',
  );
}

function expectNoInvisible(text: string, label: string) {
  for (const char of INVISIBLE_SAMPLE) {
    expect(
      text.includes(char),
      `${label}: U+${char.codePointAt(0)?.toString(16).toUpperCase() ?? ''}`,
    ).toBe(false);
  }
}

test.describe('US6: невидимые символы в названиях и именах', () => {
  // T063 · User Story 6 · quickstart.md, шаги 17 и 18 (AC-18; FR-043, FR-044). Желания
  // `accessOwner` — через W-2 (сервер удаляет символы FR-043 схемой контракта), вишлист — L-2, L-7,
  // открытие `parseMember1` — L-12 (`shareWishlistViaApi`); имя — через UI `/settings` (E-3).
  // Имя `accessOwner` меняет только этот сценарий: файл идёт в одном воркере, a11y и mobile имя
  // владельца не проверяют. Исходное имя восстанавливается в `finally` через E-3; данные
  // удаляются там же (L-5, W-5).
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × G-1, 0 × L-14.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('AC-18, FR-043, FR-044: название и магазин желания без U+202E, U+200B, U+FEFF, эмодзи 👨‍👩‍👧 без изменений; имя «U+202E Анна» — «Анна» на «Открытые мне» получателя', async ({
    page,
    openContext,
  }) => {
    const { accessOwner, parseMember1 } = readSharedFamily();
    const run = uniqueSuffix();
    const wishlistTitle = `Невидимые символы ${run}`;
    // Символы — внутри строки: обрезка пробелов по краям их не убирает (U+FEFF — пробел для `trim`).
    const dirty = {
      title: `А\u202EБ\u200BВ ${run}`,
      store: `Мага\uFEFFзин ${run}`,
    };
    const clean = { title: `АБВ ${run}`, store: `Магазин ${run}` };
    // U+200D внутри эмодзи — не из набора FR-043 (FR-044).
    const emojiTitle = `Семья 👨‍👩‍👧 ${run}`;
    const dirtyName = '\u202EАнна';
    const cleanName = 'Анна';

    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    let cleanWishId = '';
    let emojiWishId = '';
    let wishlistId = '';
    let renamed = false;

    try {
      await test.step('quickstart, шаг 17 (AC-18, FR-043, FR-044): желание «А U+202E Б U+200B В» с магазином с U+FEFF и желание с 👨‍👩‍👧 (W-2)', async () => {
        await page.goto('/');
        const [first, second] = await createWishesViaApi(page, [
          {
            title: dirty.title,
            url: `https://shop.example.test/invisible?run=${run}`,
            store: dirty.store,
            parseStatus: 'success',
          },
          { title: emojiTitle },
        ]);
        if (!first || !second) throw new Error('W-2 не вернул желания');
        wishIds.push(first.id, second.id);
        cleanWishId = first.id;
        emojiWishId = second.id;
        // Ответ W-2 — уже очищенное название.
        expect(first.title === clean.title, 'название в ответе W-2 — `АБВ …`').toBe(true);
        expect(second.title === emojiTitle, 'эмодзи в ответе W-2 без изменений').toBe(true);
      });

      await test.step('quickstart, шаг 17 (AC-18, FR-043): страница желания — название `АБВ`, магазин без U+FEFF', async () => {
        await page.goto(`/wishes/${cleanWishId}`);
        const heading = page.getByRole('main').getByRole('heading', { level: 1 });
        await expect(heading).toBeVisible();
        await expect.poll(() => rawText(heading), 'название на странице желания').toBe(clean.title);
        await expect(page.getByRole('main')).toContainText(t('wishes.view.store'));
        const mainText = await rawText(page.getByRole('main'));
        expect(mainText.includes(clean.store), 'магазин `Магазин …` на странице').toBe(true);
        expectNoInvisible(mainText, 'страница желания');
      });

      await test.step('quickstart, шаг 17 (FR-044): страница желания с 👨‍👩‍👧 — название без изменений', async () => {
        await page.goto(`/wishes/${emojiWishId}`);
        const heading = page.getByRole('main').getByRole('heading', { level: 1 });
        await expect(heading).toBeVisible();
        await expect
          .poll(() => rawText(heading), 'эмодзи с U+200D на странице желания')
          .toBe(emojiTitle);
      });

      await test.step('подготовка: вишлист с обоими желаниями открыт `parseMember1` (L-2, L-7, L-12)', async () => {
        const wishlist = await createWishlistViaApi(page, wishlistTitle);
        wishlistIds.push(wishlist.id);
        wishlistId = wishlist.id;
        await addWishesViaApi(page, wishlist.id, wishIds);
        await shareWishlistViaApi(page, wishlist.id, [
          await familyProfileIdViaApi(page, parseMember1.displayName),
        ]);
      });

      await test.step('quickstart, шаг 18 (FR-043): `accessOwner` в `/settings` меняет имя на «U+202E Анна» — сохраняется `Анна`', async () => {
        await page.goto('/settings');
        await expect(
          page.getByRole('heading', { level: 1, name: t('settings.title') }),
        ).toBeVisible();
        const field = page.getByLabel(t('settings.displayName'), { exact: true });
        await expect(field).toHaveValue(accessOwner.displayName);
        await field.fill(dirtyName);
        const saved = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/me' &&
            response.request().method() === 'PATCH',
        );
        await page.getByRole('button', { name: t('settings.save'), exact: true }).click();
        renamed = true;
        const response = await saved;
        expect(response.status()).toBe(200);
        const body = (await response.json()) as { profile: { displayName: string } };
        expect(body.profile.displayName === cleanName, 'имя в ответе E-3 — `Анна`').toBe(true);
        await expect(page.getByText(t('settings.saved'), { exact: true })).toBeVisible();
        await expect.poll(() => field.inputValue(), 'имя в поле после сохранения').toBe(cleanName);
      });

      await test.step('quickstart, шаг 18 (FR-043): «Открытые мне» `parseMember1` — имя владельца `Анна`; вишлист — названия без символов FR-043, эмодзи без изменений', async () => {
        const recipientPage = await (
          await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
        ).newPage();
        await recipientPage.goto('/shared');
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: t('shared.list.title') }),
        ).toBeVisible();
        const row = rowOf(recipientPage, wishlistTitle);
        await expect(row).toHaveCount(1);
        await expect(row).toContainText(ownerText(cleanName));
        const rowText = await rawText(row);
        expect(rowText.includes(ownerText(cleanName)), 'подпись «Владелец: Анна»').toBe(true);
        expectNoInvisible(rowText, 'строка «Открытые мне»');

        await row.getByRole('link', { name: wishlistTitle, exact: true }).click();
        await expect(recipientPage).toHaveURL(`/shared/${wishlistId}`);
        const main = recipientPage.getByRole('main');
        await expect(listItems(recipientPage)).toHaveCount(2);
        await expect(main).toContainText(ownerText(cleanName));
        const mainText = await rawText(main);
        expect(mainText.includes(ownerText(cleanName)), 'подпись «Владелец: Анна»').toBe(true);
        expect(mainText.includes(clean.title), 'название `АБВ …`').toBe(true);
        expect(mainText.includes(clean.store), 'магазин `Магазин …`').toBe(true);
        expect(mainText.includes(emojiTitle), 'эмодзи без изменений').toBe(true);
        expectNoInvisible(mainText, 'открытый вишлист');
      });
    } finally {
      try {
        // Исходное имя — E-3 из контекста страницы (cookie сессии и `Origin` приложения).
        if (renamed) {
          const status = await page.evaluate(async (displayName) => {
            const response = await fetch('/api/me', {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ displayName }),
            });
            return response.status;
          }, accessOwner.displayName);
          expect(status, 'ответ E-3 `PATCH /api/me`: исходное имя `accessOwner`').toBe(200);
        }
      } finally {
        await deleteWishlistsViaApi(page, wishlistIds);
        await deleteWishesViaApi(page, wishIds);
      }
    }
  });
});
