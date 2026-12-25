import { readFileSync } from 'node:fs';

import type { BrowserContext, Locator, Page } from '@playwright/test';

import { expectNoViolations, tabTo } from './support/a11y.ts';
import {
  describeSecretLink,
  expect,
  expectNoHorizontalScroll,
  expectRowButtonFits,
  LANGUAGE,
  LOCALE,
  openSecretLink,
  readSecretLink,
  routeProfileLanguage,
  t,
  test,
  uniqueSuffix,
  type SecretLink,
} from './support/app.ts';
import {
  childRow,
  createChildViaApi,
  deleteChildIfPresentViaApi,
  profilePath,
} from './support/children.ts';
import { translate, type Language } from './support/i18n.ts';
import { LINK_PAGE_IMAGE_ORIGIN, routeLinkImages } from './support/link-pages.ts';
import {
  cancelLabel,
  cancelMyReservationsViaApi,
  cancelOwnReservationsViaApi,
  recordGuestRequests,
  reserveLabel,
  reserveViaApi,
} from './support/reservations.ts';
import {
  readSharedFamily,
  SHARED_ACCESS_OWNER_STATE,
  SHARED_ADMIN_STATE,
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
  revokeShareLinkViaApi,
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
// Расход лимитов файла (R-16): 27 × G- (US3 — 9, US6 — 10, 360 px гостя — 8; предел F6 — 28), 3 × L-14
// у `accessOwner`, ≤ 3 × G-3 на ссылку; 0 × E-1, 0 × E-10, 0 × B-1, 0 × W-6, 0 × RM-2.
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

// Строки желаний `/s`: у блока «Мои брони в этом браузере» — свои строки списка, та же кнопка
// «Отменить бронь: …» есть и в них.
function guestRow(page: Page, title: string): Locator {
  return page.locator('li.shared-wish-row').filter({ hasText: title });
}

function showTakenButton(page: Page, language: Language = LANGUAGE): Locator {
  return page.getByRole('button', {
    name: translate(language, 'reservations.guest.showTaken'),
    exact: true,
  });
}

function showLinkButton(row: Locator, language: Language = LANGUAGE): Locator {
  return row.getByRole('button', {
    name: translate(language, 'reservations.guest.showLink'),
    exact: true,
  });
}

async function openGuestWishlist(page: Page, link: SecretLink, title: string) {
  await openSecretLink(page, link);
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
}

// Личная ссылка скрыта: в строке ровно две кнопки — «Показать личную ссылку» и «Отменить».
async function expectMineOnGuestPage(page: Page, title: string) {
  const row = guestRow(page, title);
  await expect(stateText(row, 'reservations.mine')).toBeVisible();
  await expect(showLinkButton(row)).toBeVisible();
  await expect(row.getByRole('button', { name: cancelLabel(title), exact: true })).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(2);
  await expect(stateText(row, 'reservations.taken')).toHaveCount(0);
}

// «Занято: имя» — admin и управляющему; у гостевой брони — ещё метка «гость» (FR-017, FR-018).
function takenByText(
  row: Locator,
  name: string,
  { guest = false, language = LANGUAGE }: { guest?: boolean; language?: Language } = {},
): Locator {
  const label = guest ? ` ${translate(language, 'reservations.guestLabel')}` : '';
  return row.getByText(`${translate(language, 'reservations.takenBy')} ${name}${label}`, {
    exact: true,
  });
}

// Диалог отмены брони.
function cancelDialog(page: Page, language: Language = LANGUAGE) {
  const dialog = page.getByRole('alertdialog', {
    name: translate(language, 'reservations.confirm.title'),
  });
  const button = (key: 'submit' | 'back') =>
    dialog.getByRole('button', {
      name: translate(language, `reservations.confirm.${key}`),
      exact: true,
    });
  return { dialog, submit: button('submit'), back: button('back') };
}

function pageStatus(page: Page, text: string): Locator {
  return page.getByRole('main').getByRole('status').filter({ hasText: text });
}

async function openMyReservations(page: Page, language: Language = LANGUAGE) {
  await page.goto('/reservations');
  await expect(
    page.getByRole('heading', { level: 1, name: translate(language, 'reservations.my.title') }),
  ).toBeVisible();
  // Список загружен: пустой статус страницы вместо «Загрузка».
  await expect(page.getByRole('main').getByRole('status')).toHaveText('');
}

// Выпуск ссылки для гостей на странице вишлиста владельца (1 × L-14).
async function issueGuestLink(page: Page, wishlistId: string): Promise<SecretLink> {
  await page.goto(`/wishlists/${wishlistId}`);
  await page.getByRole('button', { name: t('wishlists.access.link.issue'), exact: true }).click();
  return readSecretLink(page, t('wishlists.access.link.panelLink'));
}

// Гость на `/s`: открыть форму, ввести имя, отправить (1 × G-3); возвращает личную ссылку.
async function reserveAsGuest(page: Page, title: string, guestName: string): Promise<SecretLink> {
  const row = guestRow(page, title);
  const reserve = row.getByRole('button', { name: reserveLabel(title), exact: true });
  await reserve.click();
  await row.getByLabel(t('reservations.guest.name'), { exact: true }).fill(guestName);
  await reserve.click();
  await expect(stateText(row, 'reservations.mine')).toBeVisible();
  const field = row.getByLabel(t('reservations.guest.linkLabel'), { exact: true });
  await expect(field).toBeFocused();
  return { url: await field.inputValue() };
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
          reservations: [{ wishId: wishIds[1], state: 'taken', gifted: false }],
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
        link = await issueGuestLink(page, wishlist.id);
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

test.describe('US5: имя дарящего видят admin и управляющий', () => {
  // T073 · User Story 5 (US5.1, US5.4, US5.6; FR-017…FR-019; AC-3, AC-12). Вишлист `accessOwner`
  // открыт admin, `parseMember1` и `parseMember2`; вишлист `accessOwnerChild` — `parseMember1`.
  // Admin ищет вишлист по названию: его списки делят сценарии (R-16).
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1…G-5, 0 × L-14, 0 × W-6, 0 × RM-2.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('US5.1, US5.4, US5.6, AC-3, AC-12, FR-017…FR-019: имя дарящего — у admin, не у получателя; управляющий видит имя и бронирует в вишлисте ребёнка, в своём вишлисте о брони не видит ничего', async ({
    page,
    openContext,
  }) => {
    const { admin, parseMember1, parseMember2, accessOwnerChild } = readSharedFamily();
    const child = { profileId: accessOwnerChild.id };
    const run = uniqueSuffix();
    const ownTitle = `Вишлист управляющего ${run}`;
    const ownWish = `Рюкзак ${run}`;
    const ownFreeWish = `Фонарь ${run}`;
    const childTitle = `Вишлист ребёнка ${run}`;
    const childWish = `Самокат ${run}`;
    const childFreeWish = `Мяч ${run}`;
    const ownIds = { wishlists: [] as string[], wishes: [] as string[] };
    const childIds = { wishlists: [] as string[], wishes: [] as string[] };

    const giverPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
    ).newPage();
    const recipientPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })
    ).newPage();
    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    await Promise.all([page.goto('/'), giverPage.goto('/')]);

    try {
      await test.step('подготовка: свой вишлист и вишлист ребёнка; `parseMember1` бронирует по желанию в каждом', async () => {
        const profileId = (name: string) => familyProfileIdViaApi(page, name);
        const own = await createWishesViaApi(page, [{ title: ownFreeWish }, { title: ownWish }]);
        ownIds.wishes.push(...own.map(({ id }) => id));
        const ownList = await createWishlistViaApi(page, ownTitle);
        ownIds.wishlists.push(ownList.id);
        await addWishesViaApi(page, ownList.id, ownIds.wishes);
        await shareWishlistViaApi(page, ownList.id, [
          await profileId(admin.displayName),
          await profileId(parseMember1.displayName),
          await profileId(parseMember2.displayName),
        ]);

        const childWishes = await createWishesViaApi(
          page,
          [{ title: childFreeWish }, { title: childWish }],
          child,
        );
        childIds.wishes.push(...childWishes.map(({ id }) => id));
        const childList = await createWishlistViaApi(page, childTitle, undefined, child);
        childIds.wishlists.push(childList.id);
        await addWishesViaApi(page, childList.id, childIds.wishes, child);
        await shareWishlistViaApi(
          page,
          childList.id,
          [await profileId(parseMember1.displayName)],
          child,
        );

        for (const [id, title, wish] of [
          [ownList.id, ownTitle, ownWish],
          [childList.id, childTitle, childWish],
        ] as const) {
          await openShared(giverPage, id, title);
          await rowOf(giverPage, wish)
            .getByRole('button', { name: reserveLabel(wish), exact: true })
            .click();
          await expectMine(rowOf(giverPage, wish), wish);
        }
      });

      await test.step('US5.1, AC-3, FR-017: admin открывает вишлист из «Открытые мне» — «Занято: имя», отменить бронь участника нельзя, свободное желание можно забронировать', async () => {
        await adminPage.goto('/shared');
        await adminPage
          .getByRole('main')
          .getByRole('link', { name: ownTitle, exact: true })
          .click();
        const row = rowOf(adminPage, ownWish);
        await expect(takenByText(row, parseMember1.displayName)).toBeVisible();
        await expect(row.getByRole('button')).toHaveCount(0);
        await expect(row.getByText(t('reservations.guestLabel'), { exact: true })).toHaveCount(0);
        await expectFree(rowOf(adminPage, ownFreeWish), ownFreeWish);
      });

      await test.step('US5.1, AC-3, FR-019: у `parseMember2` — «Занято» без имени на экране и в ответе SH-3', async () => {
        const [ownListId = ''] = ownIds.wishlists;
        const answer = recipientPage.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === `/api/shared-wishlists/${ownListId}/reservations`,
        );
        await openShared(recipientPage, ownListId, ownTitle);
        expect(await (await answer).json()).toEqual({
          reservations: [{ wishId: ownIds.wishes[1], state: 'taken', gifted: false }],
        });
        await expectTaken(rowOf(recipientPage, ownWish));
        await expect(recipientPage.getByRole('main')).not.toContainText(parseMember1.displayName);
      });

      await test.step('US5.4, AC-12, FR-018: в своём вишлисте `accessOwner` о брони нет ни запроса, ни текста', async () => {
        const reservationRequests: string[] = [];
        page.on('request', (request) => {
          const { pathname } = new URL(request.url());
          if (/^\/api\/.*reservation/.test(pathname)) reservationRequests.push(pathname);
        });
        await page.goto(`/wishlists/${ownIds.wishlists[0] ?? ''}`);
        const row = rowOf(page, ownWish);
        await expect(row).toBeVisible();
        await page.waitForLoadState('networkidle');
        const rowText = async (title: string) =>
          (await rowOf(page, title).innerText()).replace(title, '');
        expect(await rowText(ownWish)).toBe(await rowText(ownFreeWish));
        for (const key of ['reserve', 'mine', 'taken', 'takenBy', 'cancelled'] as const) {
          await expect(page.getByRole('main')).not.toContainText(t(`reservations.${key}`));
        }
        expect(reservationRequests).toEqual([]);
      });

      await test.step('US5.6, AC-12, FR-018: в вишлисте ребёнка управляющий видит имя и бронирует свободное желание', async () => {
        const [childListId = ''] = childIds.wishlists;
        await page.goto(profilePath(accessOwnerChild.id, `wishlists/${childListId}`));
        const taken = rowOf(page, childWish);
        await expect(takenByText(taken, parseMember1.displayName)).toBeVisible();
        await expect(
          taken.getByRole('button', { name: cancelLabel(childWish), exact: true }),
        ).toHaveCount(0);

        const free = rowOf(page, childFreeWish);
        await free.getByRole('button', { name: reserveLabel(childFreeWish), exact: true }).click();
        await expect(stateText(free, 'reservations.mine')).toBeVisible();
        await expect(
          free.getByRole('button', { name: cancelLabel(childFreeWish), exact: true }),
        ).toBeVisible();
        await expect(
          free.getByRole('button', { name: reserveLabel(childFreeWish), exact: true }),
        ).toHaveCount(0);
        await expect(pageStatus(page, t('reservations.mine'))).toHaveCount(1);
      });

      await test.step('US5.6, AC-12: у `parseMember1` это желание — «Занято» без имени; бронь — в «Мои брони» управляющего, там он её отменяет', async () => {
        await openShared(giverPage, childIds.wishlists[0] ?? '', childTitle);
        await expectTaken(rowOf(giverPage, childFreeWish));

        await openMyReservations(page);
        const row = rowOf(page, childFreeWish);
        await expect(row).toHaveCount(1);
        await expect(
          row.getByText(ownerText(accessOwnerChild.displayName), { exact: true }),
        ).toBeVisible();
        // Чужой брони своего желания в списке владельца нет.
        await expect(rowOf(page, ownWish)).toHaveCount(0);
        await row.getByRole('button', { name: cancelLabel(childFreeWish), exact: true }).click();
        await cancelDialog(page).submit.click();
        await expect(row).toHaveCount(0);
        await openShared(giverPage, childIds.wishlists[0] ?? '', childTitle);
        await expectFree(rowOf(giverPage, childFreeWish), childFreeWish);
      });
    } finally {
      await cancelMyReservationsViaApi(giverPage, run);
      await cancelMyReservationsViaApi(page, run);
      await deleteWishlistsViaApi(page, childIds.wishlists, child);
      await deleteWishesViaApi(page, childIds.wishes, child);
      await deleteWishlistsViaApi(page, ownIds.wishlists);
      await deleteWishesViaApi(page, ownIds.wishes);
    }
  });
});

