import type { Page } from '@playwright/test';

import {
  expect,
  expectLoginPage,
  registerFamily,
  signOut,
  submitLogin,
  t,
  test,
  uniqueAccount,
  uniqueFamilyName,
  uniqueSuffix,
} from './support/app.ts';
import { LINK_PAGE_IMAGE_ORIGIN, routeLinkImages } from './support/link-pages.ts';
import {
  readSharedFamily,
  SHARED_ADMIN_STATE,
  SHARED_EMPTY_POOL_STATE,
} from './support/shared-family.ts';
import {
  createWishesViaApi,
  createWishViaApi,
  deleteWishesViaApi,
  listPoolIdsViaApi,
  poolItems,
} from './support/wishes.ts';
import {
  addWishesViaApi,
  createEventViaApi,
  createWishlistViaApi,
  deleteEventsViaApi,
  deleteWishlistsViaApi,
  eventDateText,
  expectLongLinkRemoveButtonFits,
  listEventsViaApi,
  listItems,
  listWishlistsViaApi,
  localDate,
  openWishlists,
  wishlistWishItems,
} from './support/wishlists.ts';

// F4 · Вишлисты (specs/003-wishlists). Вишлисты, события и желания создаются через UI или L-2,
// EV-2, W-2 из
// контекста страницы: лимитов частоты у этих роутов нет (quickstart.md, «Автоматическая проверка»).
// Сценарий удаляет созданные вишлисты в конце (L-5, T058): у профиля ≤ 50 вишлистов (D-15).
// Сценарии проверяют только свои вишлисты и желания: профили общей семьи делят сценарии.
// Расход лимитов (файл): 1 × E-1 (US6), 0 × E-10.

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const WISHLIST_URL = new RegExp(`/wishlists/(${UUID})$`);

async function openCreateForm(page: Page) {
  await page
    .getByRole('main')
    .getByRole('link', { name: t('wishlists.list.create') })
    .click();
  await expect(page).toHaveURL('/wishlists/new');
  await expect(
    page.getByRole('heading', { level: 1, name: t('wishlists.new.title') }),
  ).toBeVisible();
}

async function submitWishlistForm(page: Page, title: string) {
  await page.getByLabel(t('wishlists.form.title'), { exact: true }).fill(title);
  await page.getByRole('button', { name: t('wishlists.form.save') }).click();
}

function checkboxOf(page: Page, title: string) {
  return page.getByRole('main').getByRole('checkbox', { name: title, exact: true });
}

test.describe('US1: пустой список вишлистов', () => {
  // T038 · User Story 1 · quickstart.md, шаг 1 (FR-007). Профиль общей семьи с пустым пулом:
  // у него нет вишлистов; сценарий ничего не создаёт.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_EMPTY_POOL_STATE });

  test('FR-007: «Мои вишлисты» — пустое состояние с действием «Создать вишлист»', async ({
    page,
  }) => {
    await page.goto('/');

    await openWishlists(page);

    await expect(page.getByText(t('wishlists.list.empty'), { exact: true })).toBeVisible();
    await expect(listItems(page)).toHaveCount(0);
    await openCreateForm(page);
  });
});

