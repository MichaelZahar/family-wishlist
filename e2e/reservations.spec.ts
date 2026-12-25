import { readFileSync } from 'node:fs';

import type { BrowserContext, Locator, Page } from '@playwright/test';

import {
  describeSecretLink,
  expect,
  expectRowButtonFits,
  LOCALE,
  openSecretLink,
  readSecretLink,
  t,
  test,
  uniqueSuffix,
  type SecretLink,
} from './support/app.ts';
import { LINK_PAGE_IMAGE_ORIGIN, routeLinkImages } from './support/link-pages.ts';
import {
  cancelLabel,
  cancelMyReservationsViaApi,
  cancelOwnReservationsViaApi,
  recordGuestRequests,
  reserveLabel,
} from './support/reservations.ts';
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
  updateWishViaApi,
  type WishRequest,
} from './support/wishes.ts';
import {
  addWishesViaApi,
  createWishlistViaApi,
  deleteWishlistsViaApi,
  familyProfileIdViaApi,
  listItems,
  revokeShareViaApi,
  shareWishlistViaApi,
} from './support/wishlists.ts';

// F6 · Бронирование (specs/010-reservations). Роли общей семьи (research.md, R-16): владелец —
// `accessOwner`, получатели — `parseMember1` и `parseMember2`; вишлисты — без события, чтобы не
// менять счётчик `reminders.spec.ts`. Проект `reservations` идёт после `access` и `children`.
// Каждый сценарий отменяет брони участников и удаляет вишлисты и желания. Гостевая бронь US3
// остаётся у удалённого желания: её отмена (G-5) вышла бы за бюджет R-16, а в списках участников её
// нет. Выход из общих сессий ЗАПРЕЩЁН.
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

// Ключи броней во всех ответах контракта F6 («Типы»): `reservation…`, `reserver…`, `reserved…`,
// `guestName`, `state`, а также возможные имена того же (`giver`, `taken`).
const RESERVATION_KEY = /reserv|guest|giver|taken|^state$/i;

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, nested]) => [key, ...keysOf(nested)]);
}

function ownerText(displayName: string): string {
  return t('shared.owner').replace('{{name}}', displayName);
}

// Имя из E-2: `access.spec.ts` US6 меняет имя `accessOwner` (R-16).
async function ownDisplayName(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const response = await fetch('/api/me', { credentials: 'include' });
    return ((await response.json()) as { profile: { displayName: string } }).profile.displayName;
  });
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