test.describe('US6: отмена гостевой брони', () => {
  // T082 · User Story 6 (US6.1, US6.2, US6.3, US6.5; FR-032…FR-035; AC-11, AC-21). Вишлист открыт
  // admin и по ссылке; гость — контекст без сессии, «другое устройство» — второй такой же.
  // Расход лимитов: 1 × L-14 у `accessOwner`; 10 × G- (R-16), из них 3 × G-3: гость — G-1, G-3;
  // перезагрузка — G-1, G-4; отмена — G-5; вторая и третья брони — 2 × G-3; личная ссылка второй —
  // G-4, G-5; третьей после отмены admin — G-4. 0 × E-1, 0 × E-10, 0 × B-1, 0 × W-6, 0 × RM-2.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('US6.1–US6.3, US6.5, AC-11, AC-21, FR-032…FR-035: гость отменяет бронь в том же браузере; по личной ссылке с другого устройства — после отзыва ссылки вишлиста; admin отменяет гостевую бронь — по личной ссылке «Брони нет»', async ({
    page,
    openContext,
    baseURL,
  }) => {
    const { admin } = readSharedFamily();
    const run = uniqueSuffix();
    const wishlistTitle = `Вишлист для отмены ${run}`;
    const first = `Гитара ${run}`;
    const second = `Палатка ${run}`;
    const third = `Коньки ${run}`;
    const guestName = `Гость-отмена ${run}`;
    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    let wishlistId = '';
    let link: SecretLink = { url: '' };
    let secondLink: SecretLink = { url: '' };
    let thirdLink: SecretLink = { url: '' };

    const guestContext = await openContext();
    const guestRequests = recordGuestRequests(guestContext);
    const guestPage = await guestContext.newPage();
    const deviceContext = await openContext();
    const deviceRequests = recordGuestRequests(deviceContext);
    const devicePage = await deviceContext.newPage();
    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    await page.goto('/');
    const ownerName = await ownDisplayName(page);

    try {
      await test.step('подготовка: вишлист с тремя желаниями открыт admin и по ссылке (1 × L-14)', async () => {
        const wishes = await createWishesViaApi(page, [
          { title: third },
          { title: second },
          { title: first },
        ]);
        wishIds.push(...wishes.map(({ id }) => id));
        const wishlist = await createWishlistViaApi(page, wishlistTitle);
        wishlistIds.push(wishlist.id);
        wishlistId = wishlist.id;
        await addWishesViaApi(page, wishlistId, wishIds);
        await shareWishlistViaApi(page, wishlistId, [
          await familyProfileIdViaApi(page, admin.displayName),
        ]);
        link = await issueGuestLink(page, wishlistId);
      });

      await test.step('US6.1, AC-11, FR-032: гость бронирует, перезагружает страницу и отменяет в том же браузере — желание свободно', async () => {
        await openGuestWishlist(guestPage, link, wishlistTitle);
        await reserveAsGuest(guestPage, first, guestName);
        await guestPage.reload();
        await expectMineOnGuestPage(guestPage, first);

        const row = guestRow(guestPage, first);
        await row.getByRole('button', { name: cancelLabel(first), exact: true }).click();
        const { dialog, submit } = cancelDialog(guestPage);
        await expect(dialog).toContainText(first);
        await submit.click();
        await expectFree(row, first);
        await expect(pageStatus(guestPage, t('reservations.cancelled'))).toHaveCount(1);
        await expect(
          row.getByRole('button', { name: reserveLabel(first), exact: true }),
        ).toBeFocused();
        await guestPage.waitForLoadState('networkidle');
        expect(guestRequests.splice(0)).toEqual(['G-1', 'G-3', 'G-1', 'G-4', 'G-5']);

        // Свободно и на сервере, не только на экране гостя.
        await openShared(adminPage, wishlistId, wishlistTitle);
        await expectFree(rowOf(adminPage, first), first);
      });

      await test.step('AC-11, FR-030: гость бронирует второе и третье желания — у каждой брони своя личная ссылка', async () => {
        secondLink = await reserveAsGuest(guestPage, second, guestName);
        thirdLink = await reserveAsGuest(guestPage, third, guestName);
        expect(secondLink.url === thirdLink.url, 'личные ссылки разные').toBe(false);
        for (const personal of [secondLink, thirdLink]) {
          expect(describeSecretLink(personal, baseURL)).toEqual({
            sameOrigin: true,
            pathname: '/s/reservation',
            hasQuery: false,
            hasTokenInFragment: true,
          });
        }
        await guestPage.waitForLoadState('networkidle');
        expect(guestRequests.splice(0)).toEqual(['G-3', 'G-3']);
      });

      await test.step('US6.2, US6.3, AC-11, FR-033: ссылка вишлиста отозвана — личная ссылка на другом устройстве показывает название, владельца и «недоступно» и отменяет бронь', async () => {
        await openShared(adminPage, wishlistId, wishlistTitle);
        await expect(
          takenByText(rowOf(adminPage, second), guestName, { guest: true }),
        ).toBeVisible();
        await revokeShareLinkViaApi(page, wishlistId);

        await openSecretLink(devicePage, secondLink);
        const main = devicePage.getByRole('main');
        await expect(
          main.getByRole('heading', { level: 1, name: t('reservations.link.title') }),
        ).toBeVisible();
        await expect(main.getByText(second, { exact: true })).toBeVisible();
        await expect(main.getByText(ownerText(ownerName), { exact: true })).toBeVisible();
        await expect(
          main.getByText(t('reservations.mark.unavailable'), { exact: true }),
        ).toBeVisible();
        await expect(main).not.toContainText(guestName);

        await main.getByRole('button', { name: cancelLabel(second), exact: true }).click();
        const { dialog, submit } = cancelDialog(devicePage);
        await expect(dialog).toContainText(second);
        await submit.click();
        await expect(main.getByRole('status')).toHaveText(t('reservations.cancelled'));
        await expect(main.getByText(second, { exact: true })).toHaveCount(0);
        await expect(main).not.toContainText(t('reservations.link.notFound'));
        await expect(main.getByRole('heading', { level: 1 })).toBeFocused();
        await devicePage.waitForLoadState('networkidle');
        expect(deviceRequests.splice(0)).toEqual(['G-4', 'G-5']);

        await openShared(adminPage, wishlistId, wishlistTitle);
        await expectFree(rowOf(adminPage, second), second);
      });

      await test.step('US6.5, AC-21, FR-035: admin видит имя с меткой «гость», отменяет третью бронь с подтверждением — желание свободно', async () => {
        const row = rowOf(adminPage, third);
        await expect(takenByText(row, guestName, { guest: true })).toBeVisible();
        await expect(row.getByRole('button')).toHaveCount(1);
        await row.getByRole('button', { name: cancelLabel(third), exact: true }).click();
        const { dialog, submit } = cancelDialog(adminPage);
        await expect(dialog).toContainText(third);
        await expect(dialog).toContainText(guestName);
        await expect(dialog).toContainText(t('reservations.confirm.guestText'));
        await submit.click();
        await expectFree(row, third);
        await expect(pageStatus(adminPage, t('reservations.cancelled'))).toHaveCount(1);
      });

      await test.step('US6.5, AC-21, FR-034: по личной ссылке третьей брони — «Брони нет», без имени отменившего', async () => {
        await openSecretLink(devicePage, thirdLink);
        const main = devicePage.getByRole('main');
        await expect(
          main.getByText(t('reservations.link.notFound'), { exact: true }),
        ).toBeVisible();
        await expect(main.getByRole('button')).toHaveCount(0);
        for (const hidden of [third, guestName, admin.displayName]) {
          await expect(main).not.toContainText(hidden);
        }
        await devicePage.waitForLoadState('networkidle');
        expect(deviceRequests.splice(0)).toEqual(['G-4']);
        expect(guestRequests, 'открытая страница гостя сама ничего не запрашивает').toEqual([]);
      });
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});

