import type { Page } from '@playwright/test';

import { LOCALE, t, uniqueSuffix } from './support/app.ts';
import {
  CLIPBOARD_PERMISSIONS,
  CP1251_PAGE,
  expect,
  FULL_PAGE,
  isParseRequest,
  LINK_PAGE_IMAGE_ORIGIN,
  mockParse,
  parseStatus,
  pasteUrl,
  routeLinkImages,
  test,
  WIDE_IMAGE_FILE,
  TITLE_ONLY_PAGE,
  urlField,
  waitForParse,
  XSS_PAGE,
} from './support/link-pages.ts';
import {
  SHARED_PARSE_MEMBER_1_STATE,
  SHARED_PARSE_MEMBER_2_STATE,
} from './support/shared-family.ts';
import { createWishesViaApi, createWishViaApi, poolItems } from './support/wishes.ts';

// F3 · Разбор ссылок (specs/004-link-parsing). Страницы магазина отдаёт локальный сервер
// `e2e/support/link-pages.ts` на `127.0.0.1`; API разбирает их при `LINK_PARSE_ALLOW_LOOPBACK=true`
// (`playwright.config.ts`). Картинки `https://images.example.test/…` — `page.route` из файла.
// Сценарии идут под участниками общей семьи T050 (`shared-family.setup.ts`): участник 1 — US1,
// US3, US4, участник 2 — US2. Ссылки сценариев уникальны на запуск (query `run`): пул участника делят
// сценарии и повтор в CI.
// Расход лимитов (файл): 0 × E-1, 0 × E-10; W-6 — 9 × участник 1, 9 × участник 2.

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
  // T085 (FR-046) — ответ W-6 подменён.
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
  test('T085, US1 сценарий 8, FR-046: вставка 127.0.0.1:<порт>/full без схемы — поле и W-6 с https://, желание со ссылкой https://', async ({
    linkPages,
  }) => {
    // 0 × W-6: ответ подменён до сервера (`page.route`); сервер страниц по `https` не отвечает.
    const run = uniqueSuffix();
    const typed = `127.0.0.1:${String(linkPages.port)}/full?run=${run}`;
    const completed = `https://${typed}`;
    const title = `Без схемы ${run}`;
    const parse = await mockParse(page);
    await openCreateForm(page);

    await test.step('FR-046: вставка — в поле ссылка с https://, тело W-6 с тем же значением', async () => {
      const request = page.waitForRequest((candidate) =>
        isParseRequest(candidate.url(), candidate.method()),
      );
      await pasteUrl(page, typed, completed);
      expect((await request).postDataJSON()).toEqual({ url: completed });
      expect(parse.count).toBe(1);
      parse.respond({
        status: 'partial',
        title,
        price: null,
        currency: null,
        imageUrl: null,
        store: '127.0.0.1',
      });
      await expect(titleField(page)).toHaveValue(title);
      await expect(urlField(page)).toHaveValue(completed);
      await expect(parseStatus(page)).toHaveText('');
    });

    await test.step('FR-009, FR-046: сохранить — ссылка желания с https://', async () => {
      await saveButton(page).click();
      const path = await expectFirstInPool(page, title, completed);
      expect(await readWish(page, path)).toMatchObject({
        status: 200,
        title,
        url: completed,
        parseStatus: 'partial',
      });
      expect(parse.count).toBe(1);
    });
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

// --- US3, US4: желания с картинкой и магазином ---

// Набор и порядок полей формы желания: поля адреса картинки нет (AC-15, ✅ Q-34).
// Порядок — FR-047 (решение человека 2026-12-06; research.md, R-27): ссылка первая. Прежний
// порядок F2 (`title, description, url, …`) — смена требования, не ослабление (C11).
const FORM_FIELD_NAMES = ['url', 'title', 'description', 'price', 'currency', 'store'];

async function formFieldNames(page: Page): Promise<string[]> {
  const controls = await page
    .getByRole('main')
    .locator('form')
    .locator('input, textarea, select')
    .all();
  return Promise.all(controls.map(async (control) => (await control.getAttribute('name')) ?? ''));
}

// Картинка желания W-2: путь уникален на запуск — запросы картинок считаются по пути.
function wishImageUrl(name: string): string {
  return `${LINK_PAGE_IMAGE_ORIGIN}/${name}.png`;
}

// Ссылка желания W-2: W-2 по ней не обращается (contracts/api.md), сервер страниц не нужен.
function shopUrl(run: string): string {
  return `https://shop.example.test/item/${run}`;
}

// Элемент пула с желанием `title`.
function poolItem(page: Page, title: string) {
  return poolItems(page).filter({ has: page.getByRole('link', { name: title, exact: true }) });
}

// Пул открыт, желание `title` — первое.
async function openPool(page: Page, title: string) {
  await page.goto('/wishes');
  await expect(page.getByRole('heading', { level: 1, name: t('wishes.pool.title') })).toBeVisible();
  await expect(
    poolItems(page).first().getByRole('link', { name: title, exact: true }),
  ).toBeVisible();
}

// Картинка загружена браузером: `naturalWidth` > 0.
async function expectImageLoaded(image: ReturnType<Page['locator']>) {
  await expect
    .poll(() =>
      image.evaluate((element) => (element as unknown as { naturalWidth: number }).naturalWidth),
    )
    .toBeGreaterThan(0);
}

test.describe('US3: картинка и магазин в пуле и на странице желания', () => {
  // T061 · User Story 3 · quickstart.md, шаги 9, 10, 18, 19 (AC-9, AC-15; FR-011, FR-012,
  // FR-017…FR-019; N-PRV-04, N-UX-06). Участник 1 общей семьи (T050). Желания с картинкой —
  // через W-2 (`e2e/support/wishes.ts`), без разбора.
  // Расход лимитов: 0 × E-1, 0 × E-10, 1 × W-6 (участник 1).

  test('AC-9, FR-017, FR-018: миниатюра и магазин в пуле и на странице желания; картинка без Referer', async ({
    openContext,
  }) => {
    // 0 × W-6.
    const context = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
    const page = await context.newPage();
    const images = await routeLinkImages(context);
    const run = uniqueSuffix();
    const title = `С картинкой ${run}`;
    const store = `Магазин ${run}`;
    const imageUrl = wishImageUrl(`pool-${run}`);
    await page.goto('/wishes');
    const wish = await createWishViaApi(page, {
      title,
      url: shopUrl(run),
      imageUrl,
      store,
      parseStatus: 'success',
    });

    await test.step('пул: миниатюра 64 × 64 и магазин под названием', async () => {
      await openPool(page, title);
      const item = poolItem(page, title);
      const image = item.locator('img');
      await expect(image).toHaveAttribute('src', imageUrl);
      await expect(image).toHaveAttribute('loading', 'lazy');
      await expect(image).toHaveAttribute('width', '64');
      await expect(image).toHaveAttribute('height', '64');
      await expectImageLoaded(image);
      await expect(item.locator('[aria-hidden="true"]')).toHaveCount(0);
      await expect(item.locator('p.wish-store')).toHaveText(store);
    });

    await test.step('страница желания: картинка 240 px и магазин с подписью', async () => {
      await page.goto(`/wishes/${wish.id}`);
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { level: 1, name: title })).toBeVisible();
      const image = main.locator('img');
      await expect(image).toHaveAttribute('src', imageUrl);
      await expect(image).toHaveAttribute('width', '240');
      await expectImageLoaded(image);
      const meta = main.locator('dl.wish-meta');
      await expect(meta.locator('dt')).toHaveText(t('wishes.view.store'));
      await expect(meta.locator('dd')).toHaveText(store);
    });

    // FR-018, N-PRV-04: пул и страница желания запросили картинку, ни один запрос — без `Referer`.
    expect(images.count(new URL(imageUrl).pathname)).toBeGreaterThanOrEqual(1);
    images.expectNoReferer();
  });

  test('AC-9, FR-019: картинка не загружается — заглушка в пуле и на странице желания, магазин виден', async ({
    openContext,
  }) => {
    // 0 × W-6. Домен картинок «заблокирован»: `route.abort()` (quickstart.md, шаг 19).
    const context = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
    const page = await context.newPage();
    const images = await routeLinkImages(context, { abort: true });
    const run = uniqueSuffix();
    const title = `Картинка недоступна ${run}`;
    const store = `Магазин ${run}`;
    const imageUrl = wishImageUrl(`blocked-${run}`);
    await page.goto('/wishes');
    const wish = await createWishViaApi(page, {
      title,
      url: shopUrl(run),
      imageUrl,
      store,
      parseStatus: 'success',
    });

    await test.step('пул: заглушка 64 × 64 вместо картинки, магазин виден', async () => {
      await openPool(page, title);
      const item = poolItem(page, title);
      await expect.poll(() => images.count(new URL(imageUrl).pathname)).toBeGreaterThan(0);
      await expect(item.locator('img')).toHaveCount(0);
      const placeholder = item.locator('[aria-hidden="true"]');
      await expect(placeholder).toHaveCount(1);
      await expect(placeholder).toHaveCSS('width', '64px');
      await expect(placeholder).toHaveCSS('height', '64px');
      await expect(item.locator('p.wish-store')).toHaveText(store);
    });

    await test.step('страница желания: заглушка вместо картинки, магазин виден', async () => {
      await page.goto(`/wishes/${wish.id}`);
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expect(main.locator('img')).toHaveCount(0);
      await expect(main.locator('[aria-hidden="true"]')).toHaveCount(1);
      await expect(main.locator('dl.wish-meta dd')).toHaveText(store);
    });

    images.expectNoReferer();
  });

  test('FR-017, N-PERF-03: картинки ниже экрана не запрошены до прокрутки и запрошены после неё', async ({
    openContext,
  }) => {
    // 0 × W-6. Страница пула — 50 желаний (`WISH_POOL_PAGE_SIZE`): все — желания сценария.
    // Порог ленивой загрузки Chromium — не больше 3000 px от края экрана; «ниже порога» —
    // строки, верх которых дальше нижнего края экрана на 3000 px + запас 500 px.
    const LAZY_DISTANCE_PX = 3_500;
    const COUNT = 50;
    const context = await openContext({
      storageState: SHARED_PARSE_MEMBER_1_STATE,
      viewport: { width: 1280, height: 600 },
    });
    const page = await context.newPage();
    const images = await routeLinkImages(context);
    const run = uniqueSuffix();
    // Последнее созданное — первое в пуле: строка `i` пула — желание `COUNT - 1 - i`.
    const wishes = Array.from({ length: COUNT }, (_, index) => ({
      title: `Ленивая ${run} ${String(index).padStart(2, '0')}`,
      url: shopUrl(`${run}-${String(index)}`),
      imageUrl: wishImageUrl(`lazy-${run}-${String(index)}`),
      store: 'Shop',
      parseStatus: 'success' as const,
    }));
    // Страница без картинок пула: пул, загруженный во время создания, запросил бы картинки
    // первых созданных желаний до проверки.
    await openCreateForm(page);
    await createWishesViaApi(page, wishes);

    const top = wishes[COUNT - 1];
    if (!top) throw new Error('нет желаний сценария');
    await openPool(page, top.title);
    await expect(poolItems(page)).toHaveCount(COUNT);

    // Строки, далёкие от экрана: верх строки ниже `высота экрана + LAZY_DISTANCE_PX`.
    // Прокрутки ещё не было: `boundingBox().y` — расстояние от верха экрана.
    const rows = await poolItems(page).all();
    const tops = await Promise.all(rows.map(async (row) => (await row.boundingBox())?.y ?? 0));
    const viewportHeight = page.viewportSize()?.height ?? 0;
    const farRows = tops.flatMap((rowTop, row) =>
      rowTop > viewportHeight + LAZY_DISTANCE_PX ? [row] : [],
    );
    expect(farRows.length, 'строк ниже порога ленивой загрузки').toBeGreaterThanOrEqual(5);
    const farPaths = farRows.map((row) => {
      const wish = wishes[COUNT - 1 - row];
      if (!wish) throw new Error(`нет желания строки ${String(row)}`);
      return new URL(wish.imageUrl).pathname;
    });

    await test.step('до прокрутки: картинки экрана загружены, картинки ниже порога не запрошены', async () => {
      await expect.poll(() => images.count(new URL(top.imageUrl).pathname)).toBeGreaterThan(0);
      await expectImageLoaded(poolItems(page).first().locator('img'));
      // Загрузчик картинок успел отработать: число запросов не меняется секунду.
      let previous = -1;
      await expect
        .poll(
          () => {
            const current = images.requests.length;
            const stable = current === previous;
            previous = current;
            return stable;
          },
          { intervals: [1_000] },
        )
        .toBe(true);
      expect(
        farPaths.filter((path) => images.count(path) > 0),
        'запрошенные картинки ниже порога',
      ).toEqual([]);
    });

    await test.step('после прокрутки вниз: картинки нижних строк запрошены', async () => {
      // По строкам, как листает пользователь: строки, которые прыжок в конец пула проскакивает дальше
      // порога ленивой загрузки, браузер и не должен запрашивать. Высота строки — из темы (ADR-018).
      for (const row of farRows) await poolItems(page).nth(row).scrollIntoViewIfNeeded();
      await expect.poll(() => farPaths.filter((path) => images.count(path) === 0)).toEqual([]);
      await expectImageLoaded(poolItems(page).last().locator('img'));
    });

    images.expectNoReferer();
  });

  test('AC-15, FR-011, FR-012: /full → «Убрать картинку», изменить магазин, сохранить; поля адреса картинки нет', async ({
    openContext,
    linkPages,
  }) => {
    // 1 × W-6.
    const context = await openContext({
      storageState: SHARED_PARSE_MEMBER_1_STATE,
      permissions: CLIPBOARD_PERMISSIONS,
    });
    const page = await context.newPage();
    await routeLinkImages(context);
    const url = linkPages.url(`/full?run=${uniqueSuffix()}`);
    const store = `Мой магазин ${uniqueSuffix()}`;
    await openCreateForm(page);

    await test.step('quickstart, шаг 10 (✅ Q-34): поля адреса картинки нет', async () => {
      expect(await formFieldNames(page)).toEqual(FORM_FIELD_NAMES);
    });

    await test.step('quickstart, шаг 9 (AC-15): «Убрать картинку» — миниатюры нет, магазин и ссылка прежние', async () => {
      const parse = waitForParse(page);
      await pasteUrl(page, url);
      await parse;
      await expect(formImageElement(page)).toHaveAttribute('src', FULL_PAGE.imageUrl);
      // Найденная картинка — миниатюрой; поля адреса картинки по-прежнему нет.
      expect(await formFieldNames(page)).toEqual(FORM_FIELD_NAMES);

      await formImage(page)
        .getByRole('button', { name: t('wishes.form.removeImage') })
        .click();
      await expect(formImage(page)).toHaveCount(0);
      // FR-011, R-22 (решение человека 2026-12-06): фокус — на поле «Название».
      await expect(titleField(page)).toBeFocused();
      await expect(storeField(page)).toHaveValue(FULL_PAGE.siteName);
      await expect(urlField(page)).toHaveValue(url);
      await expect(titleField(page)).toHaveValue(FULL_PAGE.title);
    });

    await test.step('FR-012: изменить магазин и сохранить — картинки нет, магазин введённый', async () => {
      await storeField(page).fill(store);
      await saveButton(page).click();
      const path = await expectFirstInPool(page, FULL_PAGE.title, url);
      const first = poolItems(page).first();
      await expect(first.locator('img')).toHaveCount(0);
      await expect(first.locator('[aria-hidden="true"]')).toHaveCount(1);
      await expect(first.locator('p.wish-store')).toHaveText(store);
      // FR-011: «Убрать картинку» `parseStatus` не меняет.
      expect(await readWish(page, path)).toMatchObject({
        url,
        imageUrl: null,
        store,
        parseStatus: 'success',
      });

      await page.goto(path);
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { level: 1, name: FULL_PAGE.title })).toBeVisible();
      await expect(main.locator('img')).toHaveCount(0);
      await expect(main.locator('dl.wish-meta dd')).toHaveText(store);
    });
  });
  // Ревью R1, R2 (T062): строка пула на 360 px — рамка фокуса ссылки названия не обрезается,
  // интервалы WCAG 1.4.12 не обрезают сведения, строки одной высоты.
  test('N-UX-01, WCAG 2.4.7, 1.4.12 (ревью R1, R2): 360 × 740 — фокус названия не обрезан, сведения не обрезаны, строки одной высоты', async ({
    openContext,
  }) => {
    // 0 × W-6.
    const context = await openContext({
      storageState: SHARED_PARSE_MEMBER_1_STATE,
      viewport: { width: 360, height: 740 },
    });
    const page = await context.newPage();
    await routeLinkImages(context);
    const run = uniqueSuffix();
    const title = `Полная строка ${run}`;
    const bareTitle = `Только название ${run}`;
    await page.goto('/wishes');
    // Последнее созданное — первое в пуле: полная строка первая, строка без сведений — вторая.
    await createWishesViaApi(page, [
      { title: bareTitle },
      {
        title,
        url: shopUrl(run),
        price: '34990',
        currency: 'RUB',
        imageUrl: wishImageUrl(`row-${run}`),
        store: `Магазин ${run}`,
        parseStatus: 'success',
      },
    ]);
    await openPool(page, title);
    const item = poolItem(page, title);
    await expectImageLoaded(item.locator('img'));
    await expect(item.locator('p.wish-store')).toBeVisible();
    await expect(item.getByRole('link', { name: shopUrl(run), exact: true })).toBeVisible();
    const titleLink = item.getByRole('link', { name: title, exact: true });

    await test.step('(c) без переопределения: строки пула одной высоты', async () => {
      const bare = poolItem(page, bareTitle);
      await expect(bare).toBeVisible();
      const full = (await item.boundingBox())?.height ?? 0;
      const short = (await bare.boundingBox())?.height ?? -1;
      expect(full).toBeGreaterThan(0);
      expect(short, 'высота строки без сведений = высота полной строки').toBe(full);
    });

    // (a) и (b) — `expect.soft`: сбой (a) не скрывает результат (b).
    await test.step('(a) Tab на ссылку названия: предки до li рамку фокуса не обрезают', async () => {
      // Перед первой строкой пула в порядке Tab — ссылка «Создать желание».
      await page.getByRole('link', { name: t('wishes.pool.create') }).focus();
      await page.keyboard.press('Tab');
      await expect(titleLink).toBeFocused();
      const focus = await titleLink.evaluate((link) => {
        const view = globalThis as unknown as {
          getComputedStyle(element: unknown): {
            overflowX: string;
            overflowY: string;
            outlineStyle: string;
            outlineOffset: string;
          };
        };
        type Node = { tagName: string; className: string; parentElement: Node | null };
        const own = view.getComputedStyle(link);
        const clipping: string[] = [];
        let node = (link as unknown as Node).parentElement;
        while (node) {
          const style = view.getComputedStyle(node);
          if (
            ['hidden', 'clip'].includes(style.overflowX) ||
            ['hidden', 'clip'].includes(style.overflowY)
          ) {
            clipping.push(`${node.tagName.toLowerCase()}.${node.className}`);
          }
          if (node.tagName === 'LI') break;
          node = node.parentElement;
        }
        return {
          outlineStyle: own.outlineStyle,
          outlineOffset: Number.parseFloat(own.outlineOffset),
          clipping,
        };
      });
      expect(focus.outlineStyle, 'рамка фокуса видна (:focus-visible)').not.toBe('none');
      if (focus.outlineOffset >= 0) {
        expect
          .soft(focus.clipping, 'предки ссылки с overflow: hidden обрезают outline')
          .toEqual([]);
      }
    });

    await test.step('(b) интервалы WCAG 1.4.12: содержимое сведений не обрезано', async () => {
      await page.addStyleTag({
        content:
          '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }',
      });
      // Контейнер сведений — родитель ссылки названия (название, магазин, цена, ссылка).
      // Проверяются он и каждая его строка: строки с `overflow: hidden` во flex-колонке сжимаются
      // до высоты контейнера, и обрезка видна только по `scrollHeight` самой строки.
      const info = titleLink.locator('xpath=..');
      const boxes = await info.evaluate((element) => {
        type Box = {
          tagName: string;
          className: string;
          scrollHeight: number;
          clientHeight: number;
          children: ArrayLike<Box>;
        };
        const container = element as unknown as Box;
        return [container, ...Array.from(container.children)].map((box) => ({
          name: `${box.tagName.toLowerCase()}.${box.className}`,
          scrollHeight: box.scrollHeight,
          clientHeight: box.clientHeight,
        }));
      });
      expect(boxes, 'контейнер сведений и 4 строки').toHaveLength(5);
      for (const box of boxes) {
        expect(box.clientHeight, box.name).toBeGreaterThan(0);
        expect
          .soft(box.scrollHeight, `${box.name}: scrollHeight ≤ clientHeight — не обрезано`)
          .toBeLessThanOrEqual(box.clientHeight);
      }
    });
  });

  // Ревью R5 (T071): область картинки страницы желания — 240 × 180 при любых пропорциях.
  test('R-22 (ревью R5): картинка 100 × 20 на странице желания — высота элемента img 180 px', async ({
    openContext,
  }) => {
    // 0 × W-6.
    const context = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
    const page = await context.newPage();
    await routeLinkImages(context, { file: WIDE_IMAGE_FILE });
    const run = uniqueSuffix();
    const title = `Широкая картинка ${run}`;
    await page.goto('/wishes');
    const wish = await createWishViaApi(page, {
      title,
      url: shopUrl(run),
      imageUrl: wishImageUrl(`wide-${run}`),
      store: `Магазин ${run}`,
      parseStatus: 'success',
    });

    await page.goto(`/wishes/${wish.id}`);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1, name: title })).toBeVisible();
    const image = main.locator('img');
    await expectImageLoaded(image);
    expect(
      await image.evaluate(
        (element) => (element as unknown as { naturalHeight: number }).naturalHeight,
      ),
    ).toBe(20);
    const box = await image.boundingBox();
    expect(box?.height, 'высота img после загрузки, px').toBe(180);
  });
});

