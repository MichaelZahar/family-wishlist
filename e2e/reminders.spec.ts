import type { Locator, Page } from '@playwright/test';

import { expect, LANGUAGE, t, test, uniqueSuffix } from './support/app.ts';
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
// Расход лимитов (файл): 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1, 0 × L-14, 0 × W-6, 0 × RM-2.

const REMINDERS_API = '/api/reminders';

// Текст с формой числа: суффикс ключа — по `Intl.PluralRules`, как у i18next.
function countText(key: string, count: number): string {
  const suffix = new Intl.PluralRules(LANGUAGE).select(count);
  return t(`${key}_${suffix}`).replace('{{count}}', String(count));
}

const daysLeftText = (days: number) => countText('reminders.daysLeft', days);

function remindersBlock(page: Page): Locator {
  return page.getByRole('region', { name: t('reminders.title') });
}

function reminderRow(page: Page, eventTitle: string): Locator {
  return remindersBlock(page)
    .getByRole('listitem')
    .filter({ has: page.getByText(eventTitle, { exact: true }) });
}

function navigation(page: Page): Locator {
  return page.getByRole('navigation', { name: t('nav.label') });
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
async function expectReminderCount(page: Page, count: number) {
  const name =
    count === 0 ? t('nav.shared') : `${t('nav.shared')}, ${countText('reminders.count', count)}`;
  await expect(navigation(page).getByRole('link', { name, exact: true })).toBeVisible();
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
  return {
    async create(
      label: string,
      date: string,
      yearly = false,
    ): Promise<{ event: CreatedEvent; wishlist: CreatedWishlist }> {
      const run = uniqueSuffix();
      const event = await createEventViaApi(page, {
        type: 'custom',
        title: `F15 событие ${label} ${run}`,
        date,
        yearly,
      });
      eventIds.push(event.id);
      const wishlist = await createWishlistViaApi(page, `F15 вишлист ${label} ${run}`, event.id);
      wishlistIds.push(wishlist.id);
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
});
