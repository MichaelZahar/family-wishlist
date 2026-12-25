import type { Locator, Page } from '@playwright/test';

import { expect, expectRowButtonFits, t, test, uniqueSuffix } from './support/app.ts';
import { LINK_PAGE_IMAGE_ORIGIN, routeLinkImages } from './support/link-pages.ts';
import { cancelLabel, cancelOwnReservationsViaApi, reserveLabel } from './support/reservations.ts';
import {
  readSharedFamily,
  SHARED_ACCESS_OWNER_STATE,
  SHARED_PARSE_MEMBER_1_STATE,
  SHARED_PARSE_MEMBER_2_STATE,
} from './support/shared-family.ts';
import {
  createWishesViaApi,
  createWishViaApi,
  deleteWishesViaApi,
  type WishRequest,
} from './support/wishes.ts';
import {
  addWishesViaApi,
  createWishlistViaApi,
  deleteWishlistsViaApi,
  familyProfileIdViaApi,
  listItems,
  shareWishlistViaApi,
} from './support/wishlists.ts';

// F6 · Бронирование (specs/010-reservations). Роли общей семьи (research.md, R-16): владелец —
// `accessOwner`, получатели — `parseMember1` и `parseMember2`; вишлисты — без события, чтобы не
// менять счётчик `reminders.spec.ts`. Проект `reservations` идёт после `access` и `children`.
// Каждый сценарий отменяет свои брони и удаляет вишлисты и желания. Выход из общих сессий ЗАПРЕЩЁН.
//
// Подпись «Вы забронировали» есть и в строке, и в `role="status"` страницы: состояние ищется
// внутри строки.

function rowOf(page: Page, title: string): Locator {
  return listItems(page).filter({ hasText: title });
}

async function openShared(page: Page, wishlistId: string, title: string) {
  await page.goto(`/shared/${wishlistId}`);
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
}

function stateText(row: Locator, key: 'reservations.mine' | 'reservations.taken'): Locator {
  return row.getByText(t(key), { exact: true });
}

async function expectFree(row: Locator, title: string) {
  await expect(row.getByRole('button', { name: reserveLabel(title), exact: true })).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(1);
  await expect(stateText(row, 'reservations.mine')).toHaveCount(0);
  await expect(stateText(row, 'reservations.taken')).toHaveCount(0);
}

async function expectMine(row: Locator, title: string) {
  await expect(stateText(row, 'reservations.mine')).toBeVisible();
  await expect(row.getByRole('button', { name: cancelLabel(title), exact: true })).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(1);
  await expect(stateText(row, 'reservations.taken')).toHaveCount(0);
}

async function expectTaken(row: Locator) {
  await expect(stateText(row, 'reservations.taken')).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(0);
  await expect(stateText(row, 'reservations.mine')).toHaveCount(0);
}