test.describe('US4: изменение ссылки желания', () => {
  // T065 · User Story 4 · quickstart.md, шаги 11–13 (AC-13, AC-14, ✅ Q-32; FR-002, FR-014,
  // FR-015, FR-020). Участник 1 общей семьи (T050). Желания — через W-2 (`e2e/support/wishes.ts`).
  // Расход лимитов: 0 × E-1, 0 × E-10, 1 × W-6 (участник 1).

  let page: Page;
  // Запросы W-6 страницы сценария.
  let parseRequests: number;

  test.beforeEach(async ({ openContext }) => {
    const context = await openContext({
      storageState: SHARED_PARSE_MEMBER_1_STATE,
      permissions: CLIPBOARD_PERMISSIONS,
    });
    await routeLinkImages(context);
    page = await context.newPage();
    parseRequests = 0;
    page.on('request', (request) => {
      if (isParseRequest(request.url(), request.method())) parseRequests += 1;
    });
    await page.goto('/wishes');
  });

  async function openEditForm(wishId: string) {
    await page.goto(`/wishes/${wishId}/edit`);
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.edit.title') }),
    ).toBeVisible();
    await expect(titleField(page)).not.toHaveValue('');
  }

  // Сохранение формы изменения: переход на страницу желания.
  async function saveEdit(wishId: string) {
    await saveButton(page).click();
    await expect(page).toHaveURL(`/wishes/${wishId}`);
  }

  test('AC-13, FR-014: замена ссылки на /title-only — картинка очищена, магазин 127.0.0.1, название прежнее', async ({
    linkPages,
  }) => {
    // 1 × W-6.
    const run = uniqueSuffix();
    const title = `Заменю ссылку ${run}`;
    const url = linkPages.url(`/title-only?run=${run}`);
    const wish = await createWishViaApi(page, {
      title,
      url: shopUrl(run),
      price: '990',
      currency: 'RUB',
      imageUrl: wishImageUrl(`edit-${run}`),
      store: `Прежний магазин ${run}`,
      parseStatus: 'success',
    });
    await openEditForm(wish.id);
    await expect(formImageElement(page)).toHaveAttribute('src', wishImageUrl(`edit-${run}`));
    await expect(storeField(page)).toHaveValue(`Прежний магазин ${run}`);

    const parse = waitForParse(page);
    await pasteUrl(page, url);
    expect((await (await parse).json()) as unknown).toMatchObject({ status: 'partial' });
    await expect(formImage(page)).toHaveCount(0);
    await expect(storeField(page)).toHaveValue('127.0.0.1');
    await expect(titleField(page)).toHaveValue(title);
    // W-3 отдаёт цену с двумя знаками после точки; форма показывает её как есть.
    await expect(priceField(page)).toHaveValue('990.00');
    await expect(currencyField(page)).toHaveValue('RUB');
    await expect(parseStatus(page)).toHaveText('');

    await saveEdit(wish.id);
    expect(await readWish(page, `/wishes/${wish.id}`)).toEqual({
      status: 200,
      title,
      url,
      price: '990.00',
      currency: 'RUB',
      store: '127.0.0.1',
      imageUrl: null,
      parseStatus: 'partial',
    });
    const main = page.getByRole('main');
    await expect(main.locator('img')).toHaveCount(0);
    await expect(main.locator('dl.wish-meta dd')).toHaveText('127.0.0.1');
    expect(parseRequests).toBe(1);
  });

  test('AC-14, FR-015: очистка ссылки и сохранение — нет картинки и магазина; «Магазин» недоступен', async () => {
    // 0 × W-6.
    const run = uniqueSuffix();
    const title = `Уберу ссылку ${run}`;
    const wish = await createWishViaApi(page, {
      title,
      url: shopUrl(run),
      imageUrl: wishImageUrl(`clear-${run}`),
      store: `Магазин ${run}`,
      parseStatus: 'success',
    });
    await openEditForm(wish.id);
    await expect(formImageElement(page)).toHaveAttribute('src', wishImageUrl(`clear-${run}`));
    await expect(storeField(page)).toBeEnabled();

    await urlField(page).fill('');
    await expect(storeField(page)).toBeDisabled();
    await saveEdit(wish.id);

    expect(await readWish(page, `/wishes/${wish.id}`)).toEqual({
      status: 200,
      title,
      url: null,
      price: null,
      currency: null,
      store: null,
      imageUrl: null,
      parseStatus: 'not_parsed',
    });
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(main.locator('img')).toHaveCount(0);
    await expect(main.locator('dl.wish-meta')).toHaveCount(0);
    expect(parseRequests).toBe(0);
  });

  test('✅ Q-32, FR-020: желание F2 со ссылкой сохраняется без смены ссылки — разбора нет, поля не изменились', async () => {
    // 0 × W-6.
    const run = uniqueSuffix();
    const title = `Желание F2 ${run}`;
    const url = shopUrl(run);
    const wish = await createWishViaApi(page, {
      title,
      description: 'Описание F2',
      url,
      price: '1500',
      currency: 'EUR',
    });
    const before = await readWish(page, `/wishes/${wish.id}`);
    expect(before).toMatchObject({ url, store: null, imageUrl: null, parseStatus: 'not_parsed' });

    await openEditForm(wish.id);
    await expect(urlField(page)).toHaveValue(url);
    await expect(formImage(page)).toHaveCount(0);
    // Фокус и уход с поля ссылки — фиксация без смены ссылки (R-21).
    await urlField(page).focus();
    const parse = page
      .waitForRequest((request) => isParseRequest(request.url(), request.method()), {
        timeout: 2_000,
      })
      .then(
        () => true,
        () => false,
      );
    await saveEdit(wish.id);

    expect(await parse, 'запрос W-6 при сохранении без смены ссылки').toBe(false);
    expect(parseRequests).toBe(0);
    expect(await readWish(page, `/wishes/${wish.id}`)).toEqual(before);
  });
});
