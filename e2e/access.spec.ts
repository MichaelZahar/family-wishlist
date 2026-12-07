import type { Locator, Page } from '@playwright/test';

import { expect, expectLoginPage, LOCALE, t, test, uniqueSuffix } from './support/app.ts';
import { LINK_PAGE_IMAGE_ORIGIN, routeLinkImages } from './support/link-pages.ts';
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

        // FR-015: действий изменения нет — только кнопки описания и ссылки желаний.
        const buttons = main.getByRole('button');
        await expect(buttons).toHaveCount(wishInputs.length);
        await expect(
          main.getByRole('button', { name: t('shared.wish.hideDescription'), exact: true }),
        ).toHaveCount(wishInputs.length);
        const links = main.getByRole('link');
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
