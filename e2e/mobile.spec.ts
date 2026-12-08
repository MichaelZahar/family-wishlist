import type { Page } from '@playwright/test';

import {
  createInvitation,
  expect,
  expectFamilyPage,
  expectNoHorizontalScroll,
  membersList,
  openSecretLink,
  readSecretLink,
  t,
  test,
  uniqueSuffix,
} from './support/app.ts';
import {
  readSharedFamily,
  SHARED_ADMIN_STATE,
  SHARED_EMPTY_POOL_STATE,
} from './support/shared-family.ts';
import {
  LINK_PAGE_IMAGE_ORIGIN,
  mockParse,
  parseStatus,
  routeLinkImages,
  urlField,
} from './support/link-pages.ts';
import {
  createWishViaApi,
  deleteWishesViaApi,
  poolItems,
  type WishRequest,
} from './support/wishes.ts';
import {
  addWishesViaApi,
  createWishlistFixture,
  createWishlistViaApi,
  deleteWishlistFixture,
  deleteWishlistsViaApi,
  expectLongLinkRemoveButtonFits,
  listItems,
  type WishlistFixture,
} from './support/wishlists.ts';

// T072 · N-UX-01, SC-009: все экраны F1 — `/register`, `/login`, `/invite`, `/reset-password`,
// `/`, `/invitations`, `/settings` — при ширине 360 px без горизонтальной прокрутки.
// T054 · F2, SC-010: `/wishes` пустой и с желаниями, `/wishes/new` с ошибками полей,
// `/wishes/:wishId` с диалогом удаления, `/wishes/:wishId/edit`.
// F4 T079 · SC-010: страницы T078 — `/wishlists` пустой и с вишлистами, `/wishlists/new` с ошибкой
// поля и раскрытым «Новое событие», `/wishlists/:id`, `/wishlists/:id/add`, `/wishes/:wishId`
// с блоком «Вишлисты», `/events` пустой и с событиями, `/events/new`, диалоги удаления.
// Расход лимитов: 0 × E-1, 0 × E-10 (admin — общая семья прогона; приглашение не принимают;
// участник с пустым пулом создан в `setup`, его E-10 учтён там).

test.use({ viewport: { width: 360, height: 740 } });

// Токен, которого нет в БД: формат допустим, приглашения и ссылки сброса с ним не существует.
const UNKNOWN_TOKEN = 'e2e-unknown-token';

