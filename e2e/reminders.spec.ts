import { AxeBuilder } from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';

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
import { profileSwitcher } from './support/children.ts';
import { translate, type Language } from './support/i18n.ts';
import {
  readSharedFamily,
  SHARED_ACCESS_OWNER_STATE,
  SHARED_ADMIN_STATE,
  SHARED_PARSE_MEMBER_1_STATE,
  SHARED_PARSE_MEMBER_2_STATE,
} from './support/shared-family.ts';
import {
  createEventViaApi,
  createWishlistViaApi,
  deleteEventsViaApi,
  deleteWishlistsViaApi,
  eventDateText,
  familyProfileIdViaApi,
  listItems,
  localDate,
  shareWishlistViaApi,
  type CreatedEvent,
  type CreatedWishlist,
} from './support/wishlists.ts';

// F15 · Напоминания (specs/008-event-reminders). Роли общей семьи (research.md, R-14): владелец —
// `accessOwner`, получатель — `parseMember2`. Близкие события есть только в этом файле, сценарии
// идут по очереди и удаляют свои события и вишлисты в `finally`: счётчик получателя однозначен.
// Имя владельца не проверяется: `access.spec.ts` US6 меняет имя `accessOwner` в другом воркере
// (R-16, п. 8); его покрывают тесты API и web.
// Выход из общих сессий ЗАПРЕЩЁН: файлы `storageState` делят все воркеры.
//
// Расход лимитов (файл): 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1, 0 × L-14, 0 × W-6,
// 3 × RM-2 у `parseMember2`: US5 — 1, доступность — 2 (предел файла — 5, R-14).

const REMINDERS_API = '/api/reminders';
const WCAG_21_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
// Предел названия события и вишлиста (FR-031 и FR-005 F4).
const TITLE_MAX = 200;

// Текст с формой числа: суффикс ключа — по `Intl.PluralRules`, как у i18next.
function countText(key: string, count: number, language: Language = LANGUAGE): string {
  const suffix = new Intl.PluralRules(language).select(count);
  return translate(language, `${key}_${suffix}`).replace('{{count}}', String(count));
}

const daysLeftText = (days: number, language: Language = LANGUAGE) =>
  countText('reminders.daysLeft', days, language);

function remindersBlock(page: Page, language: Language = LANGUAGE): Locator {
  return page.getByRole('region', { name: translate(language, 'reminders.title') });
}

function reminderRow(page: Page, eventTitle: string, language: Language = LANGUAGE): Locator {
  return remindersBlock(page, language)
    .getByRole('listitem')
    .filter({ has: page.getByText(eventTitle, { exact: true }) });
}

// Доступное имя кнопки «Скрыть» (R-11).
const hideName = (eventTitle: string, language: Language = LANGUAGE) =>
  translate(language, 'reminders.hideLabel').replace('{{title}}', eventTitle);

function hideButton(page: Page, eventTitle: string): Locator {
  return remindersBlock(page).getByRole('button', { name: hideName(eventTitle), exact: true });
}

// Ответ RM-2: ожидание создаётся до нажатия.
function waitForHide(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /^\/api\/reminders\/[^/]+\/hide$/.test(new URL(response.url()).pathname),
  );
}

function navigation(page: Page, language: Language = LANGUAGE): Locator {
  return page.getByRole('navigation', { name: translate(language, 'nav.label') });
}

// Открывает страницу и ждёт ответа RM-1 и отрисовки: без этого проверка «напоминания нет» прошла
// бы до ответа. Возвращает `today` запроса.
async function openAndLoadReminders(page: Page, path: string): Promise<string | null> {
  const loaded = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && new URL(response.url()).pathname === REMINDERS_API,
  );
  await page.goto(path);
  const response = await loaded;
  expect(response.status(), 'ответ RM-1 `GET /api/reminders`').toBe(200);
  await page.waitForLoadState('networkidle');
  return new URL(response.url()).searchParams.get('today');
}

// Имя ссылки по дереву доступности Chromium: `getByRole` вычисляет имя сам и расхождение
// с браузером (пробел перед запятой, R-11) не заметит.
async function browserAccessibleName(page: Page, selector: string): Promise<unknown> {
  const session = await page.context().newCDPSession(page);
  try {
    const { result } = await session.send('Runtime.evaluate', {
      expression: `document.querySelector(${JSON.stringify(selector)})`,
    });
    if (!result.objectId) throw new Error(`нет элемента ${selector}`);
    const { nodes } = await session.send('Accessibility.getPartialAXTree', {
      objectId: result.objectId,
      fetchRelatives: false,
    });
    return nodes[0]?.name?.value;
  } finally {
    await session.detach();
  }
}