test.describe('US1: вишлист из желаний пула', () => {
  // T038 · User Story 1 · quickstart.md, шаги 2–4 (AC-1, AC-2, AC-15; FR-001, FR-008, FR-014,
  // FR-016, FR-020, FR-021). Admin общей семьи; желания — через W-2.
  // Вишлист и желания сценария удаляются в конце (L-5, W-5; T058, R-1 ревью).
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('AC-1, AC-2: создать вишлист, добавить 5 желаний из пула; повторный выбор — «уже в вишлисте»', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    const wishlistTitle = `Для мужа ${suffix}`;
    await page.goto('/');
    // Шесть желаний пула; созданное последним — первое в пуле (F2, ✅ Q-29).
    const wishes = await createWishesViaApi(
      page,
      [1, 2, 3, 4, 5, 6].map((index) => ({ title: `Желание ${index} ${suffix}` })),
    );
    const poolOrder = [...wishes].reverse();
    const added = poolOrder.slice(0, 5);
    const leftOut = poolOrder[5]!;
    let wishlistId = '';

    try {
      await test.step('quickstart, шаг 2 (AC-1, FR-001, FR-021): вишлист создан, открыт пустым, первый в списке', async () => {
        await openWishlists(page);
        await openCreateForm(page);
        await submitWishlistForm(page, `  ${wishlistTitle} `);

        await expect(page).toHaveURL(WISHLIST_URL);
        wishlistId = WISHLIST_URL.exec(new URL(page.url()).pathname)?.[1] ?? '';
        await expect(page.getByRole('heading', { level: 1, name: wishlistTitle })).toBeVisible();
        await expect(page.getByText(t('wishlists.view.empty'), { exact: true })).toBeVisible();
        await expect(
          page.getByRole('main').getByRole('link', { name: t('wishlists.view.addWishes') }),
        ).toHaveAttribute('href', `/wishlists/${wishlistId}/add`);

        await openWishlists(page);
        await expect(
          listItems(page).first().getByRole('link', { name: wishlistTitle, exact: true }),
        ).toBeVisible();
      });

      await test.step('quickstart, шаг 3 (AC-2, FR-008, FR-014, FR-016): 5 желаний в вишлисте в порядке пула; в пуле все 6', async () => {
        await listItems(page).getByRole('link', { name: wishlistTitle, exact: true }).click();
        await expect(page).toHaveURL(`/wishlists/${wishlistId}`);
        await page
          .getByRole('main')
          .getByRole('link', { name: t('wishlists.view.addWishes') })
          .click();
        await expect(page).toHaveURL(`/wishlists/${wishlistId}/add`);
        await expect(
          page.getByRole('heading', { level: 1, name: t('wishlists.add.title') }),
        ).toBeVisible();

        const submit = page.getByRole('button', { name: t('wishlists.add.submit') });
        await expect(submit).toBeDisabled();
        for (const wish of added) {
          await checkboxOf(page, wish.title).check();
        }
        await submit.click();

        await expect(page).toHaveURL(`/wishlists/${wishlistId}`);
        const items = wishlistWishItems(page);
        await expect(items).toHaveCount(5);
        for (const [index, wish] of added.entries()) {
          await expect(
            items.nth(index).getByRole('link', { name: wish.title, exact: true }),
          ).toBeVisible();
        }
        await expect(
          page.getByRole('main').getByRole('link', { name: leftOut.title, exact: true }),
        ).toHaveCount(0);

        await page.goto('/wishes');
        for (const wish of wishes) {
          await expect(
            poolItems(page).getByRole('link', { name: wish.title, exact: true }),
          ).toBeVisible();
        }
      });

      await test.step('quickstart, шаг 4 (FR-020): повторный выбор — 5 желаний «уже в вишлисте» и неактивны', async () => {
        await page.goto(`/wishlists/${wishlistId}/add`);
        await expect(checkboxOf(page, leftOut.title)).toBeEnabled();

        for (const wish of added) {
          const box = checkboxOf(page, wish.title);
          await expect(box).toBeDisabled();
          await expect(
            listItems(page)
              .filter({ has: page.getByText(wish.title, { exact: true }) })
              .getByText(t('wishlists.add.inWishlist'), { exact: true }),
          ).toBeVisible();
        }
        await expect(
          listItems(page)
            .filter({ has: page.getByText(leftOut.title, { exact: true }) })
            .getByText(t('wishlists.add.inWishlist'), { exact: true }),
        ).toHaveCount(0);
      });
    } finally {
      // T058: очистка — вишлист сценария (D-15); R-1 ревью: и шесть желаний — пул admin делят
      // сценарии других файлов.
      if (wishlistId) await deleteWishlistsViaApi(page, [wishlistId]);
      await deleteWishesViaApi(
        page,
        wishes.map((wish) => wish.id),
      );
    }
  });

  test('AC-15: вишлист с названием из пробелов — ошибка под полем, вишлист не создан', async ({
    page,
  }) => {
    // Список L-1 admin делят параллельные сценарии (a11y, mobile создают свои вишлисты под той же
    // сессией): сравнение списков целиком — гонка. «Вишлист не создан» проверяется так:
    // 1) ни один ответ L-2 `POST /api/wishlists` этой страницы не `201` (отправка, если была,
    //    отклонена);
    // 2) среди вишлистов, появившихся за время теста (L-1 «после» − «до» по `id`), нет вишлиста
    //    с пустым после обрезки названием — чужие сценарии таких не создают.
    // Исчезновение прежних не проверяется: параллельные сценарии удаляют свои вишлисты в `finally`.
    await page.goto('/');
    const before = await listWishlistsViaApi(page);
    const createStatuses: number[] = [];
    page.on('response', (response) => {
      const request = response.request();
      if (request.method() === 'POST' && new URL(response.url()).pathname === '/api/wishlists') {
        createStatuses.push(response.status());
      }
    });

    await openWishlists(page);
    await openCreateForm(page);
    await submitWishlistForm(page, '   ');

    const field = page.getByLabel(t('wishlists.form.title'), { exact: true });
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAccessibleDescription(t('wishlists.form.errors.titleRequired'));
    await expect(page).toHaveURL('/wishlists/new');

    expect(createStatuses, 'ответы L-2 этой страницы: ни одного `201`').not.toContain(201);
    const after = await listWishlistsViaApi(page);
    const beforeIds = new Set(before.map((wishlist) => wishlist.id));
    const appeared = after.filter((wishlist) => !beforeIds.has(wishlist.id));
    expect(
      appeared.filter((wishlist) => wishlist.title.trim() === ''),
      'новые вишлисты с названием из пробелов',
    ).toEqual([]);
  });
});