test.describe('US7: брони при удалении профиля', () => {
  // T087 · User Story 7 (US7.3; FR-046; AC-14). Временный ребёнок общей семьи — CH-2 от admin,
  // управляющий `accessOwner`; дарящий — `parseMember1`. Участник не удаляется: E-10 исчерпан
  // бюджетом (R-16), удаление участника проверяют тесты API (T083).
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1…G-5, 0 × L-14, 0 × W-6, 0 × RM-2.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('US7.3, AC-14, FR-046: admin удаляет ребёнка — брони его желания в «Мои брони» дарящего нет, сообщения о ней нет', async ({
    page,
    openContext,
  }) => {
    const { accessOwner, parseMember1 } = readSharedFamily();
    const run = uniqueSuffix();
    const childName = `E2E ребёнок брони ${run}`;
    const wishTitle = `Конструктор ${run}`;
    const wishlistTitle = `Вишлист удаляемого ${run}`;
    let childId = '';

    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    const giverPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
    ).newPage();
    await Promise.all([page.goto('/'), adminPage.goto('/'), giverPage.goto('/')]);

    try {
      await test.step('подготовка: временный ребёнок, его вишлист открыт `parseMember1`', async () => {
        const created = await createChildViaApi(adminPage, {
          displayName: childName,
          managerProfileId: await familyProfileIdViaApi(adminPage, accessOwner.displayName),
        });
        childId = created.id;
        const scope = { profileId: childId };
        const [wish] = await createWishesViaApi(page, [{ title: wishTitle }], scope);
        const wishlist = await createWishlistViaApi(page, wishlistTitle, undefined, scope);
        await addWishesViaApi(page, wishlist.id, [wish?.id ?? ''], scope);
        await shareWishlistViaApi(
          page,
          wishlist.id,
          [await familyProfileIdViaApi(page, parseMember1.displayName)],
          scope,
        );
        await openShared(giverPage, wishlist.id, wishlistTitle);
      });

      await test.step('`parseMember1` бронирует: бронь — в «Мои брони»', async () => {
        const row = rowOf(giverPage, wishTitle);
        await row.getByRole('button', { name: reserveLabel(wishTitle), exact: true }).click();
        await expectMine(row, wishTitle);
        await openMyReservations(giverPage);
        await expect(rowOf(giverPage, wishTitle)).toHaveCount(1);
        await expect(
          rowOf(giverPage, wishTitle).getByText(ownerText(childName), { exact: true }),
        ).toBeVisible();
      });

      await test.step('US7.3, FR-046: admin удаляет ребёнка — диалог и страница о брони не сообщают', async () => {
        await adminPage.reload();
        const row = childRow(adminPage, childName);
        await row
          .getByRole('button', { name: t('family.children.delete.action'), exact: true })
          .click();
        const dialog = adminPage.getByRole('alertdialog', {
          name: t('family.children.delete.confirmTitle').replace('{{name}}', childName),
        });
        // Текст диалога — ровно прежний, из F8.
        await expect(dialog.getByRole('paragraph')).toHaveText([
          t('family.children.delete.confirmText'),
        ]);
        const response = adminPage.waitForResponse(
          (candidate) =>
            candidate.request().method() === 'DELETE' &&
            new URL(candidate.url()).pathname === `/api/family/children/${childId}`,
        );
        await dialog
          .getByRole('button', { name: t('family.children.delete.confirm'), exact: true })
          .click();
        const answer = await response;
        expect(answer.status(), 'ответ CH-5').toBe(204);
        await expect(row).toHaveCount(0);
        await expect(adminPage.getByRole('main')).not.toContainText(/брон/i);
      });

      await test.step('US7.3, AC-14: в «Мои брони» дарящего желания нет, сообщения нет', async () => {
        await openMyReservations(giverPage);
        const main = giverPage.getByRole('main');
        // `openMyReservations` дождался ответа RS-2: отсутствие строки — не загрузка.
        await expect(rowOf(giverPage, wishTitle)).toHaveCount(0);
        await expect(main).not.toContainText(run);
        await expect(main.getByRole('status')).toHaveText('');
        await expect(main.getByRole('alert')).toHaveCount(0);
      });
    } finally {
      if (childId) await deleteChildIfPresentViaApi(adminPage, childId);
      await cancelMyReservationsViaApi(giverPage, run);
    }
  });
});

