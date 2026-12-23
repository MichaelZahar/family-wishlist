import type { Page } from '@playwright/test';

import {
  expect,
  expectFamilyPage,
  expectLoginPage,
  LOCALE,
  registerFamily,
  signOut,
  submitLogin,
  t,
  test,
  uniqueAccount,
  uniqueFamilyName,
  uniqueSuffix,
} from './support/app.ts';
import { readSharedFamily, SHARED_ADMIN_STATE } from './support/shared-family.ts';
import { createWishesViaApi, poolItems } from './support/wishes.ts';

// F2 · Пул желаний (specs/002-wish-pool). Желания создаются через UI или W-2 из контекста
// страницы: лимитов у роутов желаний нет (quickstart.md, «Автоматическая проверка»).
// Пул admin общей семьи растёт между прогонами: сценарии проверяют только свои желания.
// Расход лимитов (файл): 2 × E-1 (US1, US5), 0 × E-10.

async function openPool(page: Page) {
  await page
    .getByRole('navigation', { name: t('nav.label') })
    .getByRole('link', { name: t('nav.wishes') })
    .click();
  await expect(page).toHaveURL('/wishes');
  await expect(page.getByRole('heading', { level: 1, name: t('wishes.pool.title') })).toBeVisible();
}

async function openCreateForm(page: Page) {
  await page
    .getByRole('main')
    .getByRole('link', { name: t('wishes.pool.create') })
    .click();
  await expect(page).toHaveURL('/wishes/new');
  await expect(page.getByRole('heading', { level: 1, name: t('wishes.new.title') })).toBeVisible();
}

interface WishFields {
  title: string;
  description?: string;
  url?: string;
  price?: string;
  currency?: string;
}

// Заполняет открытую форму `/wishes/new` и отправляет её.
async function submitWishForm(page: Page, wish: WishFields) {
  await page.getByLabel(t('wishes.form.title'), { exact: true }).fill(wish.title);
  if (wish.description !== undefined) {
    await page.getByLabel(t('wishes.form.description'), { exact: true }).fill(wish.description);
  }
  if (wish.url !== undefined) {
    await page.getByLabel(t('wishes.form.url'), { exact: true }).fill(wish.url);
  }
  if (wish.price !== undefined) {
    await page.getByLabel(t('wishes.form.price'), { exact: true }).fill(wish.price);
  }
  if (wish.currency !== undefined) {
    await page.getByLabel(t('wishes.form.currency'), { exact: true }).selectOption(wish.currency);
  }
  await page.getByRole('button', { name: t('wishes.form.save') }).click();
}

// Отказ формы: ошибка под полем, связанная с ним; страница создания остаётся открытой.
async function expectFieldError(page: Page, label: string, errorKey: string) {
  const field = page.getByLabel(label, { exact: true });
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription(t(errorKey));
  await expect(page).toHaveURL('/wishes/new');
}