test.describe('US3: гостевая бронь', () => {
  // T060 · User Story 3 (US3.1–US3.3, US3.12; SC-001, SC-005; FR-016, FR-023, FR-029, FR-030; AC-9,
  // AC-10; S-2). Вишлист открыт только по ссылке; гость — контексты без сессии.
  // Расход лимитов: 1 × L-14 у `accessOwner`; 9 × G- (R-16): гость — G-1, G-3; второй контекст —
  // G-1, G-2; перезагрузка гостя — G-1, G-4; владелец в браузере гостя — G-1, G-2, G-4.
  // 0 × E-1, 0 × E-10, 0 × B-1, 0 × W-6, 0 × RM-2.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  // Строки желаний `/s`: у блока «Мои брони в этом браузере» — свои строки списка.
  function guestRow(page: Page, title: string): Locator {
    return page.locator('li.shared-wish-row').filter({ hasText: title });
  }

  function showTakenButton(page: Page): Locator {
    return page.getByRole('button', { name: t('reservations.guest.showTaken'), exact: true });
  }

  async function openGuestWishlist(page: Page, link: SecretLink, title: string) {
    await openSecretLink(page, link);
    await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
  }

  async function expectMineOnGuestPage(page: Page, title: string) {
    const row = guestRow(page, title);
    await expect(stateText(row, 'reservations.mine')).toBeVisible();
    await expect(
      row.getByRole('button', { name: t('reservations.guest.showLink'), exact: true }),
    ).toBeVisible();
    await expect(row.getByRole('button')).toHaveCount(1);
    await expect(stateText(row, 'reservations.taken')).toHaveCount(0);
  }

  // Вход в браузере гостя: cookie сессии из файла добавлены в контекст, `localStorage` остаётся.
  async function signInAsAccessOwner(context: BrowserContext) {
    const state = JSON.parse(readFileSync(SHARED_ACCESS_OWNER_STATE, 'utf8')) as {
      cookies: Parameters<BrowserContext['addCookies']>[0];
    };
    await context.addCookies(state.cookies);
  }

  test('US3.1–US3.3, US3.12, AC-9, AC-10, FR-016, FR-023, FR-029, FR-030, SC-001, SC-005: гость бронирует за 3 действия; в другом браузере занятость — только после «Показать занятые», без имени; вошедший владелец в браузере гостя до действия брони не видит', async ({
    page,
    openContext,
    baseURL,
  }) => {
    const run = uniqueSuffix();
    const wishTitle = `Телескоп ${run}`;
    const otherTitle = `Термос ${run}`;
    const wishlistTitle = `Для гостей с бронью ${run}`;
    const guestName = `Гость-образец ${run}`;
    const imagePath = `/reservations/guest-${run}.png`;
    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    let link: SecretLink = { url: '' };
    let personalLink: SecretLink = { url: '' };
    let untouchedView = '';

    await routeLinkImages(page.context());
    const guestContext = await openContext();
    const guestImages = await routeLinkImages(guestContext);
    const guestRequests = recordGuestRequests(guestContext);
    const guestPage = await guestContext.newPage();
    const otherContext = await openContext();
    await routeLinkImages(otherContext);
    const otherRequests = recordGuestRequests(otherContext);
    await page.goto('/');

    try {
      await test.step('подготовка: вишлист с двумя желаниями, ссылка для гостей (1 × L-14)', async () => {
        const wishes = await createWishesViaApi(page, [
          { title: otherTitle },
          {
            title: wishTitle,
            url: `https://shop.example.test/telescope?run=${run}`,
            imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}${imagePath}`,
            parseStatus: 'success',
          },
        ]);
        wishIds.push(...wishes.map((wish) => wish.id));
        const wishlist = await createWishlistViaApi(page, wishlistTitle);
        wishlistIds.push(wishlist.id);
        await addWishesViaApi(page, wishlist.id, wishIds);
        await page.goto(`/wishlists/${wishlist.id}`);
        await page
          .getByRole('button', { name: t('wishlists.access.link.issue'), exact: true })
          .click();
        link = await readSecretLink(page, t('wishlists.access.link.panelLink'));
      });

      await test.step('US3.3, AC-10, FR-030, SC-001: гость бронирует за 3 действия и получает личную ссылку; картинка заново не запрошена (FR-016)', async () => {
        await openGuestWishlist(guestPage, link, wishlistTitle);
        await expect.poll(() => guestImages.count(imagePath)).toBe(1);
        const row = guestRow(guestPage, wishTitle);
        await expectFree(row, wishTitle);
        await expectFree(guestRow(guestPage, otherTitle), otherTitle);
        untouchedView = await guestPage.getByRole('main').innerText();

        // Три действия: открыть форму, ввести имя, отправить.
        const reserve = row.getByRole('button', { name: reserveLabel(wishTitle), exact: true });
        await reserve.click();
        await row.getByLabel(t('reservations.guest.name'), { exact: true }).fill(guestName);
        await reserve.click();

        await expect(stateText(row, 'reservations.mine')).toBeVisible();
        await expect(
          guestPage.getByRole('status').filter({ hasText: t('reservations.mine') }),
        ).toHaveCount(1);
        personalLink = await readSecretLink(guestPage, t('reservations.guest.linkLabel'));
        await expect(
          row.getByLabel(t('reservations.guest.linkLabel'), { exact: true }),
        ).toBeFocused();
        expect(describeSecretLink(personalLink, baseURL)).toEqual({
          sameOrigin: true,
          pathname: '/s/reservation',
          hasQuery: false,
          hasTokenInFragment: true,
        });
        await expectFree(guestRow(guestPage, otherTitle), otherTitle);
        await guestPage.waitForLoadState('networkidle');
        expect(guestImages.count(imagePath), 'после G-3 нового запроса картинки нет').toBe(1);
        expect(guestRequests.splice(0)).toEqual(['G-1', 'G-3']);
      });

      await test.step('US3.1, AC-9, SC-005: другой браузер до действия — страница как без броней, в ответе G-1 полей брони нет, G-2 нет', async () => {
        const otherPage = await otherContext.newPage();
        const answer = otherPage.waitForResponse(
          (response) => new URL(response.url()).pathname === '/api/public/wishlist',
        );
        await openGuestWishlist(otherPage, link, wishlistTitle);
        expect(
          keysOf(await (await answer).json()).filter((key) => RESERVATION_KEY.test(key)),
          'поля брони в ответе G-1',
        ).toEqual([]);
        await otherPage.waitForLoadState('networkidle');
        expect(await otherPage.getByRole('main').innerText()).toBe(untouchedView);
        expect(otherRequests).toEqual(['G-1']);

        await test.step('US3.2, AC-9, FR-023: одно нажатие рядом с предупреждением — «Занято» без имени', async () => {
          await expect(showTakenButton(otherPage)).toHaveAccessibleDescription(
            t('reservations.guest.ownerWarning'),
          );
          const reserved = otherPage.waitForResponse(
            (response) => new URL(response.url()).pathname === '/api/public/wishlist/reserved',
          );
          await showTakenButton(otherPage).click();
          // Имени нет и в ответе G-2, не только на экране.
          expect(await (await reserved).json()).toEqual({ wishIds: [wishIds[1]] });
          await expectTaken(guestRow(otherPage, wishTitle));
          await expectFree(guestRow(otherPage, otherTitle), otherTitle);
          await expect(otherPage.getByRole('main')).not.toContainText(guestName);
          await otherPage.waitForLoadState('networkidle');
          expect(otherRequests.splice(0)).toEqual(['G-1', 'G-2']);
        });
      });

      await test.step('FR-029, FR-030: перезагрузка у гостя — «Вы забронировали» без действия, личная ссылка — та же', async () => {
        await guestPage.reload();
        await expectMineOnGuestPage(guestPage, wishTitle);
        await expectFree(guestRow(guestPage, otherTitle), otherTitle);
        const row = guestRow(guestPage, wishTitle);
        await expectRowButtonFits(
          row,
          stateText(row, 'reservations.mine'),
          t('reservations.guest.showLink'),
        );
        await row
          .getByRole('button', { name: t('reservations.guest.showLink'), exact: true })
          .click();
        const shown = await readSecretLink(guestPage, t('reservations.guest.linkLabel'));
        expect(shown.url === personalLink.url, 'личная ссылка не изменилась').toBe(true);
        await guestPage.waitForLoadState('networkidle');
        expect(guestRequests.splice(0)).toEqual(['G-1', 'G-4']);
      });

      await test.step('US3.12, S-2, FR-029, SC-005: владелец вошёл в браузере гостя — до действия страница как без броней, G-4 нет', async () => {
        // Вкладка гостя закрыта: по фокусу она перечитала бы пользователя и расходовала G-.
        await guestPage.close();
        await signInAsAccessOwner(guestContext);
        const ownerPage = await guestContext.newPage();
        await openGuestWishlist(ownerPage, link, wishlistTitle);
        // Подсказка есть только после ответа E-2: пользователь установлен.
        await expect(
          ownerPage.getByRole('link', { name: t('guest.openInApp'), exact: true }),
        ).toBeVisible();
        await ownerPage.waitForLoadState('networkidle');
        const view = await ownerPage.getByRole('main').innerText();
        expect(view.replace(t('guest.openInApp'), '').trim()).toBe(untouchedView.trim());
        expect(guestRequests).toEqual(['G-1']);

        // Запись гостя в браузере есть: после действия бронь видна.
        await showTakenButton(ownerPage).click();
        await expectMineOnGuestPage(ownerPage, wishTitle);
        await expectFree(guestRow(ownerPage, otherTitle), otherTitle);
        await ownerPage.waitForLoadState('networkidle');
        expect(guestRequests.splice(0).sort()).toEqual(['G-1', 'G-2', 'G-4']);
      });
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});

test.describe('US4: «Мои брони»', () => {
  // T066 · User Story 4 (US4.1, US4.2, US4.6–US4.8; FR-039…FR-043; SC-008, SC-010; AC-1, AC-6, AC-8,
  // AC-17). Дарящий — `parseMember1`, второй получатель — `parseMember2`. Бронь — через UI, правки
  // владельца — через W-4 и L-13. Брони ищутся по названию: список делят сценарии (R-16).
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1…G-5, 0 × L-14, 0 × W-6, 0 × RM-2.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  type Mark = 'changed' | 'unavailable' | 'deleted';

  async function expectMark(row: Locator, expected: Mark | null) {
    for (const mark of ['changed', 'unavailable', 'deleted'] as const) {
      await expect(row.getByText(t(`reservations.mark.${mark}`), { exact: true })).toHaveCount(
        mark === expected ? 1 : 0,
      );
    }
  }

  function priceText(row: Locator, amount: number): Locator {
    const text = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'EUR' });
    return row.getByText(text.format(amount), { exact: true });
  }

  test('US4.1, US4.2, US4.6–US4.8, AC-1, AC-6, AC-8, AC-17, FR-039…FR-043, SC-008, SC-010: бронь из «Открытые мне»; «изменено»; после отзыва — «недоступно» без новых данных; отмена освобождает желание; картинок не запрошено', async ({
    page,
    openContext,
  }) => {
    const { parseMember1, parseMember2 } = readSharedFamily();
    const run = uniqueSuffix();
    const wishlistTitle = `Вишлист дарящего ${run}`;
    const otherTitle = `Чайник ${run}`;
    const renamedTitle = `Переименованный подарок ${run}`;
    const imagePath = `/reservations/mine-${run}.png`;
    const wish = {
      title: `Велосипед ${run}`,
      url: `https://shop.example.test/bike?run=${run}`,
      price: '1500',
      currency: 'EUR',
      imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}${imagePath}`,
      store: `Магазин ${run}`,
      parseStatus: 'success',
    } satisfies WishRequest;
    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    let wishlistId = '';
    let wishId = '';

    await routeLinkImages(page.context());
    const giverContext = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
    const giverImages = await routeLinkImages(giverContext);
    const giverPage = await giverContext.newPage();
    // «Мои брони» — в новом контексте без кэша картинок: 0 запросов не объясняются кэшем.
    const listContext = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
    const listImages = await routeLinkImages(listContext);
    const listPage = await listContext.newPage();
    const recipientContext = await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE });
    await routeLinkImages(recipientContext);
    const recipientPage = await recipientContext.newPage();
    await Promise.all([page.goto('/'), giverPage.goto('/'), recipientPage.goto('/')]);
    const ownerName = await ownDisplayName(page);
    const row = rowOf(listPage, wish.title);

    async function reloadMyReservations() {
      await listPage.reload();
      await expect(row).toHaveCount(1);
    }

    try {
      await test.step('подготовка: вишлист открыт `parseMember1` и `parseMember2`; `parseMember1` бронирует', async () => {
        const wishes = await createWishesViaApi(page, [{ title: otherTitle }, wish]);
        wishIds.push(...wishes.map(({ id }) => id));
        wishId = wishIds[1] ?? '';
        const wishlist = await createWishlistViaApi(page, wishlistTitle);
        wishlistIds.push(wishlist.id);
        wishlistId = wishlist.id;
        await addWishesViaApi(page, wishlistId, wishIds);
        await shareWishlistViaApi(page, wishlistId, [
          await familyProfileIdViaApi(page, parseMember1.displayName),
          await familyProfileIdViaApi(page, parseMember2.displayName),
        ]);

        await openShared(giverPage, wishlistId, wishlistTitle);
        // Картинка у желания есть и загружается в вишлисте.
        await expect.poll(() => giverImages.count(imagePath)).toBe(1);
        await rowOf(giverPage, wish.title)
          .getByRole('button', { name: reserveLabel(wish.title), exact: true })
          .click();
        await expectMine(rowOf(giverPage, wish.title), wish.title);
      });

      await test.step('US4.1, AC-1, FR-039: «Открытые мне» → «Мои брони» — желание, владелец, цена, магазин, ссылка, дата, «Отменить»', async () => {
        await listPage.goto('/');
        await listPage
          .getByRole('navigation', { name: t('nav.label') })
          .getByRole('link', { name: t('nav.shared'), exact: true })
          .click();
        await expect(listPage).toHaveURL('/shared');
        await listPage
          .getByRole('main')
          .getByRole('link', { name: t('reservations.my.title'), exact: true })
          .click();
        await expect(listPage).toHaveURL('/reservations');
        await expect(
          listPage.getByRole('heading', { level: 1, name: t('reservations.my.title') }),
        ).toBeVisible();

        await expect(row).toHaveCount(1);
        await expect(row.getByText(wish.title, { exact: true })).toBeVisible();
        await expect(row.getByText(ownerText(ownerName), { exact: true })).toBeVisible();
        await expect(priceText(row, 1500)).toBeVisible();
        await expect(row.getByText(wish.store, { exact: true })).toBeVisible();
        await expect(row.getByRole('link', { name: wish.url, exact: true })).toHaveAttribute(
          'href',
          wish.url,
        );
        const time = row.getByRole('time');
        const reservedAt = new Date((await time.getAttribute('datetime')) ?? '');
        const date = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });
        await expect(
          row.getByText(t('reservations.reservedAt').replace('{{date}}', date.format(reservedAt)), {
            exact: true,
          }),
        ).toBeVisible();
        await expectMark(row, null);
        await expectRowButtonFits(
          row,
          row.getByText(wish.title, { exact: true }),
          t('reservations.cancel'),
          cancelLabel(wish.title),
        );
        // Незабронированного желания того же вишлиста нет.
        await expect(rowOf(listPage, otherTitle)).toHaveCount(0);
      });

      await test.step('US4.2, AC-6, FR-044: владелец меняет цену — новая цена и «изменено»', async () => {
        await updateWishViaApi(page, wishId, { ...wish, price: '1750' });
        await reloadMyReservations();
        await expectMark(row, 'changed');
        await expect(priceText(row, 1750)).toBeVisible();
        await expect(priceText(row, 1500)).toHaveCount(0);
      });

      await test.step('US4.6, AC-8, FR-042, FR-043, SC-008: доступ отозван, желание переименовано — прежнее название и «недоступно» без «изменено» и новых данных; у `parseMember2` — «Занято»', async () => {
        await revokeShareViaApi(
          page,
          wishlistId,
          await familyProfileIdViaApi(page, parseMember1.displayName),
        );
        await updateWishViaApi(page, wishId, { ...wish, title: renamedTitle, price: '1999' });

        await reloadMyReservations();
        await expectMark(row, 'unavailable');
        await expect(row.getByText(ownerText(ownerName), { exact: true })).toBeVisible();
        for (const amount of [1500, 1750, 1999]) {
          await expect(priceText(row, amount)).toHaveCount(0);
        }
        await expect(row.getByRole('link')).toHaveCount(0);
        await expect(row).not.toContainText(wish.store);
        await expect(listPage.getByRole('main')).not.toContainText(renamedTitle);

        await openShared(recipientPage, wishlistId, wishlistTitle);
        await expectTaken(rowOf(recipientPage, renamedTitle));
      });

      await test.step('US4.7, AC-8, FR-043: `parseMember1` отменяет бронь после потери доступа — у `parseMember2` желание свободно', async () => {
        await row.getByRole('button', { name: cancelLabel(wish.title), exact: true }).click();
        const dialog = listPage.getByRole('alertdialog', { name: t('reservations.confirm.title') });
        await expect(dialog).toContainText(wish.title);
        await dialog
          .getByRole('button', { name: t('reservations.confirm.submit'), exact: true })
          .click();
        await expect(listPage.getByRole('main').getByRole('status')).toHaveText(
          t('reservations.cancelled'),
        );
        await expect(row).toHaveCount(0);
        await expect(
          listPage.getByRole('heading', { level: 1, name: t('reservations.my.title') }),
        ).toBeFocused();

        await openShared(recipientPage, wishlistId, wishlistTitle);
        await expectFree(rowOf(recipientPage, renamedTitle), renamedTitle);
      });

      await test.step('US4.8, AC-17, FR-040, SC-010: за весь сценарий «Мои брони» картинок не запросили', async () => {
        await listPage.waitForLoadState('networkidle');
        expect(listImages.requests.map(({ path }) => path)).toEqual([]);
      });
    } finally {
      await cancelMyReservationsViaApi(giverPage, run);
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});
