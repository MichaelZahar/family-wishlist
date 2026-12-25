import type { Locator, Page } from '@playwright/test';

import { expectNoViolations, tabTo } from './support/a11y.ts';
import { ageWishlist, serverDate, waitOutDayChange } from './support/age-wishlist.ts';
import {
  expect,
  expectNoHorizontalScroll,
  expectRowButtonFits,
  LANGUAGE,
  routeProfileLanguage,
  t,
  test,
  uniqueSuffix,
} from './support/app.ts';
import { translate, type Language } from './support/i18n.ts';
import {
  cancelReservationsViaApi,
  ownReservationIdViaApi,
  reserveViaApi,
} from './support/reservations.ts';
import {
  readSharedFamily,
  SHARED_ACCESS_OWNER_STATE,
  SHARED_EMPTY_POOL_STATE,
  SHARED_PARSE_MEMBER_1_STATE,
} from './support/shared-family.ts';
import { createWishesViaApi, deleteWishesViaApi } from './support/wishes.ts';
import {
  addWishesViaApi,
  createEventViaApi,
  createWishlistViaApi,
  deleteEventsViaApi,
  deleteWishlistsViaApi,
  familyProfileIdViaApi,
  listItems,
  shareWishlistViaApi,
} from './support/wishlists.ts';

// F9 · История подарков (specs/011-gift-history). Проект `history` идёт после `reservations`: владелец —
// `accessOwner`, дарящий — `parseMember1`; пустой архив — `emptyPoolMember`, только чтение (R-16).
// Списки аккаунтов проверяются по названию. Сценарий удаляет свои вишлисты, события, желания и брони.
//
// Событие — «сегодня» + 30 дней, день архива — «сегодня» + 37; дату приближает `ageWishlist` (R-15):
// напоминаний (0–14 дней) нет ни до, ни после сдвига.
//
// Расход лимитов файла (R-16), всё — у `accessOwner`: 2 × L-12, 3 × L-7, 5 × L-5, 4 × W-5;
// 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1…G-5, 0 × L-14, 0 × W-4, 0 × L-8, 0 × L-13, 0 × W-6, 0 × RM-2,
// 0 × FD-1, 0 × FD-3.

const EVENT_IN_DAYS = 30;
const ARCHIVE_IN_DAYS = EVENT_IN_DAYS + 7;

function rowOf(page: Page, title: string): Locator {
  return listItems(page).filter({ hasText: title });
}

function longDate(date: string, language: Language = LANGUAGE): string {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(language, { timeZone: 'UTC', dateStyle: 'long' }).format(
    Date.UTC(year, month - 1, day),
  );
}

function archivesOnText(date: string, language: Language = LANGUAGE): string {
  return translate(language, 'history.archive.on').replace('{{date}}', longDate(date, language));
}

// Отметка «Подарено» в области `scope`: элемент ровно с этим текстом.
function giftedMark(scope: Page | Locator, language: Language = LANGUAGE): Locator {
  return scope.getByText(translate(language, 'history.gifted'), { exact: true });
}

// Слова о брони и подарке: до архива владелец не видит ни одного (FR-022).
const RESERVATION_WORDS = /забронир|занят|брон|подар/i;
// Ключи броней во всех ответах контракта F6 и имена того же.
const RESERVATION_KEY = /reserv|guest|giver|taken|^state$/i;

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, nested]) => [key, ...keysOf(nested)]);
}

interface ApiAnswer {
  path: string;
  body: unknown;
}

// Все ответы API страницы. `visit` открывает адрес и ждёт, пока страница загрузит данные: тела
// читаются до следующей навигации.
function recordAnswers(page: Page) {
  const answers: ApiAnswer[] = [];
  let pending: Promise<void>[] = [];
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (!path.startsWith('/api/') || response.request().method() !== 'GET') return;
    pending.push(
      response.json().then((body: unknown) => {
        answers.push({ path, body });
      }),
    );
  });
  return {
    async visit(path: string) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await Promise.all(pending);
      pending = [];
    },
    take: () => answers.splice(0),
  };
}