test.describe('US1: создание желания', () => {
  // T028 · User Story 1 · quickstart.md, шаги 1–4 (AC-1, AC-2, AC-6; FR-019, FR-018, FR-002,
  // FR-012). Пустое состояние требует нового профиля: регистрация, а не общая семья.
  // Расход лимитов: 1 × E-1, 0 × E-10.

  test('AC-1, AC-2, AC-6: пустой пул; созданное желание первое; цена по локали; ссылка посимвольно; ошибки полей', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    const trip = { title: `Поездка в Абу-Даби ${suffix}`, description: 'Неделя у моря' };
    const headphones = { title: `Наушники ${suffix}`, url: 'https://example.test/item?id=1' };

    await registerFamily(page, uniqueAccount('wishes'), uniqueFamilyName());

    await test.step('quickstart, шаг 1 (FR-019): «Мои желания» — пустое состояние с действием «Создать желание»', async () => {
      await openPool(page);
      await expect(page.getByText(t('wishes.pool.empty'), { exact: true })).toBeVisible();
      await expect(
        page.getByRole('main').getByRole('link', { name: t('wishes.pool.create') }),
      ).toBeVisible();
      await expect(poolItems(page)).toHaveCount(0);
    });

    await test.step('quickstart, шаг 2 (AC-1, FR-018): цена `1 500,50` `AED` — желание первое, цена по локали', async () => {
      await openCreateForm(page);
      await submitWishForm(page, { ...trip, price: '1 500,50', currency: 'AED' });

      await expect(page).toHaveURL('/wishes');
      const first = poolItems(page).first();
      await expect(first.getByRole('link', { name: trip.title, exact: true })).toBeVisible();
      const expectedPrice = new Intl.NumberFormat(LOCALE, {
        style: 'currency',
        currency: 'AED',
      }).format(1500.5);
      await expect(first.getByText(expectedPrice, { exact: true })).toBeVisible();
      await expect(poolItems(page)).toHaveCount(1);
    });

    await test.step('quickstart, шаг 3 (AC-2, FR-002): желание со ссылкой первое, ссылка совпадает посимвольно', async () => {
      await openCreateForm(page);
      await submitWishForm(page, headphones);

      await expect(page).toHaveURL('/wishes');
      const items = poolItems(page);
      await expect(items).toHaveCount(2);
      await expect(
        items.first().getByRole('link', { name: headphones.title, exact: true }),
      ).toBeVisible();
      const link = items.first().getByRole('link', { name: headphones.url, exact: true });
      await expect(link).toHaveAttribute('href', headphones.url);
      await expect(link).toHaveText(headphones.url);
      await expect(items.nth(1).getByRole('link', { name: trip.title, exact: true })).toBeVisible();
    });

    const rejected = {
      blankTitle: `Пробелы ${suffix}`,
      ftp: `Ссылка ftp ${suffix}`,
      noCurrency: `Цена без валюты ${suffix}`,
    };

    await test.step('quickstart, шаг 4 (AC-6, FR-012): название из пробелов — ошибка под полем «Название»', async () => {
      await page.goto('/wishes/new');
      await submitWishForm(page, { title: '   ', description: rejected.blankTitle });
      await expectFieldError(page, t('wishes.form.title'), 'wishes.form.errors.titleRequired');
    });

    await test.step('quickstart, шаг 4 (AC-6, FR-012): ссылка `ftp://example.test` — ошибка под полем «Ссылка»', async () => {
      await page.goto('/wishes/new');
      await submitWishForm(page, { title: rejected.ftp, url: 'ftp://example.test' });
      await expectFieldError(page, t('wishes.form.url'), 'wishes.form.errors.urlInvalid');
    });

    await test.step('quickstart, шаг 4 (AC-6, FR-012): цена без валюты — ошибка под полем «Валюта»', async () => {
      await page.goto('/wishes/new');
      await submitWishForm(page, { title: rejected.noCurrency, price: '100' });
      await expectFieldError(
        page,
        t('wishes.form.currency'),
        'wishes.form.errors.currencyRequired',
      );
    });

    await test.step('quickstart, шаг 4 (AC-6): отклонённые желания не созданы — в пуле прежние два', async () => {
      await page.goto('/wishes');
      const items = poolItems(page);
      await expect(items).toHaveCount(2);
      await expect(
        items.first().getByRole('link', { name: headphones.title, exact: true }),
      ).toBeVisible();
      await expect(items.nth(1).getByRole('link', { name: trip.title, exact: true })).toBeVisible();
      for (const title of [rejected.blankTitle, rejected.ftp, rejected.noCurrency]) {
        await expect(page.getByRole('main')).not.toContainText(title);
      }
    });
  });
});

