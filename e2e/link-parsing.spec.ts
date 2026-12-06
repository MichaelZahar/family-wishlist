import type { Page } from '@playwright/test';

import { LOCALE, t, uniqueSuffix } from './support/app.ts';
import {
  CLIPBOARD_PERMISSIONS,
  CP1251_PAGE,
  expect,
  FULL_PAGE,
  isParseRequest,
  parseStatus,
  pasteUrl,
  routeLinkImages,
  test,
  TITLE_ONLY_PAGE,
  urlField,
  waitForParse,
  XSS_PAGE,
} from './support/link-pages.ts';
import {
  SHARED_PARSE_MEMBER_1_STATE,
  SHARED_PARSE_MEMBER_2_STATE,
} from './support/shared-family.ts';
import { poolItems } from './support/wishes.ts';

// F3 · Разбор ссылок (specs/004-link-parsing). Страницы магазина отдаёт локальный сервер
// `e2e/support/link-pages.ts` на `127.0.0.1`; API разбирает их при `LINK_PARSE_ALLOW_LOOPBACK=true`
// (`playwright.config.ts`). Картинки `https://images.example.test/…` — `page.route` из файла.
// Сценарии идут под участниками общей семьи T050 (`shared-family.setup.ts`): участник 1 — US1,
// участник 2 — US2. Ссылки сценариев уникальны на запуск (query `run`): пул участника делят
// сценарии и повтор в CI.
// Расход лимитов (файл): 0 × E-1, 0 × E-10; W-6 — 7 × участник 1, 9 × участник 2.

const titleField = (page: Page) => page.getByLabel(t('wishes.form.title'), { exact: true });
const priceField = (page: Page) => page.getByLabel(t('wishes.form.price'), { exact: true });
const currencyField = (page: Page) => page.getByLabel(t('wishes.form.currency'), { exact: true });
const storeField = (page: Page) => page.getByLabel(t('wishes.form.store'), { exact: true });
// Миниатюра формы: `figure` с подписью «Картинка» (R-22).
const formImage = (page: Page) =>
  page.getByRole('main').getByRole('figure', { name: t('wishes.form.image') });
// Картинка декоративная (`alt=""`): роли `img` у неё нет.
const formImageElement = (page: Page) => formImage(page).locator('img');
const saveButton = (page: Page) => page.getByRole('button', { name: t('wishes.form.save') });

function formatPrice(amount: number, currency: string): string {
  return new Intl.NumberFormat(LOCALE, { style: 'currency', currency }).format(amount);
}

async function openCreateForm(page: Page) {
  await page.goto('/wishes/new');
  await expect(page.getByRole('heading', { level: 1, name: t('wishes.new.title') })).toBeVisible();
}

// Желание со ссылкой `url` — первое в пуле; возвращает адрес страницы желания.
async function expectFirstInPool(page: Page, title: string, url: string): Promise<string> {
  await expect(page).toHaveURL('/wishes');
  const first = poolItems(page).first();
  const titleLink = first.getByRole('link', { name: title, exact: true });
  await expect(titleLink).toBeVisible();
  // FR-009: ссылка — как вставлена, посимвольно.
  await expect(first.getByRole('link', { name: url, exact: true })).toHaveAttribute('href', url);
  const path = (await titleLink.getAttribute('href')) ?? '';
  expect(path).toMatch(/^\/wishes\/[0-9a-f-]{36}$/);
  return path;
}

// W-3 из контекста страницы: поля F3 сохранённого желания.
async function readWish(page: Page, path: string) {
  return page.evaluate(async (wishPath) => {
    const response = await fetch(`/api${wishPath}`, { credentials: 'include' });
    const wish = (await response.json()) as Record<string, unknown>;
    return {
      status: response.status,
      title: wish.title,
      url: wish.url,
      price: wish.price,
      currency: wish.currency,
      store: wish.store,
      imageUrl: wish.imageUrl,
      parseStatus: wish.parseStatus,
    };
  }, path);
}

