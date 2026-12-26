import type { Locator, Page, Request } from '@playwright/test';

import { expectNoViolations, tabTo } from './support/a11y.ts';
import { ageWishlist, serverDate, waitOutDayChange } from './support/age-wishlist.ts';
import {
  expect,
  expectNoHorizontalScroll,
  expectRowButtonFits,
  LANGUAGE,
  openSecretLink,
  readSecretLink,
  routeProfileLanguage,
  t,
  test,
  uniqueSuffix,
  type SecretLink,
} from './support/app.ts';
import { profilePath } from './support/children.ts';
import { translate, type Language } from './support/i18n.ts';
import {
  cancelReservationsViaApi,
  ownReservationIdViaApi,
  recordGuestRequests,
  reserveLabel,
  reserveViaApi,
} from './support/reservations.ts';
import {
  readSharedFamily,
  SHARED_ACCESS_OWNER_STATE,
  SHARED_ADMIN_STATE,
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
// Расход лимитов файла (R-16). У `accessOwner`: 3 × L-12, 6 × L-7, 8 × L-5, 6 × W-5, 1 × L-14.
// Гость (US4, US5) — 7 × G-: 2 × G-1, 1 × G-3, 3 × G-4, 1 × G-5.
// 0 × E-1, 0 × E-10, 0 × B-1, 0 × W-4, 0 × L-8, 0 × L-13, 0 × W-6, 0 × RM-2, 0 × FD-1, 0 × FD-3.

const EVENT_IN_DAYS = 30;
const ARCHIVE_IN_DAYS = EVENT_IN_DAYS + 7;

const MOBILE_VIEWPORT = { width: 360, height: 740 };

// Предел названий — 200 символов, с участком без мест переноса.
function longTitle(head: string, run: string): string {
  return `${head} ${run} ${'оченьдлинноеназвание'.repeat(10)}`.slice(0, 200);
}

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
// читаются до следующей навигации. Перед ней ждут и запросы перехода внутри приложения:
// `networkidle` их не учитывает.
function recordAnswers(page: Page) {
  const answers: ApiAnswer[] = [];
  let pending: Promise<void>[] = [];
  const inFlight = new Set<Request>();
  const isApiRead = (request: Request) =>
    new URL(request.url()).pathname.startsWith('/api/') && request.method() === 'GET';
  page.on('request', (request) => {
    if (isApiRead(request)) inFlight.add(request);
  });
  page.on('requestfinished', (request) => inFlight.delete(request));
  page.on('requestfailed', (request) => inFlight.delete(request));
  page.on('response', (response) => {
    if (!isApiRead(response.request())) return;
    const path = new URL(response.url()).pathname;
    pending.push(
      response.json().then((body: unknown) => {
        answers.push({ path, body });
      }),
    );
  });
  async function settle() {
    await expect.poll(() => inFlight.size, 'запросы API завершены').toBe(0);
    await Promise.all(pending);
    pending = [];
  }
  return {
    async visit(path: string) {
      await settle();
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await settle();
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
        await expect(giftedMark(rowOf(page, titles.booked))).toBeVisible();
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
    const titles: HistoryTitles = {
      free: `Мяч ${run}`,
      booked: longTitle('Велосипед', run),
      wishlist: longTitle('Летний вишлист', run),
      other: `Осенний вишлист ${run}`,
      event: longTitle('Лето', run),
    };
    const ids = emptyIds();
    const giverPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
    ).newPage();
    const emptyPage = await (
      await openContext({ storageState: SHARED_EMPTY_POOL_STATE, viewport: MOBILE_VIEWPORT })
    ).newPage();
    await page.setViewportSize(MOBILE_VIEWPORT);
    await Promise.all([page.goto('/'), giverPage.goto('/')]);
    const main = page.getByRole('main');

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

// «Не подарил(а): {название}» — доступное имя кнопки.
function notGiftedLabel(title: string, language: Language): string {
  return translate(language, 'history.notGifted.label').replace('{{title}}', title);
}

function notGiftedButton(scope: Page | Locator, title: string, language: Language): Locator {
  return scope.getByRole('button', { name: notGiftedLabel(title, language), exact: true });
}

// Диалог «Не подарил(а)» с клавиатуры: кнопки целиком, 0 нарушений; `back` — отказ, `submit` — снятие.
async function answerNotGifted(
  target: Page,
  scope: Locator,
  title: string,
  language: Language,
  answer: 'back' | 'submit',
) {
  const tr = (key: string) => translate(language, `history.notGifted.${key}`);
  const open = notGiftedButton(scope, title, language);
  await tabTo(target, open, '«Не подарил(а)»');
  await target.keyboard.press('Enter');
  const dialog = target.getByRole('alertdialog', { name: tr('title') });
  await expect(dialog.getByText(tr('text'), { exact: true })).toBeVisible();
  for (const key of ['back', 'submit']) {
    await expectRowButtonFits(dialog, dialog.getByText(title, { exact: true }), tr(key));
  }
  await check(target, language);
  await expect(dialog.getByRole('button', { name: tr('back'), exact: true })).toBeFocused();
  if (answer === 'submit') {
    await target.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: tr('submit'), exact: true })).toBeFocused();
  }
  await target.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  if (answer === 'back') {
    await expect(open).toBeFocused();
    return;
  }
  await expect(target.getByRole('main').getByRole('status')).toHaveText(tr('done'));
  await expect(target.getByRole('heading', { level: 1 })).toBeFocused();
}