test.describe('US2: свой пул и чужое желание', () => {
  // T035 · User Story 2 · quickstart.md, шаги 10, 11, 15 (AC-7, ✅ Q-28, FR-027, FR-030).
  // Два контекста общей семьи: admin — сохранённая сессия, участник — вход в новом контексте.
  // Выход — только под участником: выход из общей сессии admin запрещён.
  // Расход лимитов: 0 × E-1, 0 × E-10; входов участника — 1.

  test('AC-7, Q-28, FR-030: чужое желание не найдено; в пуле только свои; после выхода /wishes ведёт на /login', async ({
    openContext,
  }) => {
    const { admin, member } = readSharedFamily();
    const suffix = uniqueSuffix();
    const adminWish = {
      title: `Желание admin ${suffix}`,
      description: `Описание admin ${suffix}`,
      price: '2500',
      currency: 'EUR',
    };
    const memberWish = { title: `Желание участника ${suffix}` };

    const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
    const memberPage = await (await openContext()).newPage();

    await test.step('участник общей семьи входит в новом контексте', async () => {
      await memberPage.goto('/login');
      expect(await submitLogin(memberPage, member.email, member.password)).toBe(200);
      await expectFamilyPage(memberPage, admin.familyName);
    });

    let adminWishPath = '';
    await test.step('admin и участник создают по желанию', async () => {
      await adminPage.goto('/');
      await openPool(adminPage);
      await openCreateForm(adminPage);
      await submitWishForm(adminPage, adminWish);
      await expect(adminPage).toHaveURL('/wishes');
      // Только наличие: пул admin общей семьи меняют параллельные сценарии. Порядок «новое
      // первым» (AC-2) проверяет US1 на своей семье (C11, решение владельца 2026-12-23).
      const adminLink = poolItems(adminPage).getByRole('link', {
        name: adminWish.title,
        exact: true,
      });
      await expect(adminLink).toBeVisible();
      adminWishPath = (await adminLink.getAttribute('href')) ?? '';
      expect(adminWishPath).toMatch(/^\/wishes\/[0-9a-f-]{36}$/);

      await openPool(memberPage);
      await openCreateForm(memberPage);
      await submitWishForm(memberPage, memberWish);
      await expect(memberPage).toHaveURL('/wishes');
      await expect(
        poolItems(memberPage).first().getByRole('link', { name: memberWish.title, exact: true }),
      ).toBeVisible();
    });

    await test.step('quickstart, шаг 10 (AC-7, FR-027): участник открывает желание admin — «не найдено» без данных желания', async () => {
      await memberPage.goto(adminWishPath);
      const main = memberPage.getByRole('main');
      await expect(main.getByRole('alert')).toHaveText(t('errors.notFound'));
      await expect(main.getByRole('link', { name: t('wishes.view.backToPool') })).toBeVisible();
      await expect(memberPage.locator('body')).not.toContainText(adminWish.title);
      await expect(memberPage.locator('body')).not.toContainText(adminWish.description);
      await expect(main.getByRole('heading', { level: 1 })).toHaveCount(0);

      // Владельцу то же желание открывается: отказ — из-за чужого пула, а не из-за адреса.
      await adminPage.goto(adminWishPath);
      await expect(
        adminPage.getByRole('heading', { level: 1, name: adminWish.title }),
      ).toBeVisible();
    });

    await test.step('quickstart, шаг 11 (✅ Q-28): каждый видит в пуле только свои желания', async () => {
      await memberPage.goto('/wishes');
      await expect(
        memberPage.getByRole('main').getByRole('link', { name: memberWish.title, exact: true }),
      ).toBeVisible();
      await expect(memberPage.getByRole('main')).not.toContainText(adminWish.title);

      await adminPage.goto('/wishes');
      await expect(
        adminPage.getByRole('main').getByRole('link', { name: adminWish.title, exact: true }),
      ).toBeVisible();
      await expect(adminPage.getByRole('main')).not.toContainText(memberWish.title);
    });

    await test.step('quickstart, шаг 15 (FR-030): участник выходит — /wishes ведёт на /login', async () => {
      await signOut(memberPage);
      await memberPage.goto('/wishes');
      await expectLoginPage(memberPage);
      await memberPage.goto(adminWishPath);
      await expectLoginPage(memberPage);
      await expect(memberPage.locator('body')).not.toContainText(adminWish.title);
    });
  });
});

function formatPrice(amount: number, currency: string): string {
  return new Intl.NumberFormat(LOCALE, { style: 'currency', currency }).format(amount);
}