test.describe('US2: приватность вишлистов', () => {
  // T044 · User Story 2 · quickstart.md, шаги 15–16 (вишлист), 20 (AC-13, FR-040, FR-043,
  // ✅ Q-40). Два контекста: admin общей семьи (`SHARED_ADMIN_STATE`, из сессии не выходит)
  // и участник общей семьи, вошедший по email. Выход — только в контексте участника.
  // Вишлисты сценария удаляются в конце (L-5, T058): участника — до выхода, admin — после.
  // Расход лимитов: 0 × E-1, 0 × E-10; входов участника — 1 (лимит B-1 — 5 в минуту).

  test('AC-13, FR-040, FR-043: участник не видит вишлист admin по адресу; каждый видит только свои; после выхода /wishlists ведёт на /login', async ({
    openContext,
  }) => {
    const { member } = readSharedFamily();
    const suffix = uniqueSuffix();
    const adminTitle = `Вишлист admin ${suffix}`;
    const memberTitle = `Вишлист участника ${suffix}`;

    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    await adminPage.goto('/');
    const adminWishlist = await createWishlistViaApi(adminPage, adminTitle);

    try {
      const memberPage = await (await openContext()).newPage();
      await memberPage.goto('/login');
      expect(await submitLogin(memberPage, member.email, member.password)).toBe(200);
      await expect(memberPage).toHaveURL('/');
      const memberWishlist = await createWishlistViaApi(memberPage, memberTitle);

      await test.step('quickstart, шаг 15 (AC-13, FR-040): участник открывает адрес вишлиста admin — «не найдено», данных нет', async () => {
        await memberPage.goto(`/wishlists/${adminWishlist.id}`);

        await expect(memberPage.getByRole('alert')).toHaveText(t('errors.notFound'));
        await expect(
          memberPage.getByRole('main').getByRole('link', { name: t('wishlists.view.backToList') }),
        ).toHaveAttribute('href', '/wishlists');
        await expect(memberPage.getByText(adminTitle)).toHaveCount(0);
        await expect(
          memberPage.getByRole('link', { name: t('wishlists.view.addWishes') }),
        ).toHaveCount(0);
      });

      await test.step('quickstart, шаг 16 (✅ Q-40): каждый видит в списке только свои вишлисты', async () => {
        await openWishlists(memberPage);
        await expect(
          listItems(memberPage).getByRole('link', { name: memberTitle, exact: true }),
        ).toBeVisible();
        await expect(memberPage.getByText(adminTitle)).toHaveCount(0);

        await adminPage.goto('/');
        await openWishlists(adminPage);
        await expect(
          listItems(adminPage).getByRole('link', { name: adminTitle, exact: true }),
        ).toBeVisible();
        await expect(adminPage.getByText(memberTitle)).toHaveCount(0);

        // Адрес своего вишлиста участник открывает: «не найдено» выше — из-за чужого владельца.
        await memberPage.goto(`/wishlists/${memberWishlist.id}`);
        await expect(
          memberPage.getByRole('heading', { level: 1, name: memberTitle }),
        ).toBeVisible();
      });

      await test.step('quickstart, шаг 20 (FR-043): после выхода участника /wishlists ведёт на /login; сессия admin не затронута', async () => {
        // T058: очистка вишлиста участника — пока его сессия жива.
        await deleteWishlistsViaApi(memberPage, [memberWishlist.id]);
        await signOut(memberPage);

        await memberPage.goto('/wishlists');
        await expectLoginPage(memberPage);

        await adminPage.reload();
        await expect(adminPage).toHaveURL('/wishlists');
        await expect(
          listItems(adminPage).getByRole('link', { name: adminTitle, exact: true }),
        ).toBeVisible();
      });
    } finally {
      // T058: очистка вишлиста admin (D-15).
      await deleteWishlistsViaApi(adminPage, [adminWishlist.id]);
    }
  });
});

// Вишлист сценария на `/wishlists/:id`: элемент списка желания по названию.
function wishItem(page: Page, title: string) {
  return listItems(page).filter({
    has: page.getByRole('link', { name: title, exact: true }),
  });
}