test.describe('US1: заполнение формы по ссылке', () => {
  // T051 · User Story 1 · quickstart.md, шаги 1–8 (AC-1…AC-4, AC-12, AC-16; FR-003, FR-005,
  // FR-006, FR-009, FR-013; US1, сценарий 7). Участник 1 общей семьи (T050).
  // Расход лимитов: 0 × E-1, 0 × E-10, 7 × W-6 (участник 1).

  let page: Page;

  test.beforeEach(async ({ openContext }) => {
    const context = await openContext({
      storageState: SHARED_PARSE_MEMBER_1_STATE,
      permissions: CLIPBOARD_PERMISSIONS,
    });
    page = await context.newPage();
  });

  test('AC-1, FR-009: /full — поля заполнены не позже 6 с; желание первое в пуле; ссылка посимвольно', async ({
    linkPages,
  }) => {
    // 1 × W-6.
    const url = linkPages.url(`/full?run=${uniqueSuffix()}&Case=AbC`);
    const images = await routeLinkImages(page.context());
    await openCreateForm(page);

    await test.step('quickstart, шаг 1 (AC-1, SC-001): вставка — индикатор, затем название, цена, валюта, миниатюра, магазин', async () => {
      const parse = waitForParse(page);
      const started = Date.now();
      await pasteUrl(page, url);
      await expect(titleField(page)).toHaveValue(FULL_PAGE.title, { timeout: 6_000 });
      await expect(priceField(page)).toHaveValue(FULL_PAGE.price);
      await expect(currencyField(page)).toHaveValue(FULL_PAGE.currency);
      await expect(storeField(page)).toHaveValue(FULL_PAGE.siteName);
      await expect(formImageElement(page)).toHaveAttribute('src', FULL_PAGE.imageUrl);
      expect(Date.now() - started, 'время от вставки до заполнения, мс').toBeLessThanOrEqual(6_000);
      expect((await parse).status()).toBe(200);
      await expect(parseStatus(page)).toHaveText('');
      // Миниатюра запрошена без `Referer` (FR-018).
      await expect.poll(() => images.count('/full.jpg')).toBeGreaterThan(0);
      images.expectNoReferer();
    });

    await test.step('quickstart, шаги 1–2 (AC-1, FR-009): сохранить — желание первое в пуле, ссылка как вставлена', async () => {
      await saveButton(page).click();
      const path = await expectFirstInPool(page, FULL_PAGE.title, url);
      expect(await readWish(page, path)).toEqual({
        status: 200,
        title: FULL_PAGE.title,
        url,
        // W-3: цена — строка с двумя знаками после точки (F2, contracts/api.md).
        price: `${FULL_PAGE.price}.00`,
        currency: FULL_PAGE.currency,
        store: FULL_PAGE.siteName,
        imageUrl: FULL_PAGE.imageUrl,
        parseStatus: 'success',
      });

      await page.goto(path);
      const link = page.getByRole('main').getByRole('link', { name: url, exact: true });
      await expect(link).toHaveAttribute('href', url);
      await expect(link).toHaveText(url);
    });
  });

  test('AC-2, FR-013: /title-only — название заполнено, магазин 127.0.0.1, цена, валюта и картинка пусты', async ({
    linkPages,
  }) => {
    // 1 × W-6.
    await openCreateForm(page);
    const parse = waitForParse(page);
    await pasteUrl(page, linkPages.url(`/title-only?run=${uniqueSuffix()}`));
    await parse;

    await expect(titleField(page)).toHaveValue(TITLE_ONLY_PAGE.title);
    await expect(storeField(page)).toHaveValue('127.0.0.1');
    await expect(priceField(page)).toHaveValue('');
    await expect(currencyField(page)).toHaveValue('');
    await expect(formImage(page)).toHaveCount(0);
    await expect(parseStatus(page)).toHaveText('');
  });

  test('AC-3, R-WSH-03: /no-meta — сообщение о сбое, ссылка в поле, сохранение с ручным названием', async ({
    linkPages,
  }) => {
    // 1 × W-6.
    const url = linkPages.url(`/no-meta?run=${uniqueSuffix()}`);
    const title = `Вручную ${uniqueSuffix()}`;
    await openCreateForm(page);
    const parse = waitForParse(page);
    await pasteUrl(page, url);
    expect(await (await parse).json()).toEqual({ status: 'failed' });

    await expect(parseStatus(page)).toHaveText(t('wishes.form.parseFailed'));
    await expect(urlField(page)).toHaveValue(url);
    await expect(titleField(page)).toBeEditable();
    await expect(titleField(page)).toHaveValue('');

    await titleField(page).fill(title);
    await saveButton(page).click();
    const path = await expectFirstInPool(page, title, url);
    expect(await readWish(page, path)).toMatchObject({
      title,
      url,
      store: null,
      imageUrl: null,
      parseStatus: 'failed',
    });
  });

  test('AC-4, FR-005: /slow — ввод не блокируется, индикатор виден', async ({ linkPages }) => {
    // 1 × W-6.
    await openCreateForm(page);
    await pasteUrl(page, linkPages.url(`/slow?run=${uniqueSuffix()}`));
    await expect(parseStatus(page)).toHaveText(t('wishes.form.parsing'));

    await titleField(page).fill('Ввожу пока идёт разбор');
    await priceField(page).fill('1500');
    await currencyField(page).selectOption('EUR');
    await expect(titleField(page)).toHaveValue('Ввожу пока идёт разбор');
    await expect(priceField(page)).toHaveValue('1500');
    await expect(currencyField(page)).toHaveValue('EUR');
    // Разбор ещё идёт: страница отвечает через 7 с, срок разбора — 5 с.
    await expect(parseStatus(page)).toHaveText(t('wishes.form.parsing'));
  });

  test('AC-12, FR-003: введённые название и цена не заменяются разбором и сохраняются', async ({
    linkPages,
  }) => {
    // 1 × W-6.
    const url = linkPages.url(`/full?run=${uniqueSuffix()}`);
    const title = `Моё ${uniqueSuffix()}`;
    await routeLinkImages(page.context());
    await openCreateForm(page);
    await titleField(page).fill(title);
    await priceField(page).fill('100');
    await currencyField(page).selectOption('USD');

    const parse = waitForParse(page);
    await pasteUrl(page, url);
    await parse;
    // Картинка и магазин — со страницы; название и цена — введённые.
    await expect(storeField(page)).toHaveValue(FULL_PAGE.siteName);
    await expect(formImageElement(page)).toHaveAttribute('src', FULL_PAGE.imageUrl);
    await expect(titleField(page)).toHaveValue(title);
    await expect(priceField(page)).toHaveValue('100');
    await expect(currencyField(page)).toHaveValue('USD');

    await saveButton(page).click();
    const path = await expectFirstInPool(page, title, url);
    await expect(poolItems(page).first().getByText(formatPrice(100, 'USD'))).toBeVisible();
    expect(await readWish(page, path)).toMatchObject({
      title,
      price: '100.00',
      currency: 'USD',
      store: FULL_PAGE.siteName,
      imageUrl: FULL_PAGE.imageUrl,
    });
  });

  test('AC-16, FR-006: /slow — сохранение до ответа разбора; через 7 с желание не изменилось', async ({
    linkPages,
  }) => {
    // 1 × W-6. Ожидание ответа страницы `/slow` — 7 с.
    test.setTimeout(45_000);
    const url = linkPages.url(`/slow?run=${uniqueSuffix()}`);
    const title = `Сохранено до разбора ${uniqueSuffix()}`;
    await openCreateForm(page);
    await pasteUrl(page, url);
    await expect(parseStatus(page)).toHaveText(t('wishes.form.parsing'));
    await titleField(page).fill(title);
    await priceField(page).fill('250');
    await currencyField(page).selectOption('EUR');
    await saveButton(page).click();

    const path = await expectFirstInPool(page, title, url);
    const saved = {
      status: 200,
      title,
      url,
      price: '250.00',
      currency: 'EUR',
      store: null,
      imageUrl: null,
      parseStatus: 'not_parsed',
    };
    expect(await readWish(page, path)).toEqual(saved);

    // Страница `/slow` ответила, срок разбора истёк: ни пул, ни желание не изменились.
    await page.waitForTimeout(7_000);
    await expect(page).toHaveURL('/wishes');
    const first = poolItems(page).first();
    await expect(first.getByRole('link', { name: title, exact: true })).toBeVisible();
    await expect(first.locator('img')).toHaveCount(0);
    expect(await readWish(page, path)).toEqual(saved);
  });

  test('US1, сценарий 7: /full — уход со страницы без сохранения, желание не создано', async ({
    linkPages,
  }) => {
    // 1 × W-6.
    const url = linkPages.url(`/full?run=${uniqueSuffix()}`);
    await routeLinkImages(page.context());
    await openCreateForm(page);
    const parse = waitForParse(page);
    await pasteUrl(page, url);
    await parse;
    await expect(titleField(page)).toHaveValue(FULL_PAGE.title);

    await page
      .getByRole('navigation', { name: t('nav.label') })
      .getByRole('link', { name: t('nav.wishes') })
      .click();
    await expect(page).toHaveURL('/wishes');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
    ).toBeVisible();
    await expect(page.getByRole('main').getByRole('link', { name: url, exact: true })).toHaveCount(
      0,
    );
  });
});