// Открывает страницу `/wishes/:wishId` из пула: одно действие — ссылка-название.
async function openWishFromPool(page: Page, title: string) {
  await poolItems(page).getByRole('link', { name: title, exact: true }).click();
  await expect(page).toHaveURL(/^[^?#]*\/wishes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

test.describe('US3: изменение желания', () => {
  // T040 · User Story 3 · quickstart.md, шаги 5–7 (SC-002, AC-4, ✅ Q-23; FR-015, FR-020,
  // FR-021). admin общей семьи; желания сценария — W-2 из контекста страницы.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('SC-002, AC-4, Q-23: изменение за 2 действия из пула; новые значения в пуле, место прежнее; ссылка удаляется', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    const older = { title: `Старое желание ${suffix}` };
    const trip = {
      title: `Поездка в Абу-Даби ${suffix}`,
      description: 'Неделя у моря',
      price: '1500.50',
      currency: 'AED',
    };
    // Адрес уникален на запуск: пул admin делят сценарии.
    const headphones = {
      title: `Наушники ${suffix}`,
      url: `https://example.test/item?id=1&run=${suffix}`,
    };
    const newer = { title: `Новое желание ${suffix}` };
    const renamedTrip = `Поездка в Дубай ${suffix}`;

    await page.goto('/');
    // Порядок создания: в пуле сверху вниз — newer, headphones, trip, older.
    await createWishesViaApi(page, [older, trip, headphones, newer]);

    // Желания сценария в пуле сверху вниз; желания других сценариев между ними не проверяются.
    async function expectScenarioOrder(titles: readonly string[]) {
      const items = poolItems(page).filter({ hasText: suffix });
      await expect(items).toHaveCount(titles.length);
      for (const [index, title] of titles.entries()) {
        await expect(
          items.nth(index).getByRole('link', { name: title, exact: true }),
        ).toBeVisible();
      }
    }

    await test.step('quickstart, шаг 5 (SC-002, FR-015): из пула форма изменения открывается за 2 действия, все поля заполнены', async () => {
      await page.goto('/');
      await openPool(page);
      await expectScenarioOrder([newer.title, headphones.title, trip.title, older.title]);

      // Действие 1: название в пуле.
      await openWishFromPool(page, trip.title);
      // Действие 2: «Изменить».
      await page
        .getByRole('main')
        .getByRole('link', { name: t('wishes.view.edit'), exact: true })
        .click();
      await expect(page).toHaveURL(/\/wishes\/[0-9a-f-]{36}\/edit$/);
      await expect(
        page.getByRole('heading', { level: 1, name: t('wishes.edit.title') }),
      ).toBeVisible();

      await expect(page.getByLabel(t('wishes.form.title'), { exact: true })).toHaveValue(
        trip.title,
      );
      await expect(page.getByLabel(t('wishes.form.description'), { exact: true })).toHaveValue(
        trip.description,
      );
      await expect(page.getByLabel(t('wishes.form.url'), { exact: true })).toHaveValue('');
      await expect(page.getByLabel(t('wishes.form.price'), { exact: true })).toHaveValue(
        trip.price,
      );
      await expect(page.getByLabel(t('wishes.form.currency'), { exact: true })).toHaveValue(
        trip.currency,
      );
    });

    await test.step('quickstart, шаг 6 (AC-4, FR-021): новые название и цена видны в пуле; место желания прежнее', async () => {
      await page.getByLabel(t('wishes.form.title'), { exact: true }).fill(renamedTrip);
      await page.getByLabel(t('wishes.form.price'), { exact: true }).fill('2 000');
      await page.getByRole('button', { name: t('wishes.form.save') }).click();

      await expect(page.getByRole('heading', { level: 1, name: renamedTrip })).toBeVisible();
      await openPool(page);
      await expectScenarioOrder([newer.title, headphones.title, renamedTrip, older.title]);
      const item = poolItems(page).filter({
        has: page.getByRole('link', { name: renamedTrip, exact: true }),
      });
      await expect(item.getByText(formatPrice(2000, trip.currency), { exact: true })).toBeVisible();
      await expect(page.getByRole('main')).not.toContainText(trip.title);
    });

    await test.step('quickstart, шаг 7 (✅ Q-23): после удаления ссылки желание без ссылки', async () => {
      await openWishFromPool(page, headphones.title);
      await expect(
        page.getByRole('main').getByRole('link', { name: headphones.url, exact: true }),
      ).toBeVisible();
      await page
        .getByRole('main')
        .getByRole('link', { name: t('wishes.view.edit'), exact: true })
        .click();
      const url = page.getByLabel(t('wishes.form.url'), { exact: true });
      await expect(url).toHaveValue(headphones.url);
      await url.fill('');
      await page.getByRole('button', { name: t('wishes.form.save') }).click();

      await expect(page.getByRole('heading', { level: 1, name: headphones.title })).toBeVisible();
      await expect(page.getByRole('main')).not.toContainText(headphones.url);

      await openPool(page);
      await expectScenarioOrder([newer.title, headphones.title, renamedTrip, older.title]);
      await expect(page.getByRole('main')).not.toContainText(headphones.url);
    });
  });
});

test.describe('US4: удаление желания', () => {
  // T045 · User Story 4 · quickstart.md, шаги 8–9 (AC-5; FR-022…FR-024). admin общей семьи;
  // желание сценария — W-2 из контекста страницы. У кнопки «Удалить» на странице и у кнопки
  // подтверждения один текст: подтверждение ищется внутри `alertdialog`.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('AC-5, FR-022: «Отмена» оставляет желание; подтверждение удаляет его из пула, адрес — «не найдено»', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    const neighbour = { title: `Соседнее желание ${suffix}` };
    const target = { title: `Удаляемое желание ${suffix}`, description: `Описание ${suffix}` };

    await page.goto('/');
    const [, created] = await createWishesViaApi(page, [neighbour, target]);
    if (!created) throw new Error('W-2 не вернул желание');
    const wishPath = `/wishes/${created.id}`;

    const deleteButton = page
      .getByRole('main')
      .getByRole('button', { name: t('wishes.view.delete'), exact: true })
      .first();
    const dialog = page.getByRole('alertdialog', { name: t('wishes.delete.confirmTitle') });

    await test.step('quickstart, шаг 8 (FR-022): «Удалить» → «Отмена» — желание на месте', async () => {
      await openPool(page);
      await openWishFromPool(page, target.title);
      await expect(page).toHaveURL(wishPath);

      await deleteButton.click();
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(t('wishes.delete.confirmText'));
      await dialog.getByRole('button', { name: t('wishes.delete.cancel'), exact: true }).click();
      await expect(dialog).toHaveCount(0);

      await expect(page).toHaveURL(wishPath);
      await expect(page.getByRole('heading', { level: 1, name: target.title })).toBeVisible();
      await openPool(page);
      await expect(
        poolItems(page).getByRole('link', { name: target.title, exact: true }),
      ).toBeVisible();
    });

    await test.step('quickstart, шаг 9 (AC-5, FR-023, FR-024): подтверждение — желания нет в пуле, адрес показывает «не найдено»', async () => {
      await openWishFromPool(page, target.title);
      await deleteButton.click();
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: t('wishes.delete.confirm'), exact: true }).click();

      await expect(page).toHaveURL('/wishes');
      await expect(
        page.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
      ).toBeVisible();
      await expect(
        poolItems(page).getByRole('link', { name: neighbour.title, exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('main')).not.toContainText(target.title);

      await page.goto(wishPath);
      const main = page.getByRole('main');
      await expect(main.getByRole('alert')).toHaveText(t('errors.notFound'));
      await expect(main.getByRole('link', { name: t('wishes.view.backToPool') })).toBeVisible();
      await expect(page.locator('body')).not.toContainText(target.title);
      await expect(page.locator('body')).not.toContainText(target.description);
    });
  });
});

