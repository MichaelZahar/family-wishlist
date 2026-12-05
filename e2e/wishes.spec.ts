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

// F2 · Пул желаний (specs/002-wish-pool). Желания создаются через UI: лимитов у роутов
// желаний нет (quickstart.md, «Автоматическая проверка»).

function poolItems(page: Page) {
  return page.getByRole('main').getByRole('listitem');
}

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
      const adminLink = poolItems(adminPage)
        .first()
        .getByRole('link', { name: adminWish.title, exact: true });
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