// Счётчик у «Открытые мне» (FR-017, FR-035); 0 — имя ссылки без добавлений.
async function expectReminderCount(page: Page, count: number, language: Language = LANGUAGE) {
  const shared = translate(language, 'nav.shared');
  const name = count === 0 ? shared : `${shared}, ${countText('reminders.count', count, language)}`;
  await expect(navigation(page, language).getByRole('link', { name, exact: true })).toBeVisible();
  expect(await browserAccessibleName(page, 'nav a[href="/shared"]')).toBe(name);
}

async function expectNoReminders(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: t('shared.list.title') })).toBeVisible();
  await expect(remindersBlock(page)).toHaveCount(0);
  await expectReminderCount(page, 0);
}

// Даты считаются от «сегодня» один раз за сценарий: перед самой полночью сценарий ждёт новых суток.
async function avoidMidnight() {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const left = midnight - now.getTime();
  if (left > 60_000) return;
  test.setTimeout(test.info().timeout + left + 1_000);
  await new Promise((resolve) => setTimeout(resolve, left + 1_000));
}

// Данные сценария у `accessOwner`; удаляются `remove` в `finally` (P-12).
function ownerData(page: Page) {
  const eventIds: string[] = [];
  const wishlistIds: string[] = [];
  async function createEvent(title: string, date: string, yearly = false): Promise<CreatedEvent> {
    const event = await createEventViaApi(page, { type: 'custom', title, date, yearly });
    eventIds.push(event.id);
    return event;
  }
  async function createWishlist(title: string, eventId: string): Promise<CreatedWishlist> {
    const wishlist = await createWishlistViaApi(page, title, eventId);
    wishlistIds.push(wishlist.id);
    return wishlist;
  }
  return {
    createEvent,
    createWishlist,
    async create(
      label: string,
      date: string,
      yearly = false,
    ): Promise<{ event: CreatedEvent; wishlist: CreatedWishlist }> {
      const run = uniqueSuffix();
      const event = await createEvent(`F15 событие ${label} ${run}`, date, yearly);
      const wishlist = await createWishlist(`F15 вишлист ${label} ${run}`, event.id);
      return { event, wishlist };
    },
    async remove() {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteEventsViaApi(page, eventIds);
    },
  };
}

// L-13: отзыв доступа получателя.
async function revokeShareViaApi(page: Page, wishlistId: string, profileId: string) {
  const status = await page.evaluate(
    async (path) => (await fetch(path, { method: 'DELETE', credentials: 'include' })).status,
    `/api/wishlists/${encodeURIComponent(wishlistId)}/shares/${encodeURIComponent(profileId)}`,
  );
  expect(status, 'ответ L-13 `DELETE /api/wishlists/:wishlistId/shares/:profileId`').toBe(204);
}

// Названия предельной длины: одно слово и слова через пробел.
function longWord(prefix: string): string {
  return `${prefix}${uniqueSuffix()}${'длинноеназваниебезпробелов'.repeat(8)}`.slice(0, TITLE_MAX);
}

function longPhrase(prefix: string): string {
  return `${prefix} ${uniqueSuffix()} ${'длинное название '.repeat(12)}`
    .slice(0, TITLE_MAX - 1)
    .trim()
    .padEnd(TITLE_MAX, 'я');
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

// SC-010: 0 нарушений любого уровня. В отчёт — правило, уровень и селекторы узлов.
async function expectNoViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(
    violations.map(({ id, impact, nodes }) => ({
      rule: id,
      impact,
      targets: nodes.map((node) => node.target.join(' ')),
    })),
    'нарушения WCAG 2.1 AA на `/shared`',
  ).toEqual([]);
}