test.describe('US5: большой пул', () => {
  // T050 · User Story 5 (AC-3; FR-016, FR-017). Точный состав пула — новый профиль:
  // регистрация. 120 желаний — W-2 из контекста страницы с заголовком `Origin`.
  // Расход лимитов: 1 × E-1, 0 × E-10.

  const TOTAL = 120;

  test('AC-3: пул показывает 50, «Показать ещё» — 100, ещё раз — 120; кнопки больше нет, повторов нет, новые первыми', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    await registerFamily(page, uniqueAccount('wishes-many'), uniqueFamilyName());

    const titles = Array.from(
      { length: TOTAL },
      (_, index) => `Желание ${String(index + 1).padStart(3, '0')} ${suffix}`,
    );
    const created = await createWishesViaApi(
      page,
      titles.map((title) => ({ title })),
    );
    expect(created).toHaveLength(TOTAL);

    await openPool(page);
    const items = poolItems(page);
    const loadMore = page
      .getByRole('main')
      .getByRole('button', { name: t('wishes.pool.loadMore'), exact: true });

    await test.step('первая страница — 50 желаний, есть «Показать ещё»', async () => {
      await expect(items).toHaveCount(50);
      await expect(loadMore).toBeVisible();
    });

    await test.step('«Показать ещё» — 100 желаний', async () => {
      await loadMore.click();
      await expect(items).toHaveCount(100);
      await expect(loadMore).toBeEnabled();
    });

    await test.step('ещё раз — 120 желаний, кнопки «Показать ещё» нет', async () => {
      await loadMore.click();
      await expect(items).toHaveCount(TOTAL);
      await expect(loadMore).toHaveCount(0);
    });

    await test.step('каждое желание показано ровно один раз', async () => {
      const shown = await items.getByRole('link').allTextContents();
      expect(shown).toHaveLength(TOTAL);
      expect(new Set(shown).size).toBe(TOTAL);
      expect([...shown].sort()).toEqual([...titles].sort());
    });

    await test.step('FR-013, ✅ Q-29: порядок — новые первыми, обратный порядку создания', async () => {
      // Желания создаются последовательно, каждое — отдельным запросом W-2: время создания
      // (`timestamptz(3)`) строго растёт, порядок пула однозначен.
      const shown = await items.getByRole('link').allTextContents();
      expect(shown).toEqual(created.map((wish) => wish.title).reverse());
    });
  });
});