test.describe('US2: безопасный разбор', () => {
  // T052 · User Story 2 · quickstart.md, шаги 14–16 (AC-5…AC-8, FR-027, FR-040; R-13).
  // Участник 2 общей семьи (T050). Хосты запрещённых адресов — адреса IP: DNS-запросов нет.
  // Порт вне 80/443 проверяет тест API T033: при обходе порт для `127.0.0.1` разрешён (R-12).
  // Расход лимитов: 0 × E-1, 0 × E-10, 9 × W-6 (участник 2); AC-8 — ответ подменён, 0 × W-6.

  let page: Page;

  test.beforeEach(async ({ openContext }) => {
    const context = await openContext({
      storageState: SHARED_PARSE_MEMBER_2_STATE,
      permissions: CLIPBOARD_PERMISSIONS,
    });
    page = await context.newPage();
  });

  test('AC-7, SC-005: /xss — название текстом без тегов, скрипт не выполнен', async ({
    linkPages,
  }) => {
    // 1 × W-6.
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type());
      void dialog.dismiss();
    });
    const url = linkPages.url(`/xss?run=${uniqueSuffix()}`);
    await openCreateForm(page);
    const parse = waitForParse(page);
    await pasteUrl(page, url);
    await parse;
    await expect(titleField(page)).toHaveValue(XSS_PAGE.title);

    await saveButton(page).click();
    await expectFirstInPool(page, XSS_PAGE.title, url);
    const main = page.getByRole('main');
    await expect(main).not.toContainText('<script>');
    await expect(main.locator('b, script')).toHaveCount(0);
    expect(dialogs, 'диалоги, открытые скриптом страницы').toEqual([]);
  });

  test('R-13: /cp1251 — кириллица в windows-1251 без искажений', async ({ linkPages }) => {
    // 1 × W-6.
    await openCreateForm(page);
    const parse = waitForParse(page);
    await pasteUrl(page, linkPages.url(`/cp1251?run=${uniqueSuffix()}`));
    await parse;
    await expect(titleField(page)).toHaveValue(CP1251_PAGE.title);
  });

  test('AC-5, AC-6, FR-027: внутренние адреса, редиректы, большая страница — каждый раз то же сообщение о сбое', async ({
    linkPages,
  }) => {
    // 7 × W-6.
    const urls = [
      'http://10.0.0.1/',
      'http://169.254.169.254/',
      'http://[::1]:3000/',
      linkPages.url('/redirect-internal'),
      linkPages.url('/redirect/4'),
      linkPages.url('/large'),
      'http://[::1]:8080/',
    ];
    await openCreateForm(page);

    for (const url of urls) {
      await test.step(`сбой разбора: ${new URL(url).host}${new URL(url).pathname}`, async () => {
        const parse = waitForParse(page);
        await pasteUrl(page, url);
        expect(await (await parse).json()).toEqual({ status: 'failed' });
        await expect(parseStatus(page)).toHaveText(t('wishes.form.parseFailed'));
        await expect(urlField(page)).toHaveValue(url);
        await expect(titleField(page)).toBeEditable();
        await expect(titleField(page)).toHaveValue('');
        await expect(formImage(page)).toHaveCount(0);
      });
    }
  });

  test('AC-8, FR-040: W-6 отвечает 429 — сообщение о сбое, поля доступны, желание сохраняется', async ({
    linkPages,
  }) => {
    // 0 × W-6: ответ подменён до сервера.
    let limited = 0;
    await page.route('**/api/wishes/parse', async (route) => {
      if (!isParseRequest(route.request().url(), route.request().method())) {
        await route.fallback();
        return;
      }
      limited += 1;
      await route.fulfill({
        status: 429,
        contentType: 'application/json',
        headers: { 'Retry-After': '60' },
        body: JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'RATE_LIMITED' } }),
      });
    });
    const run = uniqueSuffix();
    const url = linkPages.url(`/full?run=${run}`);
    const title = `При лимите ${uniqueSuffix()}`;
    await openCreateForm(page);
    await pasteUrl(page, url);

    await expect(parseStatus(page)).toHaveText(t('wishes.form.parseFailed'));
    expect(limited).toBe(1);
    await expect(titleField(page)).toBeEditable();
    await expect(titleField(page)).toHaveValue('');
    await titleField(page).fill(title);
    await saveButton(page).click();
    await expectFirstInPool(page, title, url);
    // Разбора не было: сервер страниц ссылку сценария не получал.
    expect(linkPages.requests.filter((request) => request.url.includes(run))).toEqual([]);
  });
});