test.describe.serial('F15: напоминания', () => {
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  let recipientId = '';

  test.beforeEach(async ({ page }) => {
    await avoidMidnight();
    await page.goto('/');
    recipientId = await familyProfileIdViaApi(page, readSharedFamily().parseMember2.displayName);
  });

  // T026 · US1 (сценарии 1, 2, 4, 5).
  test('US1 (AC-1, AC-2, AC-3, FR-012, FR-017, SC-001): за 14 дней — счётчик на `/wishes` и `/shared`, напоминание, вишлист за ≤ 2 действия; в день события — «сегодня»; за 15 дней — нет', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const recipientPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })
    ).newPage();

    try {
      const near = await data.create('через 14 дней', localDate({ days: 14 }));
      const far = await data.create('через 15 дней', localDate({ days: 15 }));
      for (const { wishlist } of [near, far]) {
        await shareWishlistViaApi(page, wishlist.id, [recipientId]);
      }

      await test.step('AC-1, FR-017: `/wishes` — счётчик 1; событие через 15 дней не считается', async () => {
        await openAndLoadReminders(recipientPage, '/wishes');
        await expectReminderCount(recipientPage, 1);
      });

      await test.step('SC-001, FR-012: действие 1 — «Открытые мне»: напоминание с датой, «через 14 дней» и ссылкой', async () => {
        await navigation(recipientPage)
          .getByRole('link', {
            name: `${t('nav.shared')}, ${countText('reminders.count', 1)}`,
            exact: true,
          })
          .click();
        await expect(recipientPage).toHaveURL('/shared');
        const row = reminderRow(recipientPage, near.event.title);
        await expect(row).toHaveCount(1);
        await expect(row).toContainText(
          `${eventDateText(near.event.date, false)} · ${daysLeftText(14)}`,
        );
        await expectReminderCount(recipientPage, 1);
      });

      await test.step('AC-3, FR-004: события через 15 дней в блоке нет, его вишлист — в списке', async () => {
        await expect(remindersBlock(recipientPage).getByRole('listitem')).toHaveCount(1);
        await expect(remindersBlock(recipientPage)).not.toContainText(far.event.title);
        await expect(
          listItems(recipientPage).getByRole('link', { name: far.wishlist.title, exact: true }),
        ).toHaveCount(1);
      });

      await test.step('SC-001: действие 2 — ссылка напоминания открывает вишлист', async () => {
        await reminderRow(recipientPage, near.event.title)
          .getByRole('link', { name: near.wishlist.title, exact: true })
          .click();
        await expect(recipientPage).toHaveURL(`/shared/${near.wishlist.id}`);
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: near.wishlist.title }),
        ).toBeVisible();
      });

      await test.step('AC-2, R-EVT-03: событие сегодня — «сегодня», счётчик 2', async () => {
        const today = await data.create('сегодня', localDate({}));
        await shareWishlistViaApi(page, today.wishlist.id, [recipientId]);
        await openAndLoadReminders(recipientPage, '/shared');
        await expect(reminderRow(recipientPage, today.event.title)).toContainText(
          `${eventDateText(today.event.date, false)} · ${t('reminders.today')}`,
        );
        await expect(remindersBlock(recipientPage).getByRole('listitem')).toHaveCount(2);
        await expectReminderCount(recipientPage, 2);
      });
    } finally {
      await data.remove();
    }
  });

  // T034 · US2 (сценарий 2).
  test('US2 (AC-5, FR-002): напоминание есть у parseMember2; у владельца, участника и admin без доступа — нет', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    try {
      const { event, wishlist } = await data.create('через 3 дня', localDate({ days: 3 }));
      await shareWishlistViaApi(page, wishlist.id, [recipientId]);

      await test.step('получатель parseMember2 — «через 3 дня»', async () => {
        const recipientPage = await (
          await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })
        ).newPage();
        await openAndLoadReminders(recipientPage, '/shared');
        await expect(reminderRow(recipientPage, event.title)).toContainText(daysLeftText(3));
        await expectReminderCount(recipientPage, 1);
      });

      for (const [name, storageState] of [
        ['владелец accessOwner', SHARED_ACCESS_OWNER_STATE],
        ['parseMember1 без доступа', SHARED_PARSE_MEMBER_1_STATE],
        ['admin без доступа', SHARED_ADMIN_STATE],
      ] as const) {
        await test.step(`${name} — ни блока, ни счётчика`, async () => {
          const otherPage = await (await openContext({ storageState })).newPage();
          await openAndLoadReminders(otherPage, '/shared');
          await expectNoReminders(otherPage);
          await expect(otherPage.getByRole('main')).not.toContainText(event.title);
        });
      }
    } finally {
      await data.remove();
    }
  });

  // T037 · US3 (сценарии 2, 5). Дата устройства — `page.clock`; сервер принимает `today` запроса
  // (R-4). Сессия — cookie браузера: подмена часов страницы на неё не влияет.
  test('US3 (AC-12, AC-18, FR-011, FR-014): ежегодное 29 февраля — 2027-02-14 «28 февраля», «через 14 дней»; на устройстве с датой на день раньше напоминания нет', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    async function openDevice(now: Date): Promise<Page> {
      const devicePage = await (
        await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })
      ).newPage();
      await devicePage.clock.setFixedTime(now);
      return devicePage;
    }

    try {
      const { event, wishlist } = await data.create('29 февраля', '2000-02-29', true);
      await shareWishlistViaApi(page, wishlist.id, [recipientId]);

      await test.step('устройство с датой 2027-02-14: «28 февраля», «через 14 дней», счётчик 1', async () => {
        const devicePage = await openDevice(new Date(2027, 1, 14, 12));
        expect(await openAndLoadReminders(devicePage, '/shared'), '`today` RM-1').toBe(
          '2027-02-14',
        );
        const row = reminderRow(devicePage, event.title);
        await expect(row).toContainText(
          `${eventDateText('2027-02-28', true)} · ${daysLeftText(14)}`,
        );
        await expect(row).not.toContainText(t('events.yearly'));
        await expectReminderCount(devicePage, 1);
      });

      await test.step('второе устройство с датой 2027-02-13: напоминания нет, вишлист в списке', async () => {
        const devicePage = await openDevice(new Date(2027, 1, 13, 12));
        expect(await openAndLoadReminders(devicePage, '/shared'), '`today` RM-1').toBe(
          '2027-02-13',
        );
        await expect(
          listItems(devicePage).getByRole('link', { name: wishlist.title, exact: true }),
        ).toHaveCount(1);
        await expectNoReminders(devicePage);
      });
    } finally {
      await data.remove();
    }
  });

  // T040 · US4 (сценарии 1, 3).
  test('US4 (AC-6, AC-7, FR-005, FR-006): вишлист открыт за 10 дней — «через 10 дней» после обновления; доступ отозван — блока и счётчика нет', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const recipientPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })
    ).newPage();
    try {
      const { event, wishlist } = await data.create('через 10 дней', localDate({ days: 10 }));

      await test.step('вишлист не открыт — напоминания нет', async () => {
        await openAndLoadReminders(recipientPage, '/shared');
        await expectNoReminders(recipientPage);
      });

      await test.step('AC-7, FR-005: вишлист открыт — «через 10 дней», счётчик 1', async () => {
        await shareWishlistViaApi(page, wishlist.id, [recipientId]);
        await openAndLoadReminders(recipientPage, '/shared');
        await expect(reminderRow(recipientPage, event.title)).toContainText(daysLeftText(10));
        await expectReminderCount(recipientPage, 1);
      });

      await test.step('AC-6, FR-006: доступ отозван — блока и счётчика нет', async () => {
        await revokeShareViaApi(page, wishlist.id, recipientId);
        await openAndLoadReminders(recipientPage, '/shared');
        await expectNoReminders(recipientPage);
        await expect(recipientPage.getByRole('main')).not.toContainText(event.title);
      });
    } finally {
      await data.remove();
    }
  });

  // T055 · US5 (сценарии 1, 2, 3, 6). «У другого получателя осталось» — тест API T042: второй
  // получатель `parseMember1` изменил бы порядок «Открытые мне» в `access.spec.ts` US4 (R-14).
  test('US5 (AC-9, FR-019, FR-020, SC-005): скрыто за 14 дней одним нажатием — нет в двух контекстах, счётчик 2 → 1, вишлист в списке и открывается; за 3 дня — напоминание снова есть', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const openRecipient = async () =>
      (await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })).newPage();
    const firstPage = await openRecipient();
    const secondPage = await openRecipient();

    try {
      const hidden = await data.create('скрыть', localDate({ days: 14 }));
      const kept = await data.create('оставить', localDate({ days: 12 }));
      for (const { wishlist } of [hidden, kept]) {
        await shareWishlistViaApi(page, wishlist.id, [recipientId]);
      }

      await test.step('оба контекста: два напоминания, счётчик 2', async () => {
        for (const recipientPage of [firstPage, secondPage]) {
          await openAndLoadReminders(recipientPage, '/shared');
          await expect(reminderRow(recipientPage, hidden.event.title)).toContainText(
            daysLeftText(14),
          );
          await expectReminderCount(recipientPage, 2);
        }
      });

      await test.step('US5.1: одно нажатие «Скрыть» — без подтверждения, напоминания нет, счётчик 1', async () => {
        const hide = waitForHide(firstPage);
        await hideButton(firstPage, hidden.event.title).click();
        expect((await hide).status(), 'ответ RM-2').toBe(204);
        await expect(firstPage.getByRole('alertdialog')).toHaveCount(0);
        await expect(reminderRow(firstPage, hidden.event.title)).toHaveCount(0);
        await expect(reminderRow(firstPage, kept.event.title)).toHaveCount(1);
        await expectReminderCount(firstPage, 1);
      });

      await test.step('US5.2, US5.6: после загрузки в обоих контекстах напоминания нет, вишлист в списке', async () => {
        for (const recipientPage of [firstPage, secondPage]) {
          await openAndLoadReminders(recipientPage, '/shared');
          await expect(reminderRow(recipientPage, kept.event.title)).toHaveCount(1);
          await expect(reminderRow(recipientPage, hidden.event.title)).toHaveCount(0);
          await expectReminderCount(recipientPage, 1);
          await expect(
            listItems(recipientPage).getByRole('link', {
              name: hidden.wishlist.title,
              exact: true,
            }),
          ).toHaveCount(1);
        }
        await listItems(secondPage)
          .getByRole('link', { name: hidden.wishlist.title, exact: true })
          .click();
        await expect(
          secondPage.getByRole('heading', { level: 1, name: hidden.wishlist.title }),
        ).toBeVisible();
      });

      await test.step('US5.3: дата устройства — за 3 дня до события: напоминание снова есть в обоих контекстах', async () => {
        const now = new Date();
        const later = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 11, 12);
        for (const recipientPage of [firstPage, secondPage]) {
          await recipientPage.clock.setFixedTime(later);
          expect(await openAndLoadReminders(recipientPage, '/shared'), '`today` RM-1').toBe(
            localDate({ days: 11 }),
          );
          await expect(reminderRow(recipientPage, hidden.event.title)).toContainText(
            daysLeftText(3),
          );
          await expectReminderCount(recipientPage, 2);
        }
      });
    } finally {
      await data.remove();
    }
  });

  // T057 · US6 (сценарии 1, 2).
  test('US6 (AC-10, FR-015, SC-006): два из трёх вишлистов события открыты — одно напоминание, две ссылки, счётчик 1, третий не назван; один отозван — остаётся ссылка на второй', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const recipientPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })
    ).newPage();
    try {
      const { event, wishlist: first } = await data.create('общее', localDate({ days: 14 }));
      const second = await data.createWishlist(`F15 второй ${uniqueSuffix()}`, event.id);
      const closed = await data.createWishlist(`F15 закрытый ${uniqueSuffix()}`, event.id);
      await shareWishlistViaApi(page, first.id, [recipientId]);
      await shareWishlistViaApi(page, second.id, [recipientId]);
      const row = reminderRow(recipientPage, event.title);

      await test.step('US6.1: одно напоминание, ссылки — открытые последними первыми, счётчик 1', async () => {
        await openAndLoadReminders(recipientPage, '/shared');
        await expect(row.getByRole('link')).toHaveText([second.title, first.title]);
        await expect(remindersBlock(recipientPage).getByRole('listitem')).toHaveCount(1);
        await expectReminderCount(recipientPage, 1);
        await expect(recipientPage.getByRole('main')).not.toContainText(closed.title);
      });

      await test.step('US6.2: доступ к одному отозван — напоминание со ссылкой на второй', async () => {
        await revokeShareViaApi(page, second.id, recipientId);
        await openAndLoadReminders(recipientPage, '/shared');
        await expect(row.getByRole('link')).toHaveText([first.title]);
        await expectReminderCount(recipientPage, 1);
      });
    } finally {
      await data.remove();
    }
  });

  // T059.
  test('SC-010, FR-035, N-UX-02: «/shared» с напоминаниями — 0 нарушений WCAG 2.1 AA; ссылка и «Скрыть» работают с клавиатуры, фокус после скрытия — на `h2`, после последнего — на `h1`', async ({
    page,
    openContext,
  }) => {
    const data = ownerData(page);
    const recipientPage = await (
      await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE })
    ).newPage();
    try {
      // Порядок блока — по дате наступления: `near` первым.
      const near = await data.create('клавиатура 1', localDate({ days: 2 }));
      const far = await data.create('клавиатура 2', localDate({ days: 9 }));
      for (const { wishlist } of [near, far]) {
        await shareWishlistViaApi(page, wishlist.id, [recipientId]);
      }
      const linkOf = ({ event, wishlist }: typeof near) =>
        reminderRow(recipientPage, event.title).getByRole('link', {
          name: wishlist.title,
          exact: true,
        });

      await test.step('0 нарушений WCAG 2.1 AA', async () => {
        await openAndLoadReminders(recipientPage, '/shared');
        await expect(remindersBlock(recipientPage).getByRole('listitem')).toHaveCount(2);
        await expectNoViolations(recipientPage);
      });

      await test.step('`Tab` проходит ссылку и «Скрыть» каждого напоминания; `Enter` на ссылке открывает вишлист', async () => {
        for (const item of [near, far]) {
          await tabTo(recipientPage, linkOf(item), 'ссылка напоминания');
          await tabTo(recipientPage, hideButton(recipientPage, item.event.title), '«Скрыть»');
        }
        await linkOf(near).focus();
        await recipientPage.keyboard.press('Enter');
        await expect(recipientPage).toHaveURL(`/shared/${near.wishlist.id}`);
      });

      await test.step('`Enter` и `Space` на «Скрыть»: фокус на `h2`, затем на `h1`', async () => {
        await openAndLoadReminders(recipientPage, '/shared');
        for (const [item, key, heading] of [
          [near, 'Enter', { level: 2, name: t('reminders.title') }],
          [far, 'Space', { level: 1, name: t('shared.list.title') }],
        ] as const) {
          await tabTo(recipientPage, hideButton(recipientPage, item.event.title), '«Скрыть»');
          const hide = waitForHide(recipientPage);
          await recipientPage.keyboard.press(key);
          expect((await hide).status(), 'ответ RM-2').toBe(204);
          await expect(reminderRow(recipientPage, item.event.title)).toHaveCount(0);
          await expect(recipientPage.getByRole('heading', heading)).toBeFocused();
        }
        await expectNoReminders(recipientPage);
      });
    } finally {
      await data.remove();
    }
  });

  // T060. Язык — подмена E-2 (`routeProfileLanguage`): профиль участника не меняется.
  test('SC-009, N-UX-01, P-18: «/shared» при 360 px на ru и en — названия из 200 символов, счётчик и переключатель профиля без горизонтальной прокрутки; «Скрыть» целиком, в одну строку, не пересекает текст', async ({
    page,
    openContext,
  }) => {
    const { parseMember2, parseMember2Child } = readSharedFamily();
    const data = ownerData(page);
    const recipientPage = await (
      await openContext({
        storageState: SHARED_PARSE_MEMBER_2_STATE,
        viewport: { width: 360, height: 740 },
      })
    ).newPage();
    try {
      const wordEvent = await data.createEvent(longWord('F15событие'), localDate({ days: 3 }));
      const phraseEvent = await data.createEvent(
        longPhrase('F15 событие'),
        localDate({ days: 14 }),
      );
      const rows = [
        {
          event: wordEvent,
          days: 3,
          wishlists: [
            await data.createWishlist(longWord('F15вишлист'), wordEvent.id),
            await data.createWishlist(longPhrase('F15 вишлист'), wordEvent.id),
          ],
        },
        {
          event: phraseEvent,
          days: 14,
          wishlists: [await data.createWishlist(longPhrase('F15 вишлист'), phraseEvent.id)],
        },
      ];
      for (const { event, wishlists } of rows) {
        expect(event.title).toHaveLength(TITLE_MAX);
        for (const wishlist of wishlists) {
          expect(wishlist.title).toHaveLength(TITLE_MAX);
          await shareWishlistViaApi(page, wishlist.id, [recipientId]);
        }
      }

      for (const language of ['ru', 'en'] as const) {
        await test.step(language, async () => {
          await routeProfileLanguage(recipientPage, language);
          await openAndLoadReminders(recipientPage, '/shared');
          await expect(recipientPage.locator('html')).toHaveAttribute('lang', language);
          await expectReminderCount(recipientPage, 2, language);
          const switcher = profileSwitcher(recipientPage, language);
          await expect(switcher).toBeVisible();
          await expect(switcher.getByRole('option')).toContainText([
            parseMember2.displayName,
            parseMember2Child.displayName,
          ]);
          await expectNoHorizontalScroll(recipientPage);

          for (const { event, days, wishlists } of rows) {
            const row = reminderRow(recipientPage, event.title, language);
            const daysLine = row.getByText(daysLeftText(days, language));
            const texts = [
              row.getByText(event.title, { exact: true }),
              daysLine,
              ...wishlists.map(({ title }) => row.getByRole('link', { name: title, exact: true })),
            ];
            for (const text of texts) {
              await expectRowButtonFits(
                row,
                text,
                translate(language, 'reminders.hide'),
                hideName(event.title, language),
              );
            }
          }
        });
      }
    } finally {
      await data.remove();
    }
  });
});