test.describe('US1: бронь получателя и «занято»', () => {
  // T033 · User Story 1 (SC-001; FR-004…FR-008; AC-1, AC-2). Одно желание — в двух вишлистах:
  // первый открыт `parseMember1`, второй — `parseMember2`. Желания, вишлисты и доступ — через W-2,
  // L-2, L-7, L-12; брони — через UI.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1…G-5, 0 × L-14, 0 × W-6, 0 × RM-2; у SH-3,
  // RS-1, RS-3 лимита нет.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('AC-1, AC-2, FR-004…FR-008, SC-001: бронь за 1 действие; в другом вишлисте — «Занято» без имени; отказ на устаревшем экране; отмена с подтверждением освобождает', async ({
    page,
    openContext,
  }) => {
    const { parseMember1, parseMember2 } = readSharedFamily();
    const run = uniqueSuffix();
    const wishTitle = `Книга ${run}`;
    const otherTitle = `Плед ${run}`;
    const firstTitle = `Первый вишлист ${run}`;
    const secondTitle = `Второй вишлист ${run}`;
    const wishIds: string[] = [];
    const wishlistIds: string[] = [];

    const page1 = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
    ).newPage();
    const page2 = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })
    ).newPage();
    await Promise.all([page.goto('/'), page1.goto('/'), page2.goto('/')]);
    const row1 = rowOf(page1, wishTitle);
    const row2 = rowOf(page2, wishTitle);
    let firstId = '';
    let secondId = '';

    try {
      await test.step('подготовка: желание в двух вишлистах с разными получателями', async () => {
        const wishes = await createWishesViaApi(page, [
          { title: otherTitle },
          { title: wishTitle },
        ]);
        wishIds.push(...wishes.map((wish) => wish.id));
        for (const [title, recipient] of [
          [firstTitle, parseMember1],
          [secondTitle, parseMember2],
        ] as const) {
          const wishlist = await createWishlistViaApi(page, title);
          wishlistIds.push(wishlist.id);
          await addWishesViaApi(page, wishlist.id, wishIds);
          await shareWishlistViaApi(page, wishlist.id, [
            await familyProfileIdViaApi(page, recipient.displayName),
          ]);
        }
        [firstId = '', secondId = ''] = wishlistIds;
      });

      await test.step('FR-005: до брони желание свободно в обоих вишлистах', async () => {
        await openShared(page1, firstId, firstTitle);
        await openShared(page2, secondId, secondTitle);
        await expectFree(row1, wishTitle);
        await expectFree(row2, wishTitle);
        await expectRowButtonFits(
          row1,
          row1.getByText(wishTitle, { exact: true }),
          t('reservations.reserve'),
          reserveLabel(wishTitle),
        );
      });

      await test.step('US1.1, AC-1, FR-006, FR-007, SC-001: `parseMember1` бронирует за 1 действие, без подтверждения', async () => {
        // Единственное действие на открытом вишлисте.
        await row1.getByRole('button', { name: reserveLabel(wishTitle), exact: true }).click();
        await expectMine(row1, wishTitle);
        await expect(page1.getByRole('main').getByRole('status')).toHaveText(
          t('reservations.mine'),
        );
        await expect(page1.getByRole('alertdialog')).toHaveCount(0);
        await expectFree(rowOf(page1, otherTitle), otherTitle);
        await expectRowButtonFits(
          row1,
          stateText(row1, 'reservations.mine'),
          t('reservations.cancel'),
          cancelLabel(wishTitle),
        );
      });

      await test.step('US1.2, AC-2, FR-004: устаревший экран `parseMember2` — отказ «уже занято» в строке, состояние перечитано', async () => {
        // Экран открыт до брони: кнопка ещё есть.
        await row2.getByRole('button', { name: reserveLabel(wishTitle), exact: true }).click();
        await expect(row2.getByRole('alert')).toHaveText(t('errors.wishAlreadyReserved'));
        await expectTaken(row2);
        await expect(page2.getByRole('main')).not.toContainText(parseMember1.displayName);
      });

      await test.step('US1.1, AC-1, FR-005: после перезагрузки у `parseMember2` — «Занято» без имени и действий, другое желание свободно', async () => {
        const answer = page2.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === `/api/shared-wishlists/${secondId}/reservations`,
        );
        await openShared(page2, secondId, secondTitle);
        // Имени нет и в ответе SH-3, не только на экране.
        expect(await (await answer).json()).toEqual({
          reservations: [{ wishId: wishIds[1], state: 'taken' }],
        });
        await expectTaken(row2);
        await expectFree(rowOf(page2, otherTitle), otherTitle);
        await expect(page2.getByRole('main')).not.toContainText(parseMember1.displayName);
      });

      await test.step('US1.4, FR-007: отказ от подтверждения бронь не меняет', async () => {
        await row1.getByRole('button', { name: cancelLabel(wishTitle), exact: true }).click();
        const dialog = page1.getByRole('alertdialog', { name: t('reservations.confirm.title') });
        await expect(dialog).toContainText(wishTitle);
        await dialog
          .getByRole('button', { name: t('reservations.confirm.back'), exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await openShared(page1, firstId, firstTitle);
        await expectMine(row1, wishTitle);
      });

      await test.step('US1.3, FR-007, FR-008: отмена с подтверждением освобождает желание у обоих', async () => {
        await row1.getByRole('button', { name: cancelLabel(wishTitle), exact: true }).click();
        await page1
          .getByRole('alertdialog', { name: t('reservations.confirm.title') })
          .getByRole('button', { name: t('reservations.confirm.submit'), exact: true })
          .click();
        await expectFree(row1, wishTitle);
        await expect(page1.getByRole('main').getByRole('status')).toHaveText(
          t('reservations.cancelled'),
        );
        await openShared(page2, secondId, secondTitle);
        await expectFree(row2, wishTitle);
      });

      await test.step('US1.3: `parseMember2` бронирует освобождённое желание — у `parseMember1` «Занято»', async () => {
        await row2.getByRole('button', { name: reserveLabel(wishTitle), exact: true }).click();
        await expectMine(row2, wishTitle);
        await openShared(page1, firstId, firstTitle);
        await expectTaken(row1);
        await expect(page1.getByRole('main')).not.toContainText(parseMember2.displayName);
      });
    } finally {
      if (firstId) await cancelOwnReservationsViaApi(page1, firstId);
      if (secondId) await cancelOwnReservationsViaApi(page2, secondId);
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});