test.describe('US4, US5: архив у получателя и гостя, «Не подарил(а)»', () => {
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  // T052, T053 · US4.1, US4.3–US4.5, US5.1–US5.3, SC-005, SC-011 (P-48). Вишлист `accessOwner` открыт
  // `parseMember1` (бронирует) и admin; вишлист `accessOwnerChild` — по ссылке, бронирует гость: одна
  // ссылка и одна бронь на обе истории. Язык участников — подмена E-2, гостя — локаль браузера.
  // Расход лимитов: 1 × L-12, 3 × L-7, 3 × L-5, 2 × W-5, 1 × L-14 (вишлист ребёнка — тоже запросы
  // `accessOwner`); 7 × G-: бронь — G-1, G-3; ссылка после архива — G-1; личная ссылка — G-4 (`ru`),
  // G-4 и G-5 (`en`), повтор — G-4. Бронь гостя, если сценарий прерван до G-5, остаётся у удалённого
  // желания, как в US3 `reservations.spec.ts`.
  test('US4.1, US4.3–US4.5, US5.1–US5.3, AC-6, AC-8, FR-010, FR-017, FR-032, FR-033, FR-036, SC-005, SC-011, N-UX-01, N-UX-02: архив читают получатель, admin и управляющий, имя — у admin и управляющего; ссылка гостя недействительна; «Не подарил(а)» участника и гостя освобождает желания; 360 px, ru и en, клавиатура, 0 нарушений WCAG 2.1 AA', async ({
    page,
    openContext,
  }) => {
    test.setTimeout(180_000);
    await waitOutDayChange(180_000);
    const { parseMember1, admin, accessOwnerChild } = readSharedFamily();
    const giverName = parseMember1.displayName;
    const childScope = { profileId: accessOwnerChild.id };
    const run = uniqueSuffix();
    const wishTitle = longTitle('Самокат', run);
    const childWishTitle = longTitle('Конструктор', run);
    const wishlistTitle = longTitle('Зимний вишлист', run);
    const childWishlistTitle = `Детский вишлист ${run}`;
    const nextTitle = `Следующий вишлист ${run}`;
    const eventTitle = `Зима ${run}`;
    const guestName = `Гость-даритель ${run}`.slice(0, 50);
    const childWish = { price: '1234.50', currency: 'EUR', store: `Лавка ${run}` };
    const ids = emptyIds();
    const childIds = emptyIds();
    let link: SecretLink = { url: '' };
    let personalLink: SecretLink = { url: '' };

    const mobile = { viewport: MOBILE_VIEWPORT };
    const giverPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE, ...mobile })
    ).newPage();
    const adminPage = await (
      await openContext({ storageState: SHARED_ADMIN_STATE, ...mobile })
    ).newPage();
    const emptyPage = await (
      await openContext({ storageState: SHARED_EMPTY_POOL_STATE, ...mobile })
    ).newPage();
    const guestContext = await openContext(mobile);
    const guestRequests = recordGuestRequests(guestContext);
    const guestPage = await guestContext.newPage();
    const deviceContext = await openContext({ ...mobile, locale: 'en-US' });
    const deviceRequests = recordGuestRequests(deviceContext);
    const devicePage = await deviceContext.newPage();
    await page.setViewportSize(MOBILE_VIEWPORT);
    await Promise.all([page.goto('/'), giverPage.goto('/')]);
    const main = page.getByRole('main');
    const giverMain = giverPage.getByRole('main');
    const adminMain = adminPage.getByRole('main');

    try {
      const { wishId, wishlistId, childWishlistId } =
        await test.step('подготовка: бронь участника и бронь гостя, вишлисты стареют до дня архива (1 × L-14, 1 × G-3)', async () => {
          const event = {
            type: 'custom',
            title: eventTitle,
            date: serverDate(EVENT_IN_DAYS),
            yearly: false,
          } as const;
          const [wish] = await createWishesViaApi(page, [{ title: wishTitle }]);
          const wishId = wish?.id ?? '';
          ids.wishes.push(wishId);
          const { id: eventId } = await createEventViaApi(page, event);
          ids.events.push(eventId);
          const { id: wishlistId } = await createWishlistViaApi(page, wishlistTitle, eventId);
          ids.wishlists.push(wishlistId);
          await addWishesViaApi(page, wishlistId, [wishId]);
          await shareWishlistViaApi(page, wishlistId, [
            await familyProfileIdViaApi(page, giverName),
            await familyProfileIdViaApi(page, admin.displayName),
          ]);
          await reserveViaApi(giverPage, wishId);
          ids.reservations.push(await ownReservationIdViaApi(giverPage, wishlistId, wishId));

          const [created] = await createWishesViaApi(
            page,
            [
              {
                title: childWishTitle,
                url: `https://shop.example.test/item?run=${run}`,
                ...childWish,
              },
            ],
            childScope,
          );
          childIds.wishes.push(created?.id ?? '');
          const childEvent = await createEventViaApi(page, event, childScope);
          childIds.events.push(childEvent.id);
          const { id: childWishlistId } = await createWishlistViaApi(
            page,
            childWishlistTitle,
            childEvent.id,
            childScope,
          );
          childIds.wishlists.push(childWishlistId);
          await addWishesViaApi(page, childWishlistId, childIds.wishes, childScope);

          await page.goto(profilePath(accessOwnerChild.id, `wishlists/${childWishlistId}`));
          await page
            .getByRole('button', { name: t('wishlists.access.link.issue'), exact: true })
            .click();
          link = await readSecretLink(page, t('wishlists.access.link.panelLink'));

          await openSecretLink(guestPage, link);
          const row = guestPage.locator('li.shared-wish-row').filter({ hasText: childWishTitle });
          const reserve = row.getByRole('button', {
            name: reserveLabel(childWishTitle),
            exact: true,
          });
          await reserve.click();
          await row.getByLabel(t('reservations.guest.name'), { exact: true }).fill(guestName);
          await reserve.click();
          const field = row.getByLabel(t('reservations.guest.linkLabel'), { exact: true });
          await expect(field).toBeFocused();
          personalLink = { url: await field.inputValue() };
          expect(guestRequests.splice(0)).toEqual(['G-1', 'G-3']);

          await ageWishlist(wishlistId, ARCHIVE_IN_DAYS);
          await ageWishlist(childWishlistId, ARCHIVE_IN_DAYS);
          return { wishId, wishlistId, childWishlistId };
        });

      await test.step('US4.3, AC-8, FR-010: гость по ссылке — страница недействительной ссылки без данных вишлиста', async () => {
        await openSecretLink(guestPage, link);
        const guestMain = guestPage.getByRole('main');
        await expect(
          guestMain.getByRole('heading', { level: 1, name: t('guest.invalid.title'), exact: true }),
        ).toBeVisible();
        await expect(guestMain.getByText(t('guest.invalid.text'), { exact: true })).toBeVisible();
        for (const hidden of [childWishTitle, childWishlistTitle, t('history.gifted')]) {
          await expect(guestMain).not.toContainText(hidden);
        }
        await check(guestPage, 'ru');
        expect(guestRequests.splice(0)).toEqual(['G-1']);
      });

      for (const language of ['ru', 'en'] as const) {
        const tr = (key: string) => translate(language, key);
        const happened = `${eventTitle} · ${longDate(serverDate(-7), language)}`;
        const archiveLink = (scope: Locator) =>
          scope.getByRole('link', { name: tr('history.archive.link'), exact: true });
        const giftedSection = (target: Page) =>
          target.getByRole('region', { name: tr('history.my.title'), exact: true });

        await test.step(`${language}: язык страниц`, async () => {
          for (const target of [page, giverPage, adminPage, emptyPage]) {
            await setLanguage(target, language);
          }
        });

        await test.step(`${language}, FR-026, FR-036: пустые «Архив» и «Подаренные» у \`emptyPoolMember\``, async () => {
          await emptyPage.goto('/shared/archive');
          await expect(
            emptyPage.getByRole('main').getByText(tr('history.archive.empty'), { exact: true }),
          ).toBeVisible();
          await check(emptyPage, language);
          await emptyPage.goto('/reservations');
          await expect(
            giftedSection(emptyPage).getByText(tr('history.my.empty'), { exact: true }),
          ).toBeVisible();
          await check(emptyPage, language);
        });

        await test.step(`${language}, US4.1, FR-026: получатель с клавиатуры — «Открытые мне» → «Архив» → вишлист`, async () => {
          await giverPage.goto('/shared');
          await expect(archiveLink(giverMain)).toBeVisible();
          await giverPage.waitForLoadState('networkidle');
          await expect(rowOf(giverPage, wishlistTitle)).toHaveCount(0);
          await tabTo(giverPage, archiveLink(giverMain), '«Архив»');
          await giverPage.keyboard.press('Enter');
          await expect(giverPage).toHaveURL('/shared/archive');
          await expect(
            giverPage.getByRole('heading', {
              level: 1,
              name: tr('history.archive.title'),
              exact: true,
            }),
          ).toBeVisible();
          const row = rowOf(giverPage, wishlistTitle);
          await expect(row).toHaveCount(1);
          await expect(row).toContainText(happened);
          await check(giverPage, language);
          await tabTo(
            giverPage,
            row.getByRole('link', { name: wishlistTitle, exact: true }),
            'вишлист архива',
          );
          await giverPage.keyboard.press('Enter');
          await expect(giverPage).toHaveURL(`/shared/${wishlistId}`);
        });

        await test.step(`${language}, US4.1, FR-017: архивный вишлист получателя — «Вы подарили», действие — только «Не подарил(а)»`, async () => {
          const row = rowOf(giverPage, wishTitle);
          const mark = row.getByText(tr('history.giftedByYou'), { exact: true });
          await expect(mark).toBeVisible();
          await expect(
            giverMain.getByText(tr('history.archive.mark'), { exact: true }),
          ).toBeVisible();
          await expect(giverMain).toContainText(happened);
          await expect(giverMain.getByRole('button')).toHaveCount(1);
          await expectRowButtonFits(
            row,
            mark,
            tr('history.notGifted.action'),
            notGiftedLabel(wishTitle, language),
          );
          await check(giverPage, language);
        });

        await test.step(`${language}, US4.4, FR-017, SC-005: admin — «Подарено» с именем, снять чужую бронь участника нельзя`, async () => {
          await adminPage.goto('/shared/archive');
          await rowOf(adminPage, wishlistTitle)
            .getByRole('link', { name: wishlistTitle, exact: true })
            .click();
          await expect(adminPage).toHaveURL(`/shared/${wishlistId}`);
          await expect(
            rowOf(adminPage, wishTitle).getByText(`${tr('history.giftedBy')} ${giverName}`, {
              exact: true,
            }),
          ).toBeVisible();
          await expect(adminMain.getByRole('button')).toHaveCount(0);
          await check(adminPage, language);
        });

        await test.step(`${language}, US4.5, FR-017: управляющий — архив ребёнка, «Подарено» с именем гостя`, async () => {
          await page.goto(profilePath(accessOwnerChild.id, 'wishlists/archive'));
          await rowOf(page, childWishlistTitle)
            .getByRole('link', { name: childWishlistTitle, exact: true })
            .click();
          await expect(page).toHaveURL(
            profilePath(accessOwnerChild.id, `wishlists/${childWishlistId}`),
          );
          const row = rowOf(page, childWishTitle);
          const mark = row.getByText(
            `${tr('history.giftedBy')} ${guestName} ${tr('reservations.guestLabel')}`,
            { exact: true },
          );
          await expect(mark).toBeVisible();
          await expect(row.getByRole('button')).toHaveCount(1);
          await expectRowButtonFits(
            row,
            mark,
            tr('history.notGifted.action'),
            notGiftedLabel(childWishTitle, language),
          );
          await check(page, language);
        });

        await test.step(`${language}, US5.1, US5.2, FR-032, FR-036: «Мои брони» — бронь только в «Подаренных»; ${language === 'ru' ? 'отказ от подтверждения её не меняет' : '«Не подарил(а)» с клавиатуры'}`, async () => {
          await giverPage.goto('/reservations');
          const section = giftedSection(giverPage);
          const row = section.getByRole('listitem').filter({ hasText: wishTitle });
          await expect(row).toHaveCount(1);
          await giverPage.waitForLoadState('networkidle');
          // Вместе с активными — та же одна строка.
          await expect(rowOf(giverPage, wishTitle)).toHaveCount(1);
          const title = row.getByText(wishTitle, { exact: true });
          for (const neighbour of [title, row.getByRole('time')]) {
            await expectRowButtonFits(
              row,
              neighbour,
              tr('history.notGifted.action'),
              notGiftedLabel(wishTitle, language),
            );
          }
          await check(giverPage, language);
          await answerNotGifted(
            giverPage,
            row,
            wishTitle,
            language,
            language === 'ru' ? 'back' : 'submit',
          );
          await expect(rowOf(giverPage, wishTitle)).toHaveCount(language === 'ru' ? 1 : 0);
        });

        await test.step(`${language}, US5.3, FR-033, FR-037: личная ссылка после отзыва — «Вы подарили» без данных товара; ${language === 'ru' ? 'отказ от подтверждения' : 'снятие с клавиатуры на другом устройстве'}`, async () => {
          const [target, requests] =
            language === 'ru' ? [guestPage, guestRequests] : [devicePage, deviceRequests];
          const linkMain = target.getByRole('main');
          await openSecretLink(target, personalLink);
          const title = linkMain.getByText(childWishTitle, { exact: true });
          await expect(title).toBeVisible();
          const mark = linkMain.getByText(tr('history.giftedByYou'), { exact: true });
          await expect(mark).toBeVisible();
          await expect(linkMain).not.toContainText(tr('reservations.mark.unavailable'));
          await expect(linkMain).not.toContainText(childWish.store);
          await expect(linkMain).not.toContainText(guestName);
          await expect(linkMain.getByRole('link')).toHaveCount(0);
          await expect(linkMain.getByRole('button')).toHaveCount(1);
          for (const neighbour of [title, mark, linkMain.getByRole('time')]) {
            await expectRowButtonFits(
              linkMain,
              neighbour,
              tr('history.notGifted.action'),
              notGiftedLabel(childWishTitle, language),
            );
          }
          await check(target, language);
          await answerNotGifted(
            target,
            linkMain,
            childWishTitle,
            language,
            language === 'ru' ? 'back' : 'submit',
          );
          await target.waitForLoadState('networkidle');
          expect(requests.splice(0)).toEqual(language === 'ru' ? ['G-4'] : ['G-4', 'G-5']);
        });
      }

      const en = (key: string) => translate('en', key);

      await test.step('US5.3, AC-6, FR-033: повторное открытие личной ссылки — «Брони нет»; у управляющего желание без отметки', async () => {
        await openSecretLink(devicePage, personalLink);
        const linkMain = devicePage.getByRole('main');
        await expect(
          linkMain.getByText(en('reservations.link.notFound'), { exact: true }),
        ).toBeVisible();
        await expect(linkMain).not.toContainText(childWishTitle);
        await expect(linkMain.getByRole('button')).toHaveCount(0);
        await check(devicePage, 'en');
        expect(deviceRequests.splice(0)).toEqual(['G-4']);

        await page.goto(profilePath(accessOwnerChild.id, `wishlists/${childWishlistId}`));
        const row = rowOf(page, childWishTitle);
        await expect(row).toHaveCount(1);
        await page.waitForLoadState('networkidle');
        await expect(row).not.toContainText(en('history.gifted'));
        await expect(row.getByRole('button')).toHaveCount(0);
      });

      await test.step('US5.2, FR-030: в архиве получателя желание без отметки, «Забронировать» нет', async () => {
        await giverPage.goto(`/shared/${wishlistId}`);
        const row = rowOf(giverPage, wishTitle);
        await expect(row).toHaveCount(1);
        await giverPage.waitForLoadState('networkidle');
        await expect(row.getByText(en('history.giftedByYou'), { exact: true })).toHaveCount(0);
        await expect(giverMain.getByRole('button')).toHaveCount(0);
      });

      await test.step('US5.2, AC-6, FR-032: у владельца отметки нет, желание снова добавляется в вишлист', async () => {
        await page.goto(`/wishes/${wishId}`);
        await expect(page.getByRole('heading', { level: 1, name: wishTitle })).toBeVisible();
        await expect(giftedMark(main, 'en')).toHaveCount(0);

        const { id: nextId } = await createWishlistViaApi(page, nextTitle);
        ids.wishlists.push(nextId);
        await page.goto(`/wishlists/${nextId}/add`);
        const checkbox = page.getByRole('checkbox', { name: wishTitle, exact: true });
        await expect(checkbox).toBeEnabled();
        await checkbox.click();
        await expect(checkbox).toBeChecked();
        await page.getByRole('button', { name: en('wishlists.add.submit'), exact: true }).click();
        await expect(page).toHaveURL(`/wishlists/${nextId}`);
        await expect(rowOf(page, wishTitle)).toHaveCount(1);
      });
    } finally {
      await cleanUp(page, giverPage, ids);
      await deleteWishlistsViaApi(page, childIds.wishlists, childScope);
      await deleteEventsViaApi(page, childIds.events, childScope);
      await deleteWishesViaApi(page, childIds.wishes, childScope);
    }
  });
});