// Ответы владельцу: ни запроса броней, ни ключа, ни имени дарящего. Имя законно только в составе семьи
// (E-4) и в списке получателей (L-11).
function expectNoReservationData(answers: ApiAnswer[], paths: string[], giverName: string) {
  const seen = answers.map(({ path }) => path);
  for (const path of paths) expect(seen, 'ответ прочитан').toContain(path);
  for (const { path, body } of answers) {
    expect(path).not.toMatch(/reservation/);
    expect(
      keysOf(body).filter((key) => RESERVATION_KEY.test(key)),
      `ключи броней в ответе ${path}`,
    ).toEqual([]);
    if (path === '/api/family/members' || path.endsWith('/access')) continue;
    expect(JSON.stringify(body).includes(giverName), `имя дарящего в ответе ${path}`).toBe(false);
  }
}

// `gifted` желания во всех ответах, где оно есть.
function giftedValues(answers: ApiAnswer[], wishId: string): unknown[] {
  const find = (value: unknown): unknown[] => {
    if (Array.isArray(value)) return value.flatMap(find);
    if (typeof value !== 'object' || value === null) return [];
    const item = value as Record<string, unknown>;
    if (item.id === wishId) return [item.gifted];
    return Object.values(item).flatMap(find);
  };
  return answers.flatMap(({ body }) => find(body));
}

interface HistoryIds {
  wishes: string[];
  wishlists: string[];
  events: string[];
  reservations: string[];
}

interface HistoryTitles {
  free: string;
  booked: string;
  wishlist: string;
  other: string;
  event: string;
}

interface HistoryFixture {
  freeId: string;
  bookedId: string;
  wishlistId: string;
  otherId: string;
}

// Вишлист с событием «сегодня» + 30 и двумя желаниями открыт `parseMember1`, он бронирует второе;
// другой вишлист — без события и желаний: в нём проверяется выбор из пула. `ids` заполняются по ходу:
// очистка знает и о данных прерванной подготовки.
async function prepare(
  page: Page,
  giverPage: Page,
  titles: HistoryTitles,
  ids: HistoryIds,
): Promise<HistoryFixture> {
  const wishes = await createWishesViaApi(page, [{ title: titles.free }, { title: titles.booked }]);
  ids.wishes.push(...wishes.map(({ id }) => id));
  const [freeId = '', bookedId = ''] = ids.wishes;
  const event = await createEventViaApi(page, {
    type: 'custom',
    title: titles.event,
    date: serverDate(EVENT_IN_DAYS),
    yearly: false,
  });
  ids.events.push(event.id);
  const { id: wishlistId } = await createWishlistViaApi(page, titles.wishlist, event.id);
  ids.wishlists.push(wishlistId);
  const { id: otherId } = await createWishlistViaApi(page, titles.other);
  ids.wishlists.push(otherId);
  await addWishesViaApi(page, wishlistId, [freeId, bookedId]);
  await shareWishlistViaApi(page, wishlistId, [
    await familyProfileIdViaApi(page, readSharedFamily().parseMember1.displayName),
  ]);
  await reserveViaApi(giverPage, bookedId);
  ids.reservations.push(await ownReservationIdViaApi(giverPage, wishlistId, bookedId));
  return { freeId, bookedId, wishlistId, otherId };
}

async function cleanUp(page: Page, giverPage: Page, ids: HistoryIds) {
  await cancelReservationsViaApi(giverPage, ids.reservations);
  await deleteWishlistsViaApi(page, ids.wishlists);
  await deleteEventsViaApi(page, ids.events);
  await deleteWishesViaApi(page, ids.wishes);
}

const emptyIds = (): HistoryIds => ({ wishes: [], wishlists: [], events: [], reservations: [] });