test.describe('US2: владелец о брони не узнаёт', () => {
  // T042 · User Story 2 (US2.1, US2.6; FR-012, FR-016; AC-5, AC-17). Два одинаковых желания
  // с картинками, одно бронирует `parseMember1` через UI.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1…G-5, 0 × L-14, 0 × W-6, 0 × RM-2.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  // Ключи броней во всех ответах контракта F6 («Типы»): `reservation…`, `reserver…`, `reserved…`,
  // `guestName`, `state`, а также возможные имена того же (`giver`, `taken`).
  const RESERVATION_KEY = /reserv|guest|giver|taken|^state$/i;

  function keysOf(value: unknown): string[] {
    if (Array.isArray(value)) return value.flatMap(keysOf);
    if (typeof value !== 'object' || value === null) return [];
    return Object.entries(value).flatMap(([key, nested]) => [key, ...keysOf(nested)]);
  }

  // Ответы `/api/*` страницы владельца: путь и тело.
  function recordApi(page: Page) {
    const answers: Promise<{ path: string; status: number; body: string }>[] = [];
    page.on('response', (response) => {
      const { pathname } = new URL(response.url());
      if (!pathname.startsWith('/api/')) return;
      answers.push(
        response.text().then((body) => ({ path: pathname, status: response.status(), body })),
      );
    });
    // Ответы с прошлого вызова; `expected` — пути, без которых проверка была бы пустой.
    return async (...expected: string[]) => {
      await expect
        .poll(async () => {
          const paths = (await Promise.all(answers)).map(({ path }) => path);
          return expected.filter((path) => !paths.includes(path));
        }, 'ответы API, которых ждёт страница владельца')
        .toEqual([]);
      return Promise.all(answers.splice(0));
    };
  }

  const RESERVATION_TEXTS = [
    'reservations.reserve',
    'reservations.mine',
    'reservations.taken',
    'reservations.takenBy',
    'reservations.my.title',
    'reservations.loadError',
    'reservations.confirm.submit',
  ];

  test('US2.1, US2.6, AC-5, AC-17: в пуле, на страницах желаний и вишлиста и в ответах `/api/*` владельца брони нет; картинки у получателя загружаются одинаково', async ({
    page,
    openContext,
  }) => {
    const { parseMember1 } = readSharedFamily();
    const run = uniqueSuffix();
    const wishlistTitle = `Вишлист с тайной ${run}`;
    const imagePath = (name: string) => `/reservations/${name}-${run}.png`;
    // Одинаковы все поля, кроме названия и адреса картинки: по ним желания различает сценарий.
    // Описания нет: его кнопка раскрытия попала бы в счёт кнопок строки.
    const twin = (title: string, image: string): WishRequest => ({
      title,
      url: `https://shop.example.test/item?run=${run}`,
      price: '1500',
      currency: 'EUR',
      imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}${imagePath(image)}`,
      store: `Магазин ${run}`,
      parseStatus: 'success',
    });
    const reservedTitle = `Лампа первая ${run}`;
    const freeTitle = `Лампа вторая ${run}`;
    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    let wishlistId = '';

    await routeLinkImages(page.context());
    const recipientContext = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
    const images = await routeLinkImages(recipientContext);
    const recipientPage = await recipientContext.newPage();
    await Promise.all([page.goto('/'), recipientPage.goto('/')]);
    const imageCounts = () => ({
      reserved: images.count(imagePath('reserved')),
      free: images.count(imagePath('free')),
    });

    try {
      await test.step('подготовка: два одинаковых желания в вишлисте, открытом `parseMember1`', async () => {
        const reserved = await createWishViaApi(page, twin(reservedTitle, 'reserved'));
        wishIds.push(reserved.id);
        const free = await createWishViaApi(page, twin(freeTitle, 'free'));
        wishIds.push(free.id);
        const wishlist = await createWishlistViaApi(page, wishlistTitle);
        wishlistIds.push(wishlist.id);
        wishlistId = wishlist.id;
        await addWishesViaApi(page, wishlist.id, wishIds);
        await shareWishlistViaApi(page, wishlist.id, [
          await familyProfileIdViaApi(page, parseMember1.displayName),
        ]);
      });

      await test.step('US2.6, AC-17, FR-016: бронь не добавляет запросов картинок; в новой вкладке картинки обоих желаний запрошены одинаково', async () => {
        await openShared(recipientPage, wishlistId, wishlistTitle);
        await expect.poll(imageCounts).toEqual({ reserved: 1, free: 1 });

        await rowOf(recipientPage, reservedTitle)
          .getByRole('button', { name: reserveLabel(reservedTitle), exact: true })
          .click();
        await expectMine(rowOf(recipientPage, reservedTitle), reservedTitle);
        await expectFree(rowOf(recipientPage, freeTitle), freeTitle);
        expect(imageCounts(), 'после RS-1 новых запросов картинок нет').toEqual({
          reserved: 1,
          free: 1,
        });

        // Новый контекст — без кэша картинок прежней страницы.
        const freshContext = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
        const freshImages = await routeLinkImages(freshContext);
        const freshPage = await freshContext.newPage();
        await openShared(freshPage, wishlistId, wishlistTitle);
        await expectMine(rowOf(freshPage, reservedTitle), reservedTitle);
        await expect
          .poll(() => [
            freshImages.count(imagePath('reserved')),
            freshImages.count(imagePath('free')),
          ])
          .toEqual([1, 1]);
        images.expectNoReferer();
        freshImages.expectNoReferer();
      });

      await test.step('US2.1, AC-5, FR-012: `/wishes`, страницы желаний и вишлиста `accessOwner` — без текстов брони и её полей в ответах', async () => {
        const [reservedId = '', freeId = ''] = wishIds;
        const answersFor = recordApi(page);
        const main = page.getByRole('main');

        const screens = [
          {
            path: '/wishes',
            ready: () => rowOf(page, reservedTitle),
            api: ['/api/wishes'],
          },
          ...[
            { id: reservedId, title: reservedTitle },
            { id: freeId, title: freeTitle },
          ].map(({ id, title }) => ({
            path: `/wishes/${id}`,
            ready: () => page.getByRole('heading', { level: 1, name: title, exact: true }),
            api: [`/api/wishes/${id}`, `/api/wishes/${id}/wishlists`],
          })),
          {
            path: `/wishlists/${wishlistId}`,
            ready: () => rowOf(page, reservedTitle),
            api: [
              `/api/wishlists/${wishlistId}`,
              `/api/wishlists/${wishlistId}/wishes`,
              `/api/wishlists/${wishlistId}/access`,
            ],
          },
        ];

        for (const screen of screens) {
          await page.goto(screen.path);
          await expect(screen.ready()).toBeVisible();
          const answers = await answersFor(...screen.api);
          for (const { path, status, body } of answers) {
            expect(path, `${screen.path}: запросов броней нет`).not.toMatch(/reservation/);
            if (status === 204 || body === '') continue;
            expect(
              keysOf(JSON.parse(body)).filter((key) => RESERVATION_KEY.test(key)),
              `${screen.path}: поля брони в ответе ${path}`,
            ).toEqual([]);
          }
          for (const key of RESERVATION_TEXTS) {
            await expect(main, `${screen.path}: нет текста ${key}`).not.toContainText(t(key));
          }
        }

        // Строки двух желаний на странице вишлиста отличаются только названием.
        const rowText = async (title: string) =>
          (await rowOf(page, title).innerText()).replace(title, '');
        expect(await rowText(reservedTitle)).toBe(await rowText(freeTitle));
      });
    } finally {
      if (wishlistId) await cancelOwnReservationsViaApi(recipientPage, wishlistId);
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});
