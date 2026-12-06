import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, type BrowserContext, type Page, type Response } from '@playwright/test';

import {
  LINK_PAGE_IMAGE_ORIGIN,
  startLinkPages,
  type LinkPages,
} from '../../apps/api/src/test/link-pages.ts';
import { t, test as appTest } from './app.ts';

// F3 T050: страницы для разбора ссылок в e2e (specs/004-link-parsing/quickstart.md, «Правила e2e
// F3»; research.md, R-12, R-23). Сервер `node:http` на `127.0.0.1`, порт выбирает ОС; набор
// страниц — общий с тестами API (`apps/api/src/test/link-pages.ts`). Интернета нет: API разбирает
// локальные страницы только при `LINK_PARSE_ALLOW_LOOPBACK=true` (`playwright.config.ts`,
// `webServer.env`).
//
// Ручная проверка (quickstart.md, «Ручной сценарий»): `node e2e/support/link-pages.ts` — сервер
// печатает свой адрес и работает до Ctrl+C.

export {
  CP1251_PAGE,
  FULL_PAGE,
  LINK_PAGE_IMAGE_ORIGIN,
  TITLE_ONLY_PAGE,
  XSS_PAGE,
  type LinkPages,
} from '../../apps/api/src/test/link-pages.ts';

// Сервер страниц на воркер: сценарии файла идут по очереди в одном воркере.
export const test = appTest.extend<object, { linkPages: LinkPages }>({
  linkPages: [
    // eslint-disable-next-line no-empty-pattern -- Playwright требует деструктуризацию фикстур.
    async ({}, use) => {
      const pages = await startLinkPages();
      await use(pages);
      await pages.close();
    },
    { scope: 'worker' },
  ],
});

export { expect };

// W-6 `POST /api/wishes/parse`.
const PARSE_PATH = '/api/wishes/parse';

export function isParseRequest(url: string, method: string): boolean {
  return new URL(url).pathname === PARSE_PATH && method === 'POST';
}

// Ответ W-6 на следующий запрос разбора страницы.
export function waitForParse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    isParseRequest(response.url(), response.request().method()),
  );
}

// Картинки страниц — `https://images.example.test/…` (R-23): ответ из локального файла, в сеть
// запрос не уходит. Каждый запрос записывается вместе с заголовком `Referer` (FR-018, N-PRV-04).
const IMAGE_FILE = fileURLToPath(new URL('./link-image.png', import.meta.url));
// PNG 100 × 20 — пропорции не 4:3 (ревью R5: область картинки страницы желания 240 × 180).
export const WIDE_IMAGE_FILE = fileURLToPath(new URL('./link-image-wide.png', import.meta.url));

export interface ImageRequest {
  path: string;
  referer: string | undefined;
}

export interface LinkImages {
  readonly requests: readonly ImageRequest[];
  // Запросы картинки по пути (`/full.jpg`).
  count(path: string): number;
  // Ни один запрос картинки не нёс `Referer`.
  expectNoReferer(): void;
}

export async function routeLinkImages(
  context: BrowserContext,
  // `file` — файл ответа вместо `link-image.png` (PNG 1 × 1).
  options: { abort?: boolean; file?: string } = {},
): Promise<LinkImages> {
  const body = readFileSync(options.file ?? IMAGE_FILE);
  const requests: ImageRequest[] = [];
  await context.route(`${LINK_PAGE_IMAGE_ORIGIN}/**`, async (route) => {
    const request = route.request();
    // `allHeaders()` — заголовки, которые браузер отправил бы в сеть, включая `Referer`.
    const headers = await request.allHeaders();
    requests.push({ path: new URL(request.url()).pathname, referer: headers.referer });
    if (options.abort) {
      await route.abort();
      return;
    }
    await route.fulfill({ status: 200, contentType: 'image/png', body });
  });
  return {
    get requests() {
      return requests;
    },
    count: (path) => requests.filter((request) => request.path === path).length,
    expectNoReferer: () => {
      expect(
        requests.filter((request) => request.referer !== undefined).map(({ path }) => path),
        'запросы картинок с заголовком Referer',
      ).toEqual([]);
    },
  };
}

// Ответы W-6 без сервера (T074, T075): `page.route` перехватывает `POST /api/wishes/parse`
// до API, запрос держится до `respond`. Лимит W-6 не расходуется. Тело ответа — по контракту
// `LinkParseResult` (specs/004-link-parsing/contracts/api.md).
export interface ParseMock {
  // Число перехваченных запросов W-6.
  readonly count: number;
  // Ответ 200 на самый ранний ожидающий запрос W-6 (или на следующий, если ожидающих нет).
  respond(body: Record<string, unknown>): void;
}

export async function mockParse(page: Page): Promise<ParseMock> {
  const bodies: Record<string, unknown>[] = [];
  const waiting: ((body: Record<string, unknown>) => void)[] = [];
  let count = 0;
  await page.route(`**${PARSE_PATH}`, async (route) => {
    const request = route.request();
    if (!isParseRequest(request.url(), request.method())) {
      await route.fallback();
      return;
    }
    count += 1;
    const body =
      bodies.shift() ??
      (await new Promise<Record<string, unknown>>((resolve) => {
        waiting.push(resolve);
      }));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  return {
    get count() {
      return count;
    },
    respond: (body) => {
      const next = waiting.shift();
      if (next) next(body);
      else bodies.push(body);
    },
  };
}

// Поле «Ссылка» формы желания.
export function urlField(page: Page) {
  return page.getByLabel(t('wishes.form.url'), { exact: true });
}

// Вставка ссылки из буфера обмена (quickstart.md: «вставить ссылку»): форма начинает разбор
// по событию вставки (research.md, R-21). Контексту нужны права `CLIPBOARD_PERMISSIONS`.
// `expected` — значение поля после вставки: ссылка без схемы дополняется (FR-046, R-26).
export async function pasteUrl(page: Page, url: string, expected: string = url) {
  const field = urlField(page);
  await field.fill('');
  await field.focus();
  // Типы e2e — без DOM: `navigator.clipboard` описан здесь.
  await page.evaluate(
    (text) => (globalThis as unknown as BrowserGlobals).navigator.clipboard.writeText(text),
    url,
  );
  await page.keyboard.press('ControlOrMeta+V');
  await expect(field).toHaveValue(expected);
}

interface BrowserGlobals {
  navigator: { clipboard: { writeText(text: string): Promise<void> } };
}

export const CLIPBOARD_PERMISSIONS = ['clipboard-read', 'clipboard-write'];

// Строка состояния разбора под полем ссылки: индикатор и сообщение о сбое (R-21).
export function parseStatus(page: Page) {
  return page.getByRole('main').getByRole('status');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pages = await startLinkPages();
  process.stdout.write(`Страницы для разбора: ${pages.origin}/full, /title-only, /no-meta, …\n`);
  const stop = () => {
    void pages.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