test.describe('US1–US3: архив владельца и «Подарено»', () => {
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  // T035 · US1.1, US2.1, US2.7, US3.1. Расход лимитов: 1 × L-12, 2 × L-7, 2 × L-5, 2 × W-5.
  test('US1.1, US2.1, US2.7, US3.1, AC-1, FR-016, FR-020, FR-022, FR-026, FR-028: за день до архива о брони ни слова; в день архива — «Архив», «Подарено» без имени, правок нет, подаренное не выбрать', async ({
    page,
    openContext,
  }) => {
    test.setTimeout(90_000);
    await waitOutDayChange(90_000);
    const giverName = readSharedFamily().parseMember1.displayName;
    const run = uniqueSuffix();
    const titles: HistoryTitles = {
      free: `Фонарь ${run}`,
      booked: `Рюкзак ${run}`,
      wishlist: `Юбилейный вишлист ${run}`,
      other: `Новый вишлист ${run}`,
      event: `Юбилей ${run}`,
    };
    const ids = emptyIds();
    const giverPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
    ).newPage();
    await Promise.all([page.goto('/'), giverPage.goto('/')]);

    try {
      const fixture = await prepare(page, giverPage, titles, ids);
      const { freeId, bookedId, wishlistId, otherId } = fixture;
      const main = page.getByRole('main');
      const recorder = recordAnswers(page);
      const visit = (path: string) => recorder.visit(path);
      const rowText = async (title: string) =>
        (await rowOf(page, title).innerText()).replace(title, '').trim();
      // Страницы владельца, где видно желание, и ответы, которые они обязаны прочитать.
      const wishPaths = [
        '/api/wishes',
        `/api/wishes/${bookedId}`,
        `/api/wishes/${freeId}`,
        `/api/wishlists/${wishlistId}`,
        `/api/wishlists/${wishlistId}/wishes`,
        `/api/wishlists/${otherId}/pool`,
        '/api/wishlists/archive',
      ];

      await test.step('US1.1, US3.1, FR-006, FR-022: за день до архива вишлист активен, назван завтрашний день архива; пул, желания, вишлист и выбор из пула у забронированного и свободного одинаковы', async () => {
        await ageWishlist(wishlistId, ARCHIVE_IN_DAYS - 1);

        await visit('/wishlists');
        const listRow = rowOf(page, titles.wishlist);
        await expect(listRow).toHaveCount(1);
        await expect(
          listRow.getByText(archivesOnText(serverDate(1)), { exact: true }),
        ).toBeVisible();

        await visit('/wishlists/archive');
        await expect(
          page.getByRole('heading', { level: 1, name: t('history.archive.title'), exact: true }),
        ).toBeVisible();
        await expect(rowOf(page, titles.wishlist)).toHaveCount(0);

        await visit(`/wishlists/${wishlistId}`);
        await expect(main.getByText(archivesOnText(serverDate(1)), { exact: true })).toBeVisible();
        await expect(main.getByText(t('history.archive.mark'), { exact: true })).toHaveCount(0);
        // «Исключить» есть у обоих: состав ещё меняется.
        for (const title of [titles.booked, titles.free]) {
          await expect(
            rowOf(page, title).getByRole('button', {
              name: t('wishlists.view.removeWish'),
              exact: true,
            }),
          ).toBeEnabled();
        }
        expect(await rowText(titles.booked)).toBe(await rowText(titles.free));
        expect(await main.innerText()).not.toMatch(RESERVATION_WORDS);

        await visit('/wishes');
        await expect(rowOf(page, titles.booked)).toHaveCount(1);
        expect(await rowText(titles.booked)).toBe(await rowText(titles.free));
        expect(await rowText(titles.booked)).not.toMatch(RESERVATION_WORDS);

        const wishView = async (wishId: string, title: string) => {
          await visit(`/wishes/${wishId}`);
          await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
          return (await main.innerText()).replace(title, '');
        };
        const bookedView = await wishView(bookedId, titles.booked);
        expect(bookedView).toBe(await wishView(freeId, titles.free));
        expect(bookedView).not.toMatch(RESERVATION_WORDS);

        await visit(`/wishlists/${otherId}/add`);
        for (const title of [titles.booked, titles.free]) {
          await expect(page.getByRole('checkbox', { name: title, exact: true })).toBeEnabled();
        }
        expect(await rowText(titles.booked)).toBe(await rowText(titles.free));

        const answers = recorder.take();
        expectNoReservationData(answers, wishPaths, giverName);
        // `gifted` забронированного — `false` во всех ответах: W-1, W-3, L-6, L-9.
        expect(giftedValues(answers, bookedId)).toEqual([false, false, false, false]);
      });

      await test.step('US1.1, FR-026: в день архива вишлиста нет среди активных; он — в «Архиве» с названием и датой события', async () => {
        await ageWishlist(wishlistId, 1);

        await visit('/wishlists');
        await expect(rowOf(page, titles.other)).toHaveCount(1);
        await expect(rowOf(page, titles.wishlist)).toHaveCount(0);

        await main.getByRole('link', { name: t('history.archive.link'), exact: true }).click();
        await expect(page).toHaveURL('/wishlists/archive');
        const row = rowOf(page, titles.wishlist);
        await expect(row).toHaveCount(1);
        await expect(row).toContainText(`${titles.event} · ${longDate(serverDate(-7))}`);
        await expect(rowOf(page, titles.other)).toHaveCount(0);
        await row.getByRole('link', { name: titles.wishlist, exact: true }).click();
        await expect(page).toHaveURL(`/wishlists/${wishlistId}`);
      });

      await test.step('US2.1, FR-016, FR-028: архивный вишлист — «Подарено» только у забронированного, без имени; изменить нельзя, удалить и отозвать доступ можно', async () => {
        await visit(`/wishlists/${wishlistId}`);
        await expect(main.getByText(t('history.archive.mark'), { exact: true })).toBeVisible();
        await expect(main).toContainText(`${titles.event} · ${longDate(serverDate(-7))}`);

        await expect(giftedMark(rowOf(page, titles.booked))).toHaveCount(1);
        expect(await rowText(titles.free)).toBe('');
        expect(await rowText(titles.booked)).toBe(t('history.gifted'));

        // Кнопок ровно две, ссылок правки нет.
        const buttons = main.getByRole('button');
        await expect(buttons).toHaveText([
          t('wishlists.view.delete'),
          t('wishlists.access.revoke'),
        ]);
        await expect(main.getByRole('checkbox')).toHaveCount(0);
        for (const key of ['addWishes', 'edit'] as const) {
          await expect(
            main.getByRole('link', { name: t(`wishlists.view.${key}`), exact: true }),
          ).toHaveCount(0);
        }

        for (const path of ['add', 'edit']) {
          await visit(`/wishlists/${wishlistId}/${path}`);
          await expect(main.getByRole('alert')).toHaveText(t('errors.wishlistArchived'));
          await expect(main.getByRole('button')).toHaveCount(0);
          await expect(main.getByRole('textbox')).toHaveCount(0);
          await expect(
            main.getByRole('link', { name: t('wishlists.add.backToWishlist'), exact: true }),
          ).toBeVisible();
        }
      });

      await test.step('US2.1, FR-016: в пуле и на странице желания — «Подарено» только у забронированного', async () => {
        await visit('/wishes');
        await expect(rowOf(page, titles.booked)).toHaveCount(1);
        expect(await rowText(titles.booked)).toBe(t('history.gifted'));
        expect(await rowText(titles.free)).toBe('');

        await visit(`/wishes/${bookedId}`);
        await expect(giftedMark(main)).toBeVisible();
        await visit(`/wishes/${freeId}`);
        await expect(page.getByRole('heading', { level: 1, name: titles.free })).toBeVisible();
        await expect(giftedMark(main)).toHaveCount(0);
      });

      await test.step('US2.7, FR-020: в другом вишлисте флажок подаренного недоступен и описан, свободное добавляется', async () => {
        await visit(`/wishlists/${otherId}/add`);
        const gifted = page.getByRole('checkbox', { name: titles.booked, exact: true });
        await expect(gifted).toBeDisabled();
        await expect(gifted).not.toBeChecked();
        await expect(gifted).toHaveAccessibleDescription(t('history.gifted'));
        const free = page.getByRole('checkbox', { name: titles.free, exact: true });
        await expect(free).toBeEnabled();
        await expect(free).toHaveAccessibleDescription('');
      });

      await test.step('FR-016, FR-022: в ответах после архива — только `gifted`, без имени и данных брони', () => {
        const answers = recorder.take();
        expectNoReservationData(answers, wishPaths, giverName);
        const values = giftedValues(answers, bookedId);
        expect(values.length).toBeGreaterThanOrEqual(4);
        expect(new Set(values)).toEqual(new Set([true]));
        expect(new Set(giftedValues(answers, freeId))).toEqual(new Set([false]));
      });

      await test.step('US2.7, FR-020: добавленное свободное желание — в другом вишлисте', async () => {
        const free = page.getByRole('checkbox', { name: titles.free, exact: true });
        await free.click();
        await expect(free).toBeChecked();
        await page.getByRole('button', { name: t('wishlists.add.submit'), exact: true }).click();
        await expect(page).toHaveURL(`/wishlists/${otherId}`);
        await expect(rowOf(page, titles.free)).toHaveCount(1);
        await expect(rowOf(page, titles.booked)).toHaveCount(0);
      });
    } finally {
      await cleanUp(page, giverPage, ids);
    }
  });

  // T035 · US1.10, SC-011 (P-48). Язык — подмена E-2, профили не меняются. Расход лимитов: 1 × L-12,
  // 1 × L-7, 3 × L-5, 2 × W-5.
  test('US1.10, US1.7, AC-13, SC-011, N-UX-01, N-UX-02, N-UX-04, N-UX-05: «Архив» владельца при 360 px на ru и en — без прокрутки, кнопки целиком, даты по языку, 0 нарушений WCAG 2.1 AA; отзыв доступа и удаление с клавиатуры', async ({
    page,
    openContext,
  }) => {
    test.setTimeout(120_000);
    await waitOutDayChange(120_000);
    const giverName = readSharedFamily().parseMember1.displayName;
    const run = uniqueSuffix();
    // Предел названий — 200 символов, с участком без мест переноса.
    const long = (head: string) =>
      `${head} ${run} ${'оченьдлинноеназвание'.repeat(10)}`.slice(0, 200);
    const titles: HistoryTitles = {
      free: `Мяч ${run}`,
      booked: long('Велосипед'),
      wishlist: long('Летний вишлист'),
      other: `Осенний вишлист ${run}`,
      event: long('Лето'),
    };
    const ids = emptyIds();
    const viewport = { width: 360, height: 740 };
    const giverPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
    ).newPage();
    const emptyPage = await (
      await openContext({ storageState: SHARED_EMPTY_POOL_STATE, viewport })
    ).newPage();
    await page.setViewportSize(viewport);
    await Promise.all([page.goto('/'), giverPage.goto('/')]);
    const main = page.getByRole('main');

    // Страница загружена на нужном языке, помещается в 360 px и проходит axe.
    async function check(target: Page, language: Language) {
      await target.waitForLoadState('networkidle');
      await expect(target.locator('html')).toHaveAttribute('lang', language);
      await expect(target.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
      await expectNoHorizontalScroll(target);
      await expectNoViolations(target);
    }

    async function setLanguage(target: Page, language: Language) {
      await target.unrouteAll({ behavior: 'wait' });
      await routeProfileLanguage(target, language);
    }

    try {
      const { bookedId, wishlistId, otherId } = await prepare(page, giverPage, titles, ids);
      await ageWishlist(wishlistId, ARCHIVE_IN_DAYS - 1);

      for (const language of ['ru', 'en'] as const) {
        await test.step(`${language}, FR-006: активный вишлист — день архива по языку`, async () => {
          await setLanguage(page, language);
          const text = archivesOnText(serverDate(1), language);
          await page.goto('/wishlists');
          await expect(rowOf(page, titles.wishlist).getByText(text, { exact: true })).toBeVisible();
          await check(page, language);
          await page.goto(`/wishlists/${wishlistId}`);
          await expect(main.getByText(text, { exact: true })).toBeVisible();
          await check(page, language);
        });
      }

      await ageWishlist(wishlistId, 1);

      for (const language of ['ru', 'en'] as const) {
        const tr = (key: string) => translate(language, key);

        await test.step(`${language}, FR-026: пустой «Архив» у \`emptyPoolMember\``, async () => {
          await setLanguage(emptyPage, language);
          await emptyPage.goto('/wishlists/archive');
          await expect(
            emptyPage.getByRole('main').getByText(tr('history.archive.empty'), { exact: true }),
          ).toBeVisible();
          await check(emptyPage, language);
        });

        await test.step(`${language}, US1.10: «Вишлисты» → «Архив» → вишлист только с клавиатуры`, async () => {
          await setLanguage(page, language);
          await page.goto('/wishlists');
          const archiveLink = main.getByRole('link', {
            name: tr('history.archive.link'),
            exact: true,
          });
          await expect(archiveLink).toBeVisible();
          await check(page, language);
          await tabTo(page, archiveLink, '«Архив»');
          await page.keyboard.press('Enter');
          await expect(page).toHaveURL('/wishlists/archive');
          await expect(
            page.getByRole('heading', { level: 1, name: tr('history.archive.title'), exact: true }),
          ).toBeVisible();

          const row = rowOf(page, titles.wishlist);
          await expect(row).toHaveCount(1);
          await expect(
            row.getByText(longDate(serverDate(-7), language), { exact: true }),
          ).toBeVisible();
          await check(page, language);
          await tabTo(
            page,
            row.getByRole('link', { name: titles.wishlist, exact: true }),
            'вишлист архива',
          );
          await page.keyboard.press('Enter');
          await expect(page).toHaveURL(`/wishlists/${wishlistId}`);
        });

        await test.step(`${language}, SC-011: архивный вишлист — данные и кнопки целиком`, async () => {
          await expect(main.getByText(tr('history.archive.mark'), { exact: true })).toBeVisible();
          await expect(
            main.getByText(longDate(serverDate(-7), language), { exact: true }),
          ).toBeVisible();
          await expect(giftedMark(rowOf(page, titles.booked), language)).toBeVisible();
          const recipient = rowOf(page, giverName);
          await expectRowButtonFits(
            recipient,
            recipient.getByText(giverName, { exact: true }),
            tr('wishlists.access.revoke'),
          );
          await expectRowButtonFits(
            main,
            main.getByText(tr('history.archive.mark'), { exact: true }),
            tr('wishlists.view.delete'),
          );
          await check(page, language);
        });

        await test.step(`${language}, SC-011: отказ правки, подаренное желание, выбор из пула`, async () => {
          for (const path of ['add', 'edit']) {
            await page.goto(`/wishlists/${wishlistId}/${path}`);
            await expect(main.getByRole('alert')).toHaveText(tr('errors.wishlistArchived'));
            await check(page, language);
          }
          await page.goto(`/wishes/${bookedId}`);
          await expect(giftedMark(main, language)).toBeVisible();
          await check(page, language);

          await page.goto('/wishes');
          await expect(giftedMark(rowOf(page, titles.booked), language)).toBeVisible();
          await check(page, language);

          await page.goto(`/wishlists/${otherId}/add`);
          await expect(
            page.getByRole('checkbox', { name: titles.booked, exact: true }),
          ).toBeDisabled();
          await expect(giftedMark(rowOf(page, titles.booked), language)).toBeVisible();
          await check(page, language);
        });
      }

      await test.step('US1.7, US1.10, FR-029: с клавиатуры — отзыв доступа и удаление; возврат в «Архив», отметка остаётся', async () => {
        const tr = (key: string) => translate('en', key);
        await page.goto(`/wishlists/${wishlistId}`);
        const revoke = rowOf(page, giverName).getByRole('button', {
          name: tr('wishlists.access.revoke'),
          exact: true,
        });
        await expect(revoke).toBeVisible();
        await tabTo(page, revoke, '«Отозвать доступ»');
        await page.keyboard.press('Enter');
        await expect(
          main.getByText(tr('wishlists.access.noRecipients'), { exact: true }),
        ).toBeVisible();
        await expect(revoke).toHaveCount(0);
        // Мягкая проверка: при отказе остальные шаги выполняются, сценарий всё равно красный.
        await expect
          .soft(main.getByRole('heading', { name: tr('wishlists.access.recipients'), exact: true }))
          .toBeFocused();

        await page.reload();
        const remove = main.getByRole('button', { name: tr('wishlists.view.delete'), exact: true });
        await expect(remove).toBeVisible();
        await tabTo(page, remove, '«Удалить»');
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('alertdialog', { name: tr('wishlists.delete.confirmTitle') });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText(tr('wishlists.delete.confirmText'))).toBeVisible();
        await check(page, 'en');
        await tabTo(
          page,
          dialog.getByRole('button', { name: tr('wishlists.delete.confirm'), exact: true }),
          'подтверждение удаления',
        );
        await page.keyboard.press('Enter');
        await expect(page).toHaveURL('/wishlists/archive');
        await expect(
          page.getByRole('heading', { level: 1, name: tr('history.archive.title'), exact: true }),
        ).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expect(rowOf(page, titles.wishlist)).toHaveCount(0);

        await page.goto(`/wishes/${bookedId}`);
        await expect(giftedMark(main, 'en')).toBeVisible();
      });
    } finally {
      await cleanUp(page, giverPage, ids);
    }
  });
});