test.describe('US3: желание в нескольких вишлистах', () => {
  // T052 · User Story 3 · quickstart.md, шаги 5–7 и 13 (AC-3, AC-4, AC-7; FR-009, FR-010, FR-016,
  // FR-018; SC-002). Admin общей семьи; желание — W-2, вишлисты — L-2. Вишлисты сценария
  // удаляются в конце (L-5). Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('AC-3, AC-4, AC-7: отметка двух вишлистов на странице желания; новое название в обоих; исключение из одного; удалённое желание пропадает', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    const husbandTitle = `Для мужа ${suffix}`;
    const friendsTitle = `Для друзей ${suffix}`;
    const renamed = `Плед в клетку ${suffix}`;
    await page.goto('/');
    const wish = await createWishViaApi(page, { title: `Плед ${suffix}` });
    const husband = await createWishlistViaApi(page, husbandTitle);
    const friends = await createWishlistViaApi(page, friendsTitle);

    async function expectInWishlist(id: string, title: string, present: boolean) {
      await page.goto(`/wishlists/${id}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      // Состав загружен: «нет желания» не проверяется до ответа L-6.
      await expect(page.getByRole('main').getByRole('status')).toHaveCount(0);
      await expect(
        page.getByRole('main').getByRole('link', { name: title, exact: true }),
      ).toHaveCount(present ? 1 : 0);
    }

    try {
      await test.step('quickstart, шаг 5 (AC-3, FR-009, SC-002): на странице желания отмечены оба вишлиста — 2 действия', async () => {
        await page.goto(`/wishes/${wish.id}`);
        await expect(
          page.getByRole('heading', { name: t('wishlists.wishBlock.title'), exact: true }),
        ).toBeVisible();
        const husbandBox = checkboxOf(page, husbandTitle);
        const friendsBox = checkboxOf(page, friendsTitle);
        await expect(husbandBox).not.toBeChecked();
        await expect(friendsBox).not.toBeChecked();

        // Действия 1 и 2 из ≤ 3 (SC-002). Флажок отражает состав из L-10: отметка появляется после
        // ответа L-7, поэтому `click`, а не `check` (тот требует смены состояния сразу после клика).
        await husbandBox.click();
        await expect(husbandBox).toBeChecked();
        await friendsBox.click();
        await expect(friendsBox).toBeChecked();

        await page.reload();
        await expect(checkboxOf(page, husbandTitle)).toBeChecked();
        await expect(checkboxOf(page, friendsTitle)).toBeChecked();
        await expectInWishlist(husband.id, wish.title, true);
        await expectInWishlist(friends.id, wish.title, true);
      });

      await test.step('quickstart, шаг 6 (FR-010): новое название желания видно в обоих вишлистах', async () => {
        await page.goto(`/wishes/${wish.id}`);
        await page
          .getByRole('main')
          .getByRole('link', { name: t('wishes.view.edit'), exact: true })
          .click();
        await expect(page).toHaveURL(`/wishes/${wish.id}/edit`);
        const title = page.getByLabel(t('wishes.form.title'), { exact: true });
        await expect(title).toHaveValue(wish.title);
        await title.fill(renamed);
        await page.getByRole('button', { name: t('wishes.form.save') }).click();
        await expect(page).toHaveURL(`/wishes/${wish.id}`);
        await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible();

        await expectInWishlist(husband.id, renamed, true);
        await expectInWishlist(husband.id, wish.title, false);
        await expectInWishlist(friends.id, renamed, true);
      });

      await test.step('quickstart, шаг 7 (AC-4, FR-016): «Исключить» в «Для друзей» — желание в «Для мужа» и в пуле', async () => {
        await page.goto(`/wishlists/${friends.id}`);
        await wishItem(page, renamed)
          .getByRole('button', { name: t('wishlists.view.removeWish'), exact: true })
          .click();
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        await expect(
          page.getByRole('main').getByRole('link', { name: renamed, exact: true }),
        ).toHaveCount(0);
        await expect(page.getByText(t('wishlists.view.empty'), { exact: true })).toBeVisible();

        await expectInWishlist(husband.id, renamed, true);
        await page.goto(`/wishes/${wish.id}`);
        await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible();
        await expect(checkboxOf(page, husbandTitle)).toBeChecked();
        await expect(checkboxOf(page, friendsTitle)).not.toBeChecked();
      });

      await test.step('quickstart, шаг 13 (AC-7, FR-018): желание удалено из пула — его нет в «Для мужа»', async () => {
        await page.goto(`/wishes/${wish.id}`);
        await page
          .getByRole('main')
          .getByRole('button', { name: t('wishes.view.delete'), exact: true })
          .click();
        const dialog = page.getByRole('alertdialog', { name: t('wishes.delete.confirmTitle') });
        await dialog.getByRole('button', { name: t('wishes.delete.confirm'), exact: true }).click();
        await expect(page).toHaveURL('/wishes');

        await expectInWishlist(husband.id, renamed, false);
        await expect(page.getByText(t('wishlists.view.empty'), { exact: true })).toBeVisible();
      });
    } finally {
      await deleteWishlistsViaApi(page, [husband.id, friends.id]);
      // Желание удаляет сам сценарий; при раннем провале — очистка (R-1 ревью), 404 допустим.
      await deleteWishesViaApi(page, [wish.id]);
    }
  });
});

test.describe('US4: изменение и удаление вишлиста', () => {
  // T058 · User Story 4 · quickstart.md, шаг 14 и изменение названия (AC-5, AC-6; FR-022, FR-024…
  // FR-026; SC-011). Admin общей семьи; вишлист — L-2, желание — W-2 и L-7. Очистка в конце —
  // L-5: вишлист уже удалён сценарием, `404` допустим. Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('AC-5, AC-6: изменение названия; «Удалить» → «Отмена» — вишлист на месте; подтверждение — вишлиста нет, адрес «не найдено», желание в пуле', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    const title = `Для друзей ${suffix}`;
    const renamed = `Для коллег ${suffix}`;
    await page.goto('/');
    const wish = await createWishViaApi(page, { title: `Книга ${suffix}` });
    const wishlist = await createWishlistViaApi(page, title);
    await addWishesViaApi(page, wishlist.id, [wish.id]);

    try {
      await test.step('AC-5, FR-022, FR-023: «Изменить» — форма с названием; сохранение — новое название в вишлисте и списке', async () => {
        await page.goto(`/wishlists/${wishlist.id}`);
        await page
          .getByRole('main')
          .getByRole('link', { name: t('wishlists.view.edit'), exact: true })
          .click();
        await expect(page).toHaveURL(`/wishlists/${wishlist.id}/edit`);
        await expect(
          page.getByRole('heading', { level: 1, name: t('wishlists.edit.title') }),
        ).toBeVisible();
        const field = page.getByLabel(t('wishlists.form.title'), { exact: true });
        await expect(field).toHaveValue(title);
        await field.fill(` ${renamed}  `);
        await page.getByRole('button', { name: t('wishlists.form.save') }).click();

        await expect(page).toHaveURL(`/wishlists/${wishlist.id}`);
        await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible();
        await expect(
          page.getByRole('main').getByRole('link', { name: wish.title, exact: true }),
        ).toBeVisible();
        await openWishlists(page);
        await expect(
          listItems(page).getByRole('link', { name: renamed, exact: true }),
        ).toBeVisible();
        await expect(page.getByText(title, { exact: true })).toHaveCount(0);
      });

      await test.step('quickstart, шаг 14 (FR-024, SC-011): «Удалить» → «Отмена» — диалог закрыт, вишлист на месте, фокус на «Удалить»', async () => {
        await listItems(page).getByRole('link', { name: renamed, exact: true }).click();
        await expect(page).toHaveURL(`/wishlists/${wishlist.id}`);
        const remove = page
          .getByRole('main')
          .getByRole('button', { name: t('wishlists.view.delete'), exact: true });
        await remove.click();
        const dialog = page.getByRole('alertdialog', {
          name: t('wishlists.delete.confirmTitle'),
        });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(t('wishlists.delete.confirmText'));

        await dialog
          .getByRole('button', { name: t('wishlists.delete.cancel'), exact: true })
          .click();

        await expect(dialog).toHaveCount(0);
        await expect(remove).toBeFocused();
        await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible();
        expect((await listWishlistsViaApi(page)).map((item) => item.id)).toContain(wishlist.id);
      });

      await test.step('quickstart, шаг 14 (AC-6, FR-025, FR-026): подтверждение — переход на список, вишлиста нет; адрес — «не найдено»; желание в пуле', async () => {
        await page
          .getByRole('main')
          .getByRole('button', { name: t('wishlists.view.delete'), exact: true })
          .click();
        const dialog = page.getByRole('alertdialog', {
          name: t('wishlists.delete.confirmTitle'),
        });
        await dialog
          .getByRole('button', { name: t('wishlists.delete.confirm'), exact: true })
          .click();

        await expect(page).toHaveURL('/wishlists');
        await expect(
          page.getByRole('heading', { level: 1, name: t('wishlists.list.title') }),
        ).toBeVisible();
        await expect(page.getByText(renamed, { exact: true })).toHaveCount(0);
        expect((await listWishlistsViaApi(page)).map((item) => item.id)).not.toContain(wishlist.id);

        await page.goto(`/wishlists/${wishlist.id}`);
        await expect(page.getByRole('alert')).toHaveText(t('errors.notFound'));
        await expect(page.getByText(renamed)).toHaveCount(0);

        await page.goto('/wishes');
        await expect(
          poolItems(page).getByRole('link', { name: wish.title, exact: true }),
        ).toBeVisible();
      });
    } finally {
      await deleteWishlistsViaApi(page, [wishlist.id]);
      await deleteWishesViaApi(page, [wish.id]);
    }
  });
});

test.describe('US5: повод и дата', () => {
  // T070 · User Story 5 · quickstart.md, шаги 8–12 (AC-8, AC-10, AC-11, AC-17; FR-003, FR-030,
  // FR-032, FR-037, FR-038, FR-049). Admin общей семьи. Даты — по локальному календарю: будущая —
  // через год от сегодняшней, прошедшая — вчера. Граница UTC−12 — только тестами API (R-8).
  // Очистка в конце — EV-5 и L-5 по названиям с уникальным суффиксом: у профиля ≤ 50 событий и
  // вишлистов (D-15, D-17). Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('AC-10, AC-17, AC-8, FR-030, AC-11: событие с «ежегодным» по умолчанию; прошедшее разовое не создано; привязка к вишлисту; «Новое событие» из формы; удаление события', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    const future = localDate({ years: 1 });
    const yesterday = localDate({ days: -1 });
    const birthdayTitle = `День рождения ${suffix}`;
    const pastTitle = `Вчерашнее ${suffix}`;
    const graduationTitle = `Выпускной ${suffix}`;
    const newYearTitle = `Новый год ${suffix}`;
    await page.goto('/');
    const graduation = await createEventViaApi(page, {
      type: 'custom',
      title: graduationTitle,
      date: future,
      yearly: false,
    });
    const forHusband = await createWishlistViaApi(page, `Для мужа ${suffix}`);
    const forFriends = await createWishlistViaApi(page, `Для друзей ${suffix}`);
    const eventForm = page.getByRole('main');

    try {
      await test.step('quickstart, шаг 8 (AC-10, FR-049, FR-038): «День рождения» — «ежегодное» включено; в списке — день и месяц с пометкой «ежегодно»', async () => {
        await page
          .getByRole('navigation', { name: t('nav.label') })
          .getByRole('link', { name: t('nav.events') })
          .click();
        await expect(page).toHaveURL('/events');
        await expect(
          page.getByRole('heading', { level: 1, name: t('events.list.title') }),
        ).toBeVisible();
        await eventForm.getByRole('link', { name: t('events.list.create') }).click();
        await expect(page).toHaveURL('/events/new');

        await eventForm
          .getByLabel(t('events.form.type'), { exact: true })
          .selectOption({ label: t('events.types.birthday') });
        await expect(eventForm.getByLabel(t('events.form.yearly'), { exact: true })).toBeChecked();
        await eventForm.getByLabel(t('events.form.title'), { exact: true }).fill(birthdayTitle);
        await eventForm.getByLabel(t('events.form.date'), { exact: true }).fill(future);
        await eventForm.getByRole('button', { name: t('events.form.save') }).click();

        await expect(page).toHaveURL('/events');
        const item = listItems(page).filter({ hasText: birthdayTitle });
        await expect(item).toHaveCount(1);
        await expect(item).toContainText(t('events.types.birthday'));
        await expect(item).toContainText(eventDateText(future, true));
        await expect(item).toContainText(t('events.yearly'));
      });

      await test.step('quickstart, шаг 9 (AC-17, FR-032): «Другое» с датой вчера — «ежегодное» выключено, ошибка под датой, событие не создано', async () => {
        await page.goto('/events/new');
        await eventForm
          .getByLabel(t('events.form.type'), { exact: true })
          .selectOption({ label: t('events.types.custom') });
        await expect(
          eventForm.getByLabel(t('events.form.yearly'), { exact: true }),
        ).not.toBeChecked();
        await eventForm.getByLabel(t('events.form.title'), { exact: true }).fill(pastTitle);
        const date = eventForm.getByLabel(t('events.form.date'), { exact: true });
        await date.fill(yesterday);
        await eventForm.getByRole('button', { name: t('events.form.save') }).click();

        await expect(date).toHaveAttribute('aria-invalid', 'true');
        await expect(
          page.getByRole('alert').filter({ hasText: t('events.form.errors.datePast') }),
        ).toBeVisible();
        await expect(page).toHaveURL('/events/new');
        expect((await listEventsViaApi(page)).map((item) => item.title)).not.toContain(pastTitle);
      });

      await test.step('quickstart, шаг 10 (AC-8, FR-003, FR-038): привязка события к вишлисту — название и дата в вишлисте и в списке', async () => {
        await page.goto(`/wishlists/${forHusband.id}/edit`);
        const select = eventForm.getByLabel(t('wishlists.form.event'), { exact: true });
        const option = select.locator('option', { hasText: graduationTitle });
        await expect(option).toHaveCount(1);
        await select.selectOption((await option.getAttribute('value')) ?? '');
        await page.getByRole('button', { name: t('wishlists.form.save') }).click();

        await expect(page).toHaveURL(`/wishlists/${forHusband.id}`);
        await expect(eventForm).toContainText(graduationTitle);
        await expect(eventForm).toContainText(eventDateText(future, false));

        await openWishlists(page);
        const item = listItems(page).filter({ hasText: forHusband.title });
        await expect(item).toContainText(graduationTitle);
        await expect(item).toContainText(eventDateText(future, false));
      });

      await test.step('quickstart, шаг 11 (FR-030): «Новое событие» из формы вишлиста — вишлист привязан, событие в списке событий', async () => {
        await page.goto(`/wishlists/${forFriends.id}/edit`);
        await eventForm
          .getByLabel(t('wishlists.form.event'), { exact: true })
          .selectOption({ label: t('wishlists.form.newEvent') });
        const fields = eventForm.getByRole('group', { name: t('wishlists.form.newEvent') });
        await expect(fields).toBeVisible();
        await fields
          .getByLabel(t('events.form.type'), { exact: true })
          .selectOption({ label: t('events.types.custom') });
        await fields.getByLabel(t('events.form.title'), { exact: true }).fill(newYearTitle);
        await fields.getByLabel(t('events.form.date'), { exact: true }).fill(future);
        await page.getByRole('button', { name: t('wishlists.form.save') }).click();

        await expect(page).toHaveURL(`/wishlists/${forFriends.id}`);
        await expect(eventForm).toContainText(newYearTitle);
        await expect(eventForm).toContainText(eventDateText(future, false));

        await page.goto('/events');
        await expect(listItems(page).filter({ hasText: newYearTitle })).toHaveCount(1);
      });

      await test.step('quickstart, шаг 12 (AC-11, FR-037): удаление события «Новый год» — события нет, вишлист без события', async () => {
        const item = listItems(page).filter({ hasText: newYearTitle });
        await item.getByRole('button', { name: t('events.list.delete'), exact: true }).click();
        const dialog = page.getByRole('alertdialog', { name: t('events.delete.confirmTitle') });
        await expect(dialog).toContainText(t('events.delete.confirmText'));
        await dialog.getByRole('button', { name: t('events.delete.confirm'), exact: true }).click();

        await expect(dialog).toHaveCount(0);
        await expect(listItems(page).filter({ hasText: newYearTitle })).toHaveCount(0);
        await expect(listItems(page).filter({ hasText: birthdayTitle })).toHaveCount(1);
        expect((await listEventsViaApi(page)).map((event) => event.title)).not.toContain(
          newYearTitle,
        );

        await page.goto(`/wishlists/${forFriends.id}`);
        await expect(page.getByRole('heading', { level: 1, name: forFriends.title })).toBeVisible();
        await expect(eventForm).not.toContainText(newYearTitle);
        await expect(eventForm).not.toContainText(eventDateText(future, false));
      });
    } finally {
      const own = (await listEventsViaApi(page)).filter((event) => event.title.endsWith(suffix));
      await deleteEventsViaApi(page, [graduation.id, ...own.map((event) => event.id)]);
      await deleteWishlistsViaApi(page, [forHusband.id, forFriends.id]);
    }
  });
});

test.describe('US6: большой вишлист', () => {
  // T075 · User Story 6 (AC-9; FR-013, FR-014, FR-019). Новая семья — регистрация: 120 желаний в
  // пуле admin общей семьи сдвинули бы первую страницу пула для сценариев других файлов, которые
  // идут параллельно (R-1 ревью). 120 желаний — W-2, вишлист — L-2, добавление — три L-7 по ≤ 50.
  // Ожидаемый порядок — по контракту L-7 (R-6): каждый пакет — в конец, внутри пакета — в порядке
  // пула (W-1). Расход лимитов: 1 × E-1, 0 × E-10.

  const TOTAL = 120;
  const BATCH = 50;

  test('AC-9: вишлист показывает 50, «Показать ещё» — 100, ещё раз — 120; кнопки больше нет, повторов нет, порядок добавления', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    await registerFamily(page, uniqueAccount('wishlists-many'), uniqueFamilyName());
    const titles = Array.from(
      { length: TOTAL },
      (_, index) => `Подарок ${String(index + 1).padStart(3, '0')} ${suffix}`,
    );
    const wishes = await createWishesViaApi(
      page,
      titles.map((title) => ({ title })),
    );
    expect(wishes).toHaveLength(TOTAL);
    const wishlist = await createWishlistViaApi(page, `Большой вишлист ${suffix}`);
    const ids = wishes.map((wish) => wish.id);
    expect(await addWishesViaApi(page, wishlist.id, ids)).toBe(3);

    // Порядок по контракту: пакеты L-7 по порядку отправки, внутри — порядок пула.
    const poolRank = new Map((await listPoolIdsViaApi(page)).map((id, rank) => [id, rank]));
    const titleOf = new Map(wishes.map((wish) => [wish.id, wish.title]));
    const expected: string[] = [];
    for (let start = 0; start < TOTAL; start += BATCH) {
      const batch = ids
        .slice(start, start + BATCH)
        .sort((left, right) => (poolRank.get(left) ?? 0) - (poolRank.get(right) ?? 0));
      expected.push(...batch.map((id) => titleOf.get(id) ?? ''));
    }

    await page.goto(`/wishlists/${wishlist.id}`);
    const items = wishlistWishItems(page);
    const loadMore = page
      .getByRole('main')
      .getByRole('button', { name: t('wishlists.view.loadMore'), exact: true });

    await expect(items).toHaveCount(50);
    await loadMore.click();
    await expect(items).toHaveCount(100);
    await expect(loadMore).toBeEnabled();
    await loadMore.click();
    await expect(items).toHaveCount(TOTAL);
    await expect(loadMore).toHaveCount(0);

    const shown = (await items.getByRole('link').allTextContents()).map((title) => title.trim());
    expect(new Set(shown).size).toBe(TOTAL);
    expect(shown).toEqual(expected);
  });
});

test.describe('F3 US3: картинка и магазин в вишлисте', () => {
  // F3 T095 · specs/004-link-parsing, User Story 3, сценарий 6 (FR-049; research.md, R-29;
  // quickstart.md, шаг 27). Admin общей семьи; желания — W-2 с `imageUrl`, `store`, `parseStatus`
  // (`e2e/support/wishes.ts`), без разбора; вишлист — L-2, L-7. Картинки
  // `https://images.example.test/…` — `routeLinkImages` (как T061): ответ из файла или
  // `route.abort()`, каждый запрос записан с заголовком `Referer`. Вишлисты и желания сценария
  // удаляются в конце. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6.
  test.use({ storageState: SHARED_ADMIN_STATE });

  function imageUrlOf(name: string): string {
    return `${LINK_PAGE_IMAGE_ORIGIN}/${name}.png`;
  }

  async function openWishlist(page: Page, id: string, title: string) {
    await page.goto(`/wishlists/${id}`);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    // Состав загружен: проверки строк — после ответа L-6.
    await expect(page.getByRole('main').getByRole('status')).toHaveCount(0);
  }

  test('FR-049, US3-6: миниатюра 64 × 64 и магазин под названием; желание без картинки — заглушка; запрос картинки без Referer; страница выбора — без картинки и магазина', async ({
    page,
  }) => {
    const images = await routeLinkImages(page.context());
    const suffix = uniqueSuffix();
    const store = `Магазин ${suffix}`;
    const imageUrl = imageUrlOf(`wishlist-${suffix}`);
    await page.goto('/');
    // Данные создаются внутри `try`: уборка — при сбое на любом шаге, в том числе на L-2.
    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    try {
      const withImage = await createWishViaApi(page, {
        title: `С картинкой ${suffix}`,
        url: `https://shop.example.test/item/wishlist-${suffix}`,
        imageUrl,
        store,
        parseStatus: 'success',
      });
      wishIds.push(withImage.id);
      const withoutImage = await createWishViaApi(page, { title: `Без картинки ${suffix}` });
      wishIds.push(withoutImage.id);
      const wishlist = await createWishlistViaApi(page, `Вишлист с картинками ${suffix}`);
      wishlistIds.push(wishlist.id);

      await addWishesViaApi(page, wishlist.id, [withImage.id, withoutImage.id]);

      await test.step('страница выбора желаний: без картинки и магазина, запросов картинки нет (R-29)', async () => {
        await page.goto(`/wishlists/${wishlist.id}/add`);
        await expect(
          page.getByRole('heading', { level: 1, name: t('wishlists.add.title') }),
        ).toBeVisible();
        const main = page.getByRole('main');
        await expect(
          main.getByRole('checkbox', { name: withImage.title, exact: true }),
        ).toBeVisible();
        await expect(main.locator('img')).toHaveCount(0);
        await expect(main.locator('.wish-image-placeholder')).toHaveCount(0);
        await expect(main).not.toContainText(store);
        expect(images.count(new URL(imageUrl).pathname)).toBe(0);
      });

      await test.step('вишлист: миниатюра и магазин у желания с картинкой', async () => {
        await openWishlist(page, wishlist.id, wishlist.title);
        const item = wishItem(page, withImage.title);
        await expect(item).toHaveCount(1);
        const image = item.locator('img');
        await expect(image).toHaveAttribute('src', imageUrl);
        await expect(image).toHaveAttribute('loading', 'lazy');
        await expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
        await expect(image).toHaveAttribute('alt', '');
        await expect(image).toHaveAttribute('width', '64');
        await expect(image).toHaveAttribute('height', '64');
        // Картинки `routeLinkImages` — PNG 1 × 1: `naturalWidth` 1 — картинка загружена.
        await expect(image).toHaveJSProperty('naturalWidth', 1);
        await expect(item.locator('.wish-image-placeholder')).toHaveCount(0);
        await expect(item.locator('.wish-store')).toHaveText(store);
        await expect(
          item.getByRole('button', { name: t('wishlists.view.removeWish'), exact: true }),
        ).toBeVisible();
      });

      await test.step('вишлист: желание без картинки и магазина — заглушка 64 × 64, магазина нет', async () => {
        const item = wishItem(page, withoutImage.title);
        await expect(item).toHaveCount(1);
        await expect(item.locator('img')).toHaveCount(0);
        const placeholder = item.locator('.wish-image-placeholder');
        await expect(placeholder).toHaveCount(1);
        await expect(placeholder).toHaveCSS('width', '64px');
        await expect(placeholder).toHaveCSS('height', '64px');
        await expect(item.locator('.wish-store')).toHaveCount(0);
        await expect(
          item.getByRole('button', { name: t('wishlists.view.removeWish'), exact: true }),
        ).toBeVisible();
      });

      // FR-018, C24: вишлист запросил картинку, ни один запрос — без `Referer`.
      expect(images.count(new URL(imageUrl).pathname)).toBeGreaterThanOrEqual(1);
      images.expectNoReferer();
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });

  test('FR-049, FR-019: картинка не загружается — заглушка 64 × 64 в вишлисте, магазин виден', async ({
    page,
  }) => {
    // Домен картинок «заблокирован»: `route.abort()` (quickstart.md, шаг 19).
    const images = await routeLinkImages(page.context(), { abort: true });
    const suffix = uniqueSuffix();
    const store = `Магазин ${suffix}`;
    const imageUrl = imageUrlOf(`wishlist-blocked-${suffix}`);
    await page.goto('/');
    // Данные создаются внутри `try`: уборка — при сбое на любом шаге, в том числе на L-2.
    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    try {
      const wish = await createWishViaApi(page, {
        title: `Картинка недоступна ${suffix}`,
        url: `https://shop.example.test/item/wishlist-blocked-${suffix}`,
        imageUrl,
        store,
        parseStatus: 'success',
      });
      wishIds.push(wish.id);
      const wishlist = await createWishlistViaApi(page, `Вишлист без картинок ${suffix}`);
      wishlistIds.push(wishlist.id);

      await addWishesViaApi(page, wishlist.id, [wish.id]);

      await openWishlist(page, wishlist.id, wishlist.title);
      const item = wishItem(page, wish.title);
      await expect(item).toHaveCount(1);
      await expect.poll(() => images.count(new URL(imageUrl).pathname)).toBeGreaterThan(0);
      await expect(item.locator('img')).toHaveCount(0);
      const placeholder = item.locator('.wish-image-placeholder');
      await expect(placeholder).toHaveCount(1);
      await expect(placeholder).toHaveCSS('width', '64px');
      await expect(placeholder).toHaveCSS('height', '64px');
      await expect(item.locator('.wish-store')).toHaveText(store);
      images.expectNoReferer();
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });

  // Ручной проход F3, шаг 27: при длинном названии и ссылке кнопка «Исключить» сжималась,
  // подпись переносилась по слогам. Окно — Desktop Chrome; язык страницы — подмена E-2
  // (`routeProfileLanguage`), профиль admin не меняется.
  for (const language of ['ru', 'en'] as const) {
    test(`FR-049, шаг 27 (${language}): название 200 и ссылка 2000 символов — кнопка «Исключить» целиком в строке, подпись в одну строку, без горизонтальной прокрутки`, async ({
      page,
    }) => {
      await expectLongLinkRemoveButtonFits(page, language);
    });
  }
});