const MOBILE_VIEWPORT = { width: 360, height: 740 };
const GUEST_RESERVATION_PATH = '/api/public/reservation';
const TITLE_MAX = 200;
const GUEST_NAME_MAX = 50;

// Название 200 символов: без мест переноса и из слов.
function longWord(prefix: string, run: string): string {
  return `${prefix}${run}${'длинноеназваниебезпробелов'.repeat(8)}`.slice(0, TITLE_MAX);
}

function longPhrase(prefix: string, run: string): string {
  return `${prefix} ${run} ${'длинное название '.repeat(12)}`
    .slice(0, TITLE_MAX - 1)
    .trim()
    .padEnd(TITLE_MAX, 'я');
}

const BROWSER_LOCALES = { ru: 'ru-RU', en: 'en-US' } as const;

// Дата брони в строке — по локали (N-UX-05). Пробелы Playwright приводит к одному виду.
async function expectReservedAt(scope: Locator, language: Language, locale: string) {
  const value = (await scope.getByRole('time').getAttribute('datetime')) ?? '';
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  await expect(
    scope.getByText(
      translate(language, 'reservations.reservedAt').replace(
        '{{date}}',
        date.format(new Date(value)),
      ),
      { exact: true },
    ),
  ).toBeVisible();
}

// Диалог отмены с клавиатуры: фокус — на «Не отменять», `Tab` — на «Отменить бронь», `Enter`.
// Кнопки целиком, страница без прокрутки.
async function confirmWithKeyboard(page: Page, title: string, language: Language) {
  const { dialog, submit, back } = cancelDialog(page, language);
  await expect(back).toBeFocused();
  const text = dialog.getByText(title, { exact: true });
  for (const key of ['back', 'submit'] as const) {
    await expectRowButtonFits(dialog, text, translate(language, `reservations.confirm.${key}`));
  }
  await expectNoHorizontalScroll(page);
  await page.keyboard.press('Tab');
  await expect(submit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
}

test.describe('SC-013, SC-014: доступность и 360 px', () => {
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  // T088 · SC-014, FR-052, AC-20, N-UX-02: страницы участников. `/s` и `/s/reservation` — в
  // сценарии T089 гостя, на той же ссылке.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1…G-5, 0 × L-14, 0 × W-6, 0 × RM-2.
  test('SC-014, FR-052, AC-20, N-UX-02: вишлист с бронями у получателя, admin и управляющего, диалог отмены, «Мои брони» с пометкой — 0 нарушений WCAG 2.1 AA', async ({
    page,
    openContext,
  }) => {
    const { admin, parseMember1, parseMember2, accessOwnerChild } = readSharedFamily();
    const child = { profileId: accessOwnerChild.id };
    const run = uniqueSuffix();
    const wishlistTitle = `Доступный вишлист ${run}`;
    const childTitle = `Доступный вишлист ребёнка ${run}`;
    const [mine, taken, free] = [`Кружка ${run}`, `Шарф ${run}`, `Книга ${run}`] as const;
    const [childTaken, childFree] = [`Кубик ${run}`, `Пазл ${run}`] as const;
    const full = { url: `https://shop.example.test/cup?run=${run}`, price: '10', currency: 'EUR' };
    const ownIds = { wishlists: [] as string[], wishes: [] as string[] };
    const childIds = { wishlists: [] as string[], wishes: [] as string[] };

    const giverPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
    ).newPage();
    const secondPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })
    ).newPage();
    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    await Promise.all([page.goto('/'), giverPage.goto('/'), secondPage.goto('/')]);

    try {
      const profileId = (name: string) => familyProfileIdViaApi(page, name);
      const giverId = await profileId(parseMember1.displayName);
      const wishes = await createWishesViaApi(page, [
        { title: free },
        { title: taken },
        { title: mine, ...full, store: 'Магазин' },
      ]);
      ownIds.wishes.push(...wishes.map(({ id }) => id));
      const [, takenId = '', mineId = ''] = ownIds.wishes;
      const wishlist = await createWishlistViaApi(page, wishlistTitle);
      ownIds.wishlists.push(wishlist.id);
      await addWishesViaApi(page, wishlist.id, ownIds.wishes);
      await shareWishlistViaApi(page, wishlist.id, [
        giverId,
        await profileId(parseMember2.displayName),
        await profileId(admin.displayName),
      ]);
      const childWishes = await createWishesViaApi(
        page,
        [{ title: childFree }, { title: childTaken }],
        child,
      );
      childIds.wishes.push(...childWishes.map(({ id }) => id));
      const childList = await createWishlistViaApi(page, childTitle, undefined, child);
      childIds.wishlists.push(childList.id);
      await addWishesViaApi(page, childList.id, childIds.wishes, child);
      await shareWishlistViaApi(page, childList.id, [giverId], child);
      await reserveViaApi(giverPage, mineId);
      await reserveViaApi(secondPage, takenId);
      await reserveViaApi(giverPage, childIds.wishes[1] ?? '');

      await test.step('`/shared/:wishlistId` у получателя: своя бронь, «Занято», свободное желание, диалог отмены', async () => {
        await openShared(giverPage, wishlist.id, wishlistTitle);
        await expectMine(rowOf(giverPage, mine), mine);
        await expectTaken(rowOf(giverPage, taken));
        await expectFree(rowOf(giverPage, free), free);
        await expectNoViolations(giverPage);
        await rowOf(giverPage, mine)
          .getByRole('button', { name: cancelLabel(mine), exact: true })
          .click();
        const { dialog, back } = cancelDialog(giverPage);
        await expect(dialog).toBeVisible();
        await expectNoViolations(giverPage);
        await back.click();
      });

      await test.step('`/shared/:wishlistId` у admin: имена дарящих', async () => {
        await openShared(adminPage, wishlist.id, wishlistTitle);
        await expect(takenByText(rowOf(adminPage, mine), parseMember1.displayName)).toBeVisible();
        await expect(takenByText(rowOf(adminPage, taken), parseMember2.displayName)).toBeVisible();
        await expectNoViolations(adminPage);
      });

      await test.step('`/profiles/:profileId/wishlists/:wishlistId` у управляющего', async () => {
        await page.goto(profilePath(accessOwnerChild.id, `wishlists/${childList.id}`));
        await expect(takenByText(rowOf(page, childTaken), parseMember1.displayName)).toBeVisible();
        await expect(
          rowOf(page, childFree).getByRole('button', {
            name: reserveLabel(childFree),
            exact: true,
          }),
        ).toBeVisible();
        await expectNoViolations(page);
      });

      await test.step('`/reservations` с пометкой «изменено»', async () => {
        await updateWishViaApi(page, mineId, {
          title: mine,
          ...full,
          price: '12',
          store: 'Магазин',
        });
        await openMyReservations(giverPage);
        await expect(
          rowOf(giverPage, mine).getByText(t('reservations.mark.changed'), { exact: true }),
        ).toBeVisible();
        await expectNoViolations(giverPage);
      });
    } finally {
      await cancelMyReservationsViaApi(giverPage, run);
      await cancelMyReservationsViaApi(secondPage, run);
      await deleteWishlistsViaApi(page, childIds.wishlists, child);
      await deleteWishesViaApi(page, childIds.wishes, child);
      await deleteWishlistsViaApi(page, ownIds.wishlists);
      await deleteWishesViaApi(page, ownIds.wishes);
    }
  });

  // T089 · US1.7, SC-013, AC-20, N-UX-01, N-UX-05, P-18: участники. Язык — подмена E-2
  // (`routeProfileLanguage`): профили не меняются.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1…G-5, 0 × L-14, 0 × W-6, 0 × RM-2.
  test('US1.7, SC-013, AC-20, N-UX-01, N-UX-05, P-18: участники при 360 px на ru и en — название 200 символов без горизонтальной прокрутки, кнопки целиком; бронь и отмена с клавиатуры, дата по языку', async ({
    page,
    openContext,
  }) => {
    const { admin, parseMember1, parseMember2, accessOwnerChild } = readSharedFamily();
    const child = { profileId: accessOwnerChild.id };
    const run = uniqueSuffix();
    const wishlistTitle = longWord('Вишлист', run);
    const childListTitle = longPhrase('Вишлист ребёнка', run);
    const wordTitle = longWord('Подарок', run);
    const phraseTitle = longPhrase('Подарок', run);
    const childWord = longWord('Игрушка', run);
    const childPhrase = longPhrase('Игрушка', run);
    const ownIds = { wishlists: [] as string[], wishes: [] as string[] };
    const childIds = { wishlists: [] as string[], wishes: [] as string[] };

    const mobile = async (storageState: string) =>
      (await openContext({ storageState, viewport: MOBILE_VIEWPORT })).newPage();
    const giverPage = await mobile(SHARED_PARSE_MEMBER_1_STATE);
    const secondPage = await mobile(SHARED_PARSE_MEMBER_2_STATE);
    const adminPage = await mobile(SHARED_ADMIN_STATE);
    const managerPage = await mobile(SHARED_ACCESS_OWNER_STATE);
    await Promise.all([page.goto('/'), giverPage.goto('/'), secondPage.goto('/')]);

    try {
      await test.step('подготовка', async () => {
        const profileId = (name: string) => familyProfileIdViaApi(page, name);
        const giverId = await profileId(parseMember1.displayName);
        const wishes = await createWishesViaApi(page, [
          { title: phraseTitle },
          {
            title: wordTitle,
            url: `https://shop.example.test/${'a'.repeat(300)}`,
            price: '1234.50',
            currency: 'EUR',
            store: 'м'.repeat(100),
          },
        ]);
        ownIds.wishes.push(...wishes.map(({ id }) => id));
        const wishlist = await createWishlistViaApi(page, wishlistTitle);
        ownIds.wishlists.push(wishlist.id);
        await addWishesViaApi(page, wishlist.id, ownIds.wishes);
        await shareWishlistViaApi(page, wishlist.id, [
          giverId,
          await profileId(parseMember2.displayName),
          await profileId(admin.displayName),
        ]);
        const childWishes = await createWishesViaApi(
          page,
          [{ title: childPhrase }, { title: childWord }],
          child,
        );
        childIds.wishes.push(...childWishes.map(({ id }) => id));
        const childList = await createWishlistViaApi(page, childListTitle, undefined, child);
        childIds.wishlists.push(childList.id);
        await addWishesViaApi(page, childList.id, childIds.wishes, child);
        await shareWishlistViaApi(page, childList.id, [giverId], child);
        await reserveViaApi(secondPage, ownIds.wishes[0] ?? '');
        await reserveViaApi(giverPage, childIds.wishes[0] ?? '');
      });
      const [wishlistId = ''] = ownIds.wishlists;

      for (const language of ['ru', 'en'] as const) {
        const tr = (key: string) => translate(language, key);
        const row = rowOf(giverPage, wordTitle);
        const reserve = row.getByRole('button', {
          name: reserveLabel(wordTitle, language),
          exact: true,
        });
        const cancel = row.getByRole('button', {
          name: cancelLabel(wordTitle, language),
          exact: true,
        });
        const titleText = (scope: Locator) => scope.getByText(wordTitle, { exact: true });

        await test.step(`${language}: получатель бронирует с клавиатуры`, async () => {
          for (const target of [giverPage, adminPage, managerPage]) {
            await routeProfileLanguage(target, language);
          }
          await openShared(giverPage, wishlistId, wishlistTitle);
          await expect(giverPage.locator('html')).toHaveAttribute('lang', language);
          await expect(
            rowOf(giverPage, phraseTitle).getByText(tr('reservations.taken'), { exact: true }),
          ).toBeVisible();
          await expectRowButtonFits(
            row,
            titleText(row),
            tr('reservations.reserve'),
            reserveLabel(wordTitle, language),
          );
          await expectNoHorizontalScroll(giverPage);

          await tabTo(giverPage, reserve, '«Забронировать»');
          await giverPage.keyboard.press('Enter');
          await expect(cancel).toBeFocused();
          const state = row.getByText(tr('reservations.mine'), { exact: true });
          for (const neighbour of [titleText(row), state]) {
            await expectRowButtonFits(
              row,
              neighbour,
              tr('reservations.cancel'),
              cancelLabel(wordTitle, language),
            );
          }
          await expectNoHorizontalScroll(giverPage);
        });

        await test.step(`${language}: admin и управляющий — имя дарящего и действия`, async () => {
          await openShared(adminPage, wishlistId, wishlistTitle);
          await expect(
            takenByText(rowOf(adminPage, wordTitle), parseMember1.displayName, { language }),
          ).toBeVisible();
          await expectNoHorizontalScroll(adminPage);

          await managerPage.goto(
            profilePath(accessOwnerChild.id, `wishlists/${childIds.wishlists[0] ?? ''}`),
          );
          const taken = rowOf(managerPage, childPhrase);
          const state = takenByText(taken, parseMember1.displayName, { language });
          await expect(state).toBeVisible();
          await expectRowButtonFits(taken, state, tr('wishlists.view.removeWish'));
          const free = rowOf(managerPage, childWord);
          const reserveButton = free.getByRole('button', {
            name: reserveLabel(childWord, language),
            exact: true,
          });
          for (const neighbour of [
            free.getByText(childWord, { exact: true }),
            free.getByRole('button', { name: tr('wishlists.view.removeWish'), exact: true }),
          ]) {
            await expectRowButtonFits(
              free,
              neighbour,
              tr('reservations.reserve'),
              reserveLabel(childWord, language),
            );
          }
          await expectRowButtonFits(free, reserveButton, tr('wishlists.view.removeWish'));
          await expectNoHorizontalScroll(managerPage);
        });

        await test.step(`${language}: «Мои брони» — дата и цена по языку, кнопка целиком`, async () => {
          await openMyReservations(giverPage, language);
          await expectReservedAt(row, language, language);
          const price = new Intl.NumberFormat(language, { style: 'currency', currency: 'EUR' });
          await expect(row.getByText(price.format(1234.5), { exact: true })).toBeVisible();
          for (const neighbour of [titleText(row), row.getByRole('time')]) {
            await expectRowButtonFits(
              row,
              neighbour,
              tr('reservations.cancel'),
              cancelLabel(wordTitle, language),
            );
          }
          await expectNoHorizontalScroll(giverPage);
        });

        // Отмена с клавиатуры: `ru` — в вишлисте, `en` — в «Мои брони».
        await test.step(`${language}: отмена с клавиатуры`, async () => {
          if (language === 'ru') await openShared(giverPage, wishlistId, wishlistTitle);
          await tabTo(giverPage, cancel, '«Отменить»');
          await giverPage.keyboard.press(language === 'ru' ? 'Enter' : 'Space');
          await confirmWithKeyboard(giverPage, wordTitle, language);
          await expect(giverPage.getByRole('main').getByRole('status')).toHaveText(
            tr('reservations.cancelled'),
          );
          if (language === 'ru') {
            await expect(reserve).toBeFocused();
          } else {
            await expect(row).toHaveCount(0);
            await expect(giverPage.getByRole('heading', { level: 1 })).toBeFocused();
          }
          await expectNoHorizontalScroll(giverPage);
        });
      }
    } finally {
      await cancelMyReservationsViaApi(giverPage, run);
      await cancelMyReservationsViaApi(secondPage, run);
      await deleteWishlistsViaApi(page, childIds.wishlists, child);
      await deleteWishesViaApi(page, childIds.wishes, child);
      await deleteWishlistsViaApi(page, ownIds.wishlists);
      await deleteWishesViaApi(page, ownIds.wishes);
    }
  });

  // T088, T089 · US3.11, SC-013, SC-014, AC-20, N-UX-01, N-UX-02, N-UX-05, P-18: гость. Язык и
  // локаль дат — браузера. Бронь создана на `ru`, отменена по личной ссылке на `en`.
  // Расход лимитов: 1 × L-14 у `accessOwner`; 8 × G- (R-16), из них 1 × G-3: `ru` — G-1, G-2, G-3,
  // личная ссылка G-4; `en` в новом контексте — G-1, G-2, личная ссылка G-4, G-5. Раскрытый блок
  // «Мои брони в этом браузере» получает ответ G-4 личной ссылки подменой `route` — до API запрос
  // не доходит. 0 × E-1, 0 × E-10, 0 × B-1, 0 × W-6, 0 × RM-2.
  test('US3.11, SC-013, SC-014, AC-20, N-UX-01, N-UX-02, N-UX-05, P-18: гость при 360 px на ru и en — название 200 и имя 50 символов без горизонтальной прокрутки, кнопки целиком; бронь и отмена с клавиатуры, даты и цены по локали; `/s` и `/s/reservation` — 0 нарушений WCAG 2.1 AA', async ({
    page,
    openContext,
  }) => {
    const { admin, parseMember1 } = readSharedFamily();
    const run = uniqueSuffix();
    const wishlistTitle = longWord('Вишлист', run);
    const freeTitle = longWord('Подарок', run);
    const takenTitle = longPhrase('Подарок', run);
    const guestName = `Гость${run}${'я'.repeat(GUEST_NAME_MAX)}`.slice(0, GUEST_NAME_MAX);
    expect(guestName).toHaveLength(GUEST_NAME_MAX);
    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    let link: SecretLink = { url: '' };
    let personalLink: SecretLink = { url: '' };
    let reservationBody = '';

    const giverPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
    ).newPage();
    const adminPage = await (
      await openContext({ storageState: SHARED_ADMIN_STATE, viewport: MOBILE_VIEWPORT })
    ).newPage();
    await Promise.all([page.goto('/'), giverPage.goto('/')]);

    try {
      await test.step('подготовка: ссылка (1 × L-14), одно желание занято участником', async () => {
        const wishes = await createWishesViaApi(page, [
          { title: takenTitle },
          {
            title: freeTitle,
            url: `https://shop.example.test/${'a'.repeat(300)}`,
            price: '1234.50',
            currency: 'EUR',
            store: 'м'.repeat(100),
          },
        ]);
        wishIds.push(...wishes.map(({ id }) => id));
        const wishlist = await createWishlistViaApi(page, wishlistTitle);
        wishlistIds.push(wishlist.id);
        await addWishesViaApi(page, wishlist.id, wishIds);
        await shareWishlistViaApi(page, wishlist.id, [
          await familyProfileIdViaApi(page, parseMember1.displayName),
          await familyProfileIdViaApi(page, admin.displayName),
        ]);
        await reserveViaApi(giverPage, wishIds[0] ?? '');
        link = await issueGuestLink(page, wishlist.id);
      });

      for (const language of ['ru', 'en'] as const) {
        const tr = (key: string) => translate(language, key);
        const locale = BROWSER_LOCALES[language];
        const guestContext = await openContext({ locale, viewport: MOBILE_VIEWPORT });
        const requests = recordGuestRequests(guestContext);
        const guestPage = await guestContext.newPage();
        const main = guestPage.getByRole('main');
        const row = guestRow(guestPage, freeTitle);
        const title = row.getByText(freeTitle, { exact: true });
        const price = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
        const reserveName = reserveLabel(freeTitle, language);
        const cancelName = cancelLabel(freeTitle, language);
        const nameField = row.getByLabel(tr('reservations.guest.name'), { exact: true });
        const close = row.getByRole('button', {
          name: tr('reservations.guest.close'),
          exact: true,
        });

        await test.step(`${language}: «/s» — свободное желание, форма с клавиатуры`, async () => {
          await openGuestWishlist(guestPage, link, wishlistTitle);
          await expect(guestPage.locator('html')).toHaveAttribute('lang', language);
          await expect(row.getByText(price.format(1234.5), { exact: true })).toBeVisible();
          await expectRowButtonFits(row, title, tr('reservations.reserve'), reserveName);
          for (const key of ['showTaken', 'browserList'] as const) {
            await expectRowButtonFits(
              main,
              main.getByText(tr('reservations.guest.ownerWarning'), { exact: true }).first(),
              tr(`reservations.guest.${key}`),
            );
          }
          await expectNoHorizontalScroll(guestPage);

          await tabTo(
            guestPage,
            row.getByRole('button', { name: reserveName, exact: true }),
            '«Забронировать»',
          );
          await guestPage.keyboard.press('Enter');
          await expect(nameField).toBeFocused();
          await guestPage.keyboard.type(guestName);
          for (const neighbour of [
            row.getByText(tr('reservations.guest.nameNotice'), { exact: true }),
            nameField,
          ]) {
            await expectRowButtonFits(row, neighbour, tr('reservations.reserve'), reserveName);
            await expectRowButtonFits(row, neighbour, tr('reservations.guest.close'));
          }
          await expectNoHorizontalScroll(guestPage);
        });

        if (language === 'ru') {
          await test.step('ru: «Показать занятые» при открытой форме — 0 нарушений WCAG 2.1 AA', async () => {
            await showTakenButton(guestPage, language).focus();
            await guestPage.keyboard.press('Enter');
            await expect(
              guestRow(guestPage, takenTitle).getByText(tr('reservations.taken'), { exact: true }),
            ).toBeVisible();
            await expect(nameField).toHaveValue(guestName);
            await expectNoHorizontalScroll(guestPage);
            await expectNoViolations(guestPage);
          });

          await test.step('ru: бронь с клавиатуры — личная ссылка в строке, «Скрыть ссылку»', async () => {
            await tabTo(guestPage, nameField, 'имя гостя');
            await guestPage.keyboard.press('Enter');
            const field = row.getByLabel(tr('reservations.guest.linkLabel'), { exact: true });
            await expect(field).toBeFocused();
            personalLink = { url: await field.inputValue() };
            const hint = row.getByText(tr('reservations.guest.linkHint'), { exact: true });
            for (const key of ['copyLink', 'hideLink'] as const) {
              await expectRowButtonFits(row, hint, tr(`reservations.guest.${key}`));
            }
            await expectNoHorizontalScroll(guestPage);
            await expectNoViolations(guestPage);

            await tabTo(
              guestPage,
              row.getByRole('button', { name: tr('reservations.guest.hideLink'), exact: true }),
              '«Скрыть ссылку»',
            );
            await guestPage.keyboard.press('Enter');
            await expect(showLinkButton(row, language)).toBeFocused();
            const state = row.getByText(tr('reservations.mine'), { exact: true });
            const cancel = row.getByRole('button', { name: cancelName, exact: true });
            for (const neighbour of [title, state, cancel]) {
              await expectRowButtonFits(row, neighbour, tr('reservations.guest.showLink'));
            }
            await expectRowButtonFits(row, state, tr('reservations.cancel'), cancelName);
            await expectNoHorizontalScroll(guestPage);
            await guestPage.waitForLoadState('networkidle');
            expect(requests.splice(0)).toEqual(['G-1', 'G-2', 'G-3']);
          });

          await test.step('ru: admin — имя гостя 50 символов, метка «гость», «Отменить» и диалог', async () => {
            await openShared(adminPage, wishlistIds[0] ?? '', wishlistTitle);
            const adminRow = rowOf(adminPage, freeTitle);
            const state = takenByText(adminRow, guestName, { guest: true });
            await expect(state).toBeVisible();
            await expectRowButtonFits(adminRow, state, t('reservations.cancel'), cancelName);
            await expectNoHorizontalScroll(adminPage);
            await expectNoViolations(adminPage);
            await adminRow.getByRole('button', { name: cancelName, exact: true }).click();
            const { dialog, back } = cancelDialog(adminPage);
            for (const key of ['back', 'submit'] as const) {
              await expectRowButtonFits(
                dialog,
                dialog.getByText(guestName, { exact: true }),
                t(`reservations.confirm.${key}`),
              );
            }
            await expectNoHorizontalScroll(adminPage);
            await back.click();
          });
        } else {
          await test.step('en: «Закрыть» и «Показать занятые» с клавиатуры — гостевая бронь другого браузера «Занято»', async () => {
            await tabTo(guestPage, close, '«Закрыть»');
            await guestPage.keyboard.press('Enter');
            await expect(row.getByRole('button', { name: reserveName, exact: true })).toBeFocused();
            await showTakenButton(guestPage, language).focus();
            await guestPage.keyboard.press('Enter');
            for (const item of [freeTitle, takenTitle]) {
              await expect(
                guestRow(guestPage, item).getByText(tr('reservations.taken'), { exact: true }),
              ).toBeVisible();
            }
            await expect(showTakenButton(guestPage, language)).toBeFocused();
            await expect(main).not.toContainText(guestName);
            await expectNoHorizontalScroll(guestPage);
            await guestPage.waitForLoadState('networkidle');
            expect(requests.splice(0)).toEqual(['G-1', 'G-2']);
          });
        }

        await test.step(`${language}: «/s/reservation» — дата и цена по локали, кнопка целиком, 0 нарушений WCAG 2.1 AA`, async () => {
          const linkPage = await guestContext.newPage();
          const linkMain = linkPage.getByRole('main');
          const answer = linkPage.waitForResponse(
            (response) => new URL(response.url()).pathname === GUEST_RESERVATION_PATH,
          );
          await openSecretLink(linkPage, personalLink);
          reservationBody = await (await answer).text();
          await expect(linkPage.locator('html')).toHaveAttribute('lang', language);
          const linkTitle = linkMain.getByText(freeTitle, { exact: true });
          await expect(linkTitle).toBeVisible();
          await expectReservedAt(linkMain, language, locale);
          await expect(linkMain.getByText(price.format(1234.5), { exact: true })).toBeVisible();
          for (const neighbour of [linkTitle, linkMain.getByRole('time')]) {
            await expectRowButtonFits(linkMain, neighbour, tr('reservations.cancel'), cancelName);
          }
          await expectNoHorizontalScroll(linkPage);
          await expectNoViolations(linkPage);
          if (language === 'ru') {
            expect(requests.splice(0)).toEqual(['G-4']);
            await linkPage.close();
            return;
          }

          await test.step('en: отмена с клавиатуры', async () => {
            await tabTo(
              linkPage,
              linkMain.getByRole('button', { name: cancelName, exact: true }),
              '«Отменить»',
            );
            await linkPage.keyboard.press('Enter');
            await confirmWithKeyboard(linkPage, freeTitle, language);
            await expect(linkMain.getByRole('status')).toHaveText(tr('reservations.cancelled'));
            await expect(linkMain.getByRole('heading', { level: 1 })).toBeFocused();
            await expectNoHorizontalScroll(linkPage);
            await expectNoViolations(linkPage);
            await linkPage.waitForLoadState('networkidle');
            expect(requests.splice(0)).toEqual(['G-4', 'G-5']);
          });
        });

        if (language === 'ru') {
          await test.step('ru: раскрытый блок «Мои брони в этом браузере» (ответ G-4 — подмена, 0 × G-)', async () => {
            let replayed = 0;
            await guestContext.route(`**${GUEST_RESERVATION_PATH}`, async (route) => {
              replayed += 1;
              await route.fulfill({ contentType: 'application/json', body: reservationBody });
            });
            const block = main.locator('section.guest-reservations');
            const toggle = block.getByRole('button', {
              name: tr('reservations.guest.browserList'),
              exact: true,
            });
            await tabTo(guestPage, toggle, '«Мои брони в этом браузере»');
            await guestPage.keyboard.press('Enter');
            await expect(toggle).toHaveAttribute('aria-expanded', 'true');
            const item = block.getByRole('listitem');
            await expect(item).toHaveCount(1);
            await expectReservedAt(item, language, locale);
            const itemTitle = item.getByText(freeTitle, { exact: true });
            const cancel = item.getByRole('button', { name: cancelName, exact: true });
            for (const neighbour of [itemTitle, item.getByRole('time'), cancel]) {
              await expectRowButtonFits(item, neighbour, tr('reservations.guest.showLink'));
            }
            await expectRowButtonFits(item, itemTitle, tr('reservations.cancel'), cancelName);
            await expectNoHorizontalScroll(guestPage);
            await expectNoViolations(guestPage);
            expect({ requests: requests.splice(0), replayed }).toEqual({
              requests: ['G-4'],
              replayed: 1,
            });
          });
        }
        await guestPage.close();
      }
    } finally {
      await cancelMyReservationsViaApi(giverPage, run);
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});