test.describe('гость', () => {
  test('N-UX-01: «/register» при 360 px — без горизонтальной прокрутки, в том числе с ошибками полей', async ({
    page,
  }) => {
    await page.goto('/register');
    await expect(page.getByRole('heading', { level: 1, name: t('register.title') })).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Пустая форма отклоняется до запроса: E-1 не расходуется.
    await page.getByRole('button', { name: t('register.submit') }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('N-UX-01: «/login» при 360 px — без горизонтальной прокрутки', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1, name: t('login.title') })).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('N-UX-01: «/invite» с действующим токеном при 360 px — без горизонтальной прокрутки', async ({
    page,
    openContext,
  }) => {
    const { admin } = readSharedFamily();
    // Окно admin — той же ширины: `openContext` наследует `viewport` файла.
    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    await adminPage.goto('/invitations');
    const link = await createInvitation(adminPage);

    await openSecretLink(page, link);
    await expect(page.getByRole('heading', { level: 1, name: t('invite.title') })).toBeVisible();
    await expect(page.getByRole('main')).toContainText(admin.familyName);
    await expect(page.getByRole('button', { name: t('invite.submit') })).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Пустая форма отклоняется до запроса: E-10 не расходуется.
    await page.getByRole('button', { name: t('invite.submit') }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('N-UX-01: «/invite» с недействительным токеном при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    await page.goto(`/invite#${UNKNOWN_TOKEN}`);
    await expect(page.getByRole('heading', { level: 1, name: t('invite.title') })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveText(t('errors.invitationInvalid'));
    await expectNoHorizontalScroll(page);
  });

  test('N-UX-01: «/reset-password» при 360 px — без горизонтальной прокрутки: форма и отказ без токена', async ({
    page,
  }) => {
    // Страница токен при открытии не проверяет: форма показана для любого непустого фрагмента.
    await page.goto(`/reset-password#${UNKNOWN_TOKEN}`);
    await expect(
      page.getByRole('heading', { level: 1, name: t('resetPassword.title') }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: t('resetPassword.submit') })).toBeVisible();
    await expectNoHorizontalScroll(page);

    await page.goto('about:blank');
    await page.goto('/reset-password');
    await expect(page.getByRole('alert')).toHaveText(t('errors.resetLinkInvalid'));
    await expectNoHorizontalScroll(page);
  });
});

test.describe('admin общей семьи', () => {
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('N-UX-01: «/» при 360 px — без горизонтальной прокрутки, в том числе с панелью ссылки сброса', async ({
    page,
  }) => {
    const { admin } = readSharedFamily();
    await page.goto('/');
    await expectFamilyPage(page, admin.familyName);
    await expect(membersList(page).first()).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Длинная ссылка — в поле панели. admin выпускает ссылку для своего профиля:
    // чужие сценарии её не используют, сессии она не завершает.
    await membersList(page)
      .filter({ hasText: admin.displayName })
      .getByRole('button', { name: t('family.reset.action') })
      .click();
    await readSecretLink(page, t('family.reset.linkLabel'));
    await expectNoHorizontalScroll(page);
  });

  test('N-UX-01: «/invitations» при 360 px — без горизонтальной прокрутки со ссылкой, списком и диалогом отзыва', async ({
    page,
  }) => {
    await page.goto('/invitations');
    await expect(
      page.getByRole('heading', { level: 1, name: t('invitations.title') }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: t('invitations.create') })).toBeVisible();
    await expectNoHorizontalScroll(page);

    await createInvitation(page);
    const rows = page.getByRole('main').getByRole('listitem');
    await expect(rows.first()).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Диалог только открывается: в общей семье есть приглашения других сценариев.
    // F7 T043 (P-15): `rows` — история; первая запись может быть чужой и уже использованной
    // (приглашения сценариев, идущих параллельно), поэтому берётся первая кнопка «Отозвать».
    await rows
      .getByRole('button', { name: t('invitations.revoke'), exact: true })
      .first()
      .click();
    const dialog = page.getByRole('alertdialog', { name: t('invitations.revokeConfirm.title') });
    await expect(dialog).toBeVisible();
    await expectNoHorizontalScroll(page);
    await dialog.getByRole('button', { name: t('invitations.revokeConfirm.cancel') }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('N-UX-01: «/settings» при 360 px — без горизонтальной прокрутки', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: t('settings.title') })).toBeVisible();
    await expect(page.getByLabel(t('settings.language'), { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

// Желание с длинными значениями: название до 200 символов (FR-006), ссылка без мест переноса.
function longWish(suffix: string): WishRequest {
  return {
    title: `360 px ${suffix} ${'длинное название желания '.repeat(10)}`.slice(0, 200).trim(),
    description: `${'Описание желания. '.repeat(20)}${'б'.repeat(120)}`,
    url: `https://example.test/${'path-segment-'.repeat(20)}?run=${suffix}`,
    price: '999999999',
    currency: 'AED',
  };
}

test.describe('F2: участник общей семьи с пустым пулом', () => {
  // T054. Профиль из `setup` (T053); желаний под ним не создают.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_EMPTY_POOL_STATE });

  test('SC-010, N-UX-01: «/wishes» пустой при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    await page.goto('/wishes');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
    ).toBeVisible();
    await expect(page.getByText(t('wishes.pool.empty'), { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

test.describe('F2: admin общей семьи', () => {
  // T054. Желание сценария — W-2 из контекста страницы; пул admin делят сценарии.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('SC-010, N-UX-01: «/wishes» с желаниями при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    await page.goto('/');
    const wish = await createWishViaApi(page, longWish(uniqueSuffix()));

    await page.goto('/wishes');
    await expect(
      poolItems(page).getByRole('link', { name: wish.title, exact: true }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('SC-010, N-UX-01: «/wishes/new» при 360 px — без горизонтальной прокрутки, в том числе с ошибками полей', async ({
    page,
  }) => {
    await page.goto('/wishes/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.new.title') }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Ошибки трёх полей; форма отклоняется до запроса: желание не создаётся.
    await page.getByLabel(t('wishes.form.title'), { exact: true }).fill('   ');
    await page.getByLabel(t('wishes.form.url'), { exact: true }).fill('ftp://example.test');
    await page.getByLabel(t('wishes.form.price'), { exact: true }).fill('100');
    await page.getByRole('button', { name: t('wishes.form.save') }).click();
    await expect(page.getByLabel(t('wishes.form.title'), { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(page.getByLabel(t('wishes.form.currency'), { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(page).toHaveURL('/wishes/new');
    await expectNoHorizontalScroll(page);
  });

  test('SC-010, N-UX-01: «/wishes/:wishId» при 360 px — без горизонтальной прокрутки, в том числе с диалогом удаления', async ({
    page,
  }) => {
    await page.goto('/');
    const wish = await createWishViaApi(page, longWish(uniqueSuffix()));

    await page.goto(`/wishes/${wish.id}`);
    await expect(page.getByRole('heading', { level: 1, name: wish.title })).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Диалог только открывается и закрывается отменой.
    await page
      .getByRole('main')
      .getByRole('button', { name: t('wishes.view.delete'), exact: true })
      .click();
    const dialog = page.getByRole('alertdialog', { name: t('wishes.delete.confirmTitle') });
    await expect(dialog).toBeVisible();
    await expectNoHorizontalScroll(page);
    await dialog.getByRole('button', { name: t('wishes.delete.cancel'), exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('SC-010, N-UX-01: «/wishes/:wishId/edit» при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    await page.goto('/');
    const wish = await createWishViaApi(page, longWish(uniqueSuffix()));

    await page.goto(`/wishes/${wish.id}/edit`);
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.edit.title') }),
    ).toBeVisible();
    await expect(page.getByLabel(t('wishes.form.title'), { exact: true })).toHaveValue(wish.title);
    await expectNoHorizontalScroll(page);
  });
});

// F3: магазин 100 символов без мест переноса (R-16) и картинка (R-22) к длинному желанию F2.
function longWishWithImage(suffix: string, image: string): WishRequest {
  return {
    ...longWish(suffix),
    imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/${image}.png`,
    store: `Магазин-${'м'.repeat(100)}`.slice(0, 100),
    parseStatus: 'success',
  };
}

test.describe('F3: admin общей семьи', () => {
  // T075 · SC-011, N-UX-01: пул с миниатюрами и длинным магазином, `/wishes/new` с миниатюрой
  // и сообщением о сбое, `/wishes/:wishId` с картинкой. Ответы W-6 — `page.route`
  // (`mockParse`) по контракту `LinkParseResult`; картинки — из файла (`routeLinkImages`).
  // T095 · FR-049: `/wishlists/:wishlistId` с миниатюрой и длинным магазином.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6.
  test.use({ storageState: SHARED_ADMIN_STATE });

  const formImage = (page: Page) =>
    page.getByRole('main').getByRole('figure', { name: t('wishes.form.image') });

  test('SC-011, N-UX-01: «/wishes» с миниатюрами и длинным магазином при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    const run = uniqueSuffix();
    await routeLinkImages(page.context());
    await page.goto('/');
    const wish = await createWishViaApi(page, longWishWithImage(run, `mobile-pool-${run}`));

    await page.goto('/wishes');
    const row = poolItems(page).filter({
      has: page.getByRole('link', { name: wish.title, exact: true }),
    });
    // Картинки `routeLinkImages` — PNG 1 × 1: `naturalWidth` 1 — картинка загружена.
    await expect(row.locator('img')).toHaveJSProperty('naturalWidth', 1);
    await expect(row).toContainText(`Магазин-${'м'.repeat(91)}`);
    await expectNoHorizontalScroll(page);
  });

  test('SC-011, N-UX-01: «/wishes/new» с миниатюрой и с сообщением о сбое при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    const run = uniqueSuffix();
    await routeLinkImages(page.context());
    const parse = await mockParse(page);
    await page.goto('/wishes/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.new.title') }),
    ).toBeVisible();

    // Миниатюра, длинная ссылка, длинное название и магазин из разбора.
    parse.respond({
      status: 'success',
      title: longWish(run).title,
      price: '999999999',
      currency: 'AED',
      imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/mobile-form-${run}.png`,
      store: `Магазин-${'м'.repeat(100)}`.slice(0, 100),
    });
    await urlField(page).fill(longWish(run).url ?? '');
    await urlField(page).blur();
    await expect(formImage(page).locator('img')).toHaveJSProperty('naturalWidth', 1);
    await expect(
      formImage(page).getByRole('button', { name: t('wishes.form.removeImage'), exact: true }),
    ).toBeVisible();
    expect(parse.count).toBe(1);
    await expectNoHorizontalScroll(page);

    // Сообщение о сбое: новая ссылка.
    parse.respond({ status: 'failed' });
    await urlField(page).fill(
      `https://shop.example.test/${'failed-segment-'.repeat(20)}?run=${run}`,
    );
    await urlField(page).blur();
    await expect(parseStatus(page)).toHaveText(t('wishes.form.parseFailed'));
    await expect(formImage(page)).toHaveCount(0);
    expect(parse.count).toBe(2);
    await expectNoHorizontalScroll(page);
  });

  test('SC-011, N-UX-01: «/wishes/:wishId» с картинкой при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    const run = uniqueSuffix();
    await routeLinkImages(page.context());
    await page.goto('/');
    const wish = await createWishViaApi(page, longWishWithImage(run, `mobile-view-${run}`));

    await page.goto(`/wishes/${wish.id}`);
    await expect(page.getByRole('heading', { level: 1, name: wish.title })).toBeVisible();
    await expect(page.getByRole('main').locator('img.wish-image')).toHaveJSProperty(
      'naturalWidth',
      1,
    );
    await expectNoHorizontalScroll(page);
  });

  test('F3 T095 FR-049, N-UX-01: «/wishlists/:wishlistId» с миниатюрой и длинным магазином при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    // Вишлист и желания сценария — L-2, L-7, W-2; удаляются в конце (пул admin делят сценарии).
    const run = uniqueSuffix();
    await routeLinkImages(page.context());
    await page.goto('/');
    // Данные создаются внутри `try`: уборка — при сбое на любом шаге, в том числе на L-2.
    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    try {
      const withImage = await createWishViaApi(
        page,
        longWishWithImage(run, `mobile-wishlist-${run}`),
      );
      wishIds.push(withImage.id);
      const withoutImage = await createWishViaApi(page, longWish(`${run}-f2`));
      wishIds.push(withoutImage.id);
      const wishlist = await createWishlistViaApi(page, longTitle('360 px вишлист F3', run));
      wishlistIds.push(wishlist.id);

      await addWishesViaApi(page, wishlist.id, [withImage.id, withoutImage.id]);
      await page.goto(`/wishlists/${wishlist.id}`);
      await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
      const row = listItems(page).filter({
        has: page.getByRole('link', { name: withImage.title, exact: true }),
      });
      // Картинки `routeLinkImages` — PNG 1 × 1: `naturalWidth` 1 — картинка загружена.
      await expect(row.locator('img')).toHaveJSProperty('naturalWidth', 1);
      await expect(row).toContainText(`Магазин-${'м'.repeat(91)}`);
      await expect(
        row.getByRole('button', { name: t('wishlists.view.removeWish'), exact: true }),
      ).toBeVisible();
      await expectNoHorizontalScroll(page);
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });

  // Ручной проход F3, шаг 27: при длинном названии и ссылке кнопка «Исключить» сжималась,
  // подпись переносилась по слогам. Язык страницы — подмена E-2 (`routeProfileLanguage`).
  for (const language of ['ru', 'en'] as const) {
    test(`F3 T095 FR-049, N-UX-01, шаг 27 (${language}): «/wishlists/:wishlistId» при 360 px — название 200 и ссылка 2000 символов, кнопка «Исключить» целиком в строке, подпись в одну строку`, async ({
      page,
    }) => {
      await expectLongLinkRemoveButtonFits(page, language);
    });
  }
});

// Длинное название без пробелов в конце: проверка переноса в узкой колонке.
function longTitle(prefix: string, suffix: string): string {
  return `${prefix} ${suffix} ${'длинноеназваниебезпробелов'.repeat(4)} ${'слово '.repeat(20)}`
    .slice(0, 200)
    .trim();
}

test.describe('F4: участник общей семьи с пустым пулом', () => {
  // T079. Профиль из `setup`: вишлистов и событий у него нет, сценарии их не создают.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_EMPTY_POOL_STATE });

  test('SC-010, N-UX-01: «/wishlists» и «/events» пустые при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    await page.goto('/wishlists');
    await expect(page.getByText(t('wishlists.list.empty'), { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);

    await page.goto('/events');
    await expect(page.getByText(t('events.list.empty'), { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

test.describe('F4: admin общей семьи', () => {
  // T079. Желание, событие и вишлист сценария — W-2, EV-2, L-2, L-7, с длинными названиями;
  // удаляются в конце (R-1 ревью). Проверки не опираются на первую страницу пула.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('SC-010, N-UX-01: вишлисты, вишлист, пул для выбора, желание с блоком «Вишлисты», события и диалоги удаления при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    await page.goto('/');
    let fixture: Partial<WishlistFixture> = {};

    try {
      fixture = await createWishlistFixture(page, {
        wish: longWish(suffix),
        event: longTitle('360 px событие', suffix),
        wishlist: longTitle('360 px вишлист', suffix),
      });
      const { wish, event, wishlist } = fixture as WishlistFixture;

      await test.step('«/wishlists» с вишлистами', async () => {
        await page.goto('/wishlists');
        await expect(
          listItems(page).getByRole('link', { name: wishlist.title, exact: true }),
        ).toBeVisible();
        await expectNoHorizontalScroll(page);
      });

      await test.step('«/wishlists/:id» с событием и желанием; диалог удаления', async () => {
        await page.goto(`/wishlists/${wishlist.id}`);
        await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
        await expect(
          listItems(page).getByRole('link', { name: wish.title, exact: true }),
        ).toBeVisible();
        await expectNoHorizontalScroll(page);

        await page
          .getByRole('main')
          .getByRole('button', { name: t('wishlists.view.delete'), exact: true })
          .click();
        const dialog = page.getByRole('alertdialog', { name: t('wishlists.delete.confirmTitle') });
        await expect(dialog).toBeVisible();
        await expectNoHorizontalScroll(page);
        await dialog
          .getByRole('button', { name: t('wishlists.delete.cancel'), exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
      });

      await test.step('«/wishlists/:id/add»', async () => {
        await page.goto(`/wishlists/${wishlist.id}/add`);
        await expect(page.getByRole('main').getByRole('checkbox').first()).toBeVisible();
        await expectNoHorizontalScroll(page);
      });

      await test.step('«/wishes/:wishId» с блоком «Вишлисты»', async () => {
        await page.goto(`/wishes/${wish.id}`);
        await expect(
          page.getByRole('main').getByRole('checkbox', { name: wishlist.title, exact: true }),
        ).toBeChecked();
        await expectNoHorizontalScroll(page);
      });

      await test.step('«/events» с событиями; диалог удаления', async () => {
        await page.goto('/events');
        const item = listItems(page).filter({ hasText: event.title });
        await expect(item).toHaveCount(1);
        await expectNoHorizontalScroll(page);

        await item.getByRole('button', { name: t('events.list.delete'), exact: true }).click();
        const dialog = page.getByRole('alertdialog', { name: t('events.delete.confirmTitle') });
        await expect(dialog).toBeVisible();
        await expectNoHorizontalScroll(page);
        await dialog.getByRole('button', { name: t('events.delete.cancel'), exact: true }).click();
        await expect(dialog).toHaveCount(0);
      });
    } finally {
      await deleteWishlistFixture(page, fixture);
    }
  });

  test('SC-010, N-UX-01: «/wishlists/new» с ошибкой поля и раскрытым «Новое событие», «/events/new» при 360 px — без горизонтальной прокрутки', async ({
    page,
  }) => {
    await page.goto('/wishlists/new');
    await page
      .getByLabel(t('wishlists.form.event'), { exact: true })
      .selectOption({ label: t('wishlists.form.newEvent') });
    await expect(page.getByRole('group', { name: t('wishlists.form.newEvent') })).toBeVisible();
    // Название из пробелов отклоняется до запроса: вишлист и событие не создаются.
    await page.getByLabel(t('wishlists.form.title'), { exact: true }).fill('   ');
    await page.getByRole('button', { name: t('wishlists.form.save') }).click();
    await expect(page.getByLabel(t('wishlists.form.title'), { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(page).toHaveURL('/wishlists/new');
    await expectNoHorizontalScroll(page);

    await page.goto('/events/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('events.new.title') }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});
