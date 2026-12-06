import type { Page } from '@playwright/test';

import { expect, t, test, uniqueSuffix } from './support/app.ts';
import { SHARED_ADMIN_STATE, SHARED_EMPTY_POOL_STATE } from './support/shared-family.ts';
import { createWishesViaApi, poolItems } from './support/wishes.ts';
import { listItems, listWishlistsViaApi, openWishlists } from './support/wishlists.ts';

// F4 · Вишлисты (specs/003-wishlists). Вишлисты и желания создаются через UI или L-2, W-2 из
// контекста страницы: лимитов частоты у этих роутов нет (quickstart.md, «Автоматическая проверка»).
// Вишлисты admin общей семьи накапливаются между прогонами: сценарии проверяют только свои.
// Расход лимитов (файл): 0 × E-1, 0 × E-10.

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
  // Вишлисты сценария не удаляются: L-5 появится в US4 (T058). Расход лимитов: 0 × E-1, 0 × E-10.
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
      const items = listItems(page);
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
  });

  test('AC-15: вишлист с названием из пробелов — ошибка под полем, вишлист не создан', async ({
    page,
  }) => {
    await page.goto('/');
    const before = await listWishlistsViaApi(page);

    await openWishlists(page);
    await openCreateForm(page);
    await submitWishlistForm(page, '   ');

    const field = page.getByLabel(t('wishlists.form.title'), { exact: true });
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAccessibleDescription(t('wishlists.form.errors.titleRequired'));
    await expect(page).toHaveURL('/wishlists/new');
    expect(await listWishlistsViaApi(page)).toEqual(before);
  });
});
