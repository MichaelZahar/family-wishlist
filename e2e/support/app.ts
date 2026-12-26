import { randomBytes } from 'node:crypto';

import {
  expect,
  test as base,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from '@playwright/test';

import { translate, type Language } from './i18n.ts';

// Общие шаги сценариев F1: данные готовятся через UI (quickstart.md, «Правила e2e»).

// Язык браузера во всех сценариях фиксирован; тексты — из локали (C15).
export const LANGUAGE: Language = 'ru';
export const LOCALE = 'ru-RU';
export const t = (key: string) => translate(LANGUAGE, key);

export interface Account {
  email: string;
  password: string;
  displayName: string;
}

// Уникальные данные на запуск: тест не зависит от состояния БД и других тестов.
// Домен `.test` зарезервирован (RFC 2606); настоящих адресов и паролей нет (C14).
export function uniqueSuffix(): string {
  return `${Date.now().toString()}-${randomBytes(4).toString('hex')}`;
}

export function uniqueAccount(label: string): Account {
  const suffix = uniqueSuffix();
  return {
    email: `e2e-${label}-${suffix}@example.test`,
    password: `e2e-pass-${suffix}`,
    displayName: `E2E ${label} ${suffix}`,
  };
}

export function uniqueFamilyName(): string {
  return `E2E-семья ${uniqueSuffix()}`;
}

type OpenContext = (options?: BrowserContextOptions) => Promise<BrowserContext>;

// Контекст без сессии. В тесте `browser.newContext()` наследует `use` файла, в том числе
// `storageState`: гостю пустое состояние задаётся явно, иначе «окно Б» входит администратором.
const GUEST_STATE = { cookies: [], origins: [] };

async function newContext(
  browser: Browser,
  baseURL: string | undefined,
  options: BrowserContextOptions = {},
): Promise<BrowserContext> {
  return browser.newContext({
    ...(baseURL ? { baseURL } : {}),
    locale: LOCALE,
    storageState: GUEST_STATE,
    ...options,
  });
}

// `openContext` — ещё один контекст браузера («окно Б» quickstart.md), по умолчанию без сессии;
// закрывается после теста.
export const test = base.extend<{ openContext: OpenContext }>({
  locale: LOCALE,
  openContext: async ({ browser, baseURL }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (options) => {
      const context = await newContext(browser, baseURL, options);
      contexts.push(context);
      return context;
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
});

export { expect };

// Строки участников на «Семья» — только список с подписью `family.membersTitle` (F8 R-13, P-15):
// блок «Детские профили» после него — свой список, его строки в счёт и фильтры не попадают.
// Подпись — `aria-labelledby` у `<ul>` участников на заголовок (F8 T027). `language` — язык
// интерфейса страницы: подпись списка переведена (F8 T028; `mobile.spec.ts` T058, `en`).
export function membersList(page: Page, language: Language = LANGUAGE) {
  return page
    .getByRole('main')
    .getByRole('list', { name: translate(language, 'family.membersTitle'), exact: true })
    .getByRole('listitem');
}

export async function expectFamilyPage(page: Page, familyName: string) {
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { level: 1, name: t('family.title') })).toBeVisible();
  await expect(page.getByText(familyName, { exact: true })).toBeVisible();
}

export async function expectLoginPage(page: Page) {
  await expect(page).toHaveURL('/login');
  await expect(page.getByRole('heading', { level: 1, name: t('login.title') })).toBeVisible();
}

// Заполняет форму на открытой странице `/register`; отправки нет.
export async function fillRegisterForm(page: Page, account: Account, familyName: string) {
  await page.getByLabel(t('register.email'), { exact: true }).fill(account.email);
  await page.getByLabel(t('register.password'), { exact: true }).fill(account.password);
  await page.getByLabel(t('register.displayName'), { exact: true }).fill(account.displayName);
  await page.getByLabel(t('register.familyName'), { exact: true }).fill(familyName);
}

// E-1: одна регистрация из лимита 10 в час на адрес.
export async function registerFamily(page: Page, account: Account, familyName: string) {
  await page.goto('/register');
  await fillRegisterForm(page, account, familyName);
  await page.getByRole('button', { name: t('register.submit') }).click();
  await expectFamilyPage(page, familyName);
}

export async function signOut(page: Page) {
  await page.getByRole('button', { name: t('nav.signOut') }).click();
  await expectLoginPage(page);
}

const SIGN_IN_PATH = '/api/auth/sign-in/email';

// Отправляет форму входа и возвращает статус ответа B-1. Лимит — 5 в минуту на пару
// «адрес + email» (FR-019) и 30 в час на адрес (FR-039).
export async function submitLogin(page: Page, email: string, password: string): Promise<number> {
  await page.getByLabel(t('login.email'), { exact: true }).fill(email);
  await page.getByLabel(t('login.password'), { exact: true }).fill(password);
  const responsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === SIGN_IN_PATH && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: t('login.submit') }).click();
  return (await responsePromise).status();
}

// Ссылка с токеном (приглашение, сброс пароля). Значение не выводится: ни в сообщениях
// проверок, ни в названиях шагов (C14). Сравнения дают `boolean`, а не строку со ссылкой.
export interface SecretLink {
  url: string;
}

// Читает показанную один раз ссылку из поля панели.
export async function readSecretLink(page: Page, label: string): Promise<SecretLink> {
  const field = page.getByLabel(label, { exact: true });
  await expect(field).toBeVisible();
  await expect(field).not.toBeEditable();
  return { url: await field.inputValue() };
}

// ADR-007: токен — во фрагменте (`#`), а не в пути или query; адрес — того же приложения.
export function describeSecretLink(link: SecretLink, baseURL: string | undefined) {
  const url = new URL(link.url);
  return {
    sameOrigin: baseURL !== undefined && url.origin === new URL(baseURL).origin,
    pathname: url.pathname,
    hasQuery: url.search !== '',
    hasTokenInFragment: url.hash.length > 1,
  };
}

export function secretToken(link: SecretLink): string {
  return new URL(link.url).hash.slice(1);
}

// Открывает ссылку с токеном. Ошибка навигации пересоздаётся без адреса: журнал вызова
// Playwright содержит URL целиком.
export async function openSecretLink(page: Page, link: SecretLink) {
  try {
    // Страница читает фрагмент один раз при открытии: нужна полная загрузка, а не смена `#`.
    await page.goto('about:blank');
    await page.goto(link.url);
  } catch {
    throw new Error('Не удалось открыть ссылку с токеном (адрес скрыт)');
  }
}

// Следит, что токен не уходит на сервер в адресе запроса (ADR-007; research.md, R-3).
// Возвращает функцию: число запросов, в адресе которых был токен.
export function watchTokenInRequestUrls(page: Page, link: SecretLink): () => number {
  const token = secretToken(link);
  let leaks = 0;
  page.on('request', (request) => {
    if (request.url().split('#')[0]?.includes(token)) leaks += 1;
  });
  return () => leaks;
}

// admin на `/invitations`: создаёт приглашение и возвращает ссылку (E-7).
export async function createInvitation(page: Page): Promise<SecretLink> {
  // Панель прежней ссылки может быть ещё открыта: новая ссылка читается только после того, как
  // значение поля сменилось. Сравнение — `boolean`: токен в сообщение проверки не попадает (C14).
  const field = page.getByLabel(t('invitations.linkLabel'), { exact: true });
  const previous = (await field.count()) > 0 ? await field.inputValue() : null;
  await page.getByRole('button', { name: t('invitations.create') }).click();
  if (previous !== null) {
    await expect.poll(async () => (await field.inputValue()) !== previous).toBe(true);
  }
  return readSecretLink(page, t('invitations.linkLabel'));
}

// Гость на открытой странице `/invite#…`: заполняет форму и вступает в семью (E-10).
// E-10: одно принятие из лимита 10 в час на адрес.
export async function acceptInvitation(page: Page, account: Account, familyName: string) {
  await expect(page.getByRole('heading', { level: 1, name: t('invite.title') })).toBeVisible();
  await page.getByLabel(t('invite.email'), { exact: true }).fill(account.email);
  await page.getByLabel(t('invite.password'), { exact: true }).fill(account.password);
  await page.getByLabel(t('invite.displayName'), { exact: true }).fill(account.displayName);
  await page.getByRole('button', { name: t('invite.submit') }).click();
  await expectFamilyPage(page, familyName);
}

// Новый участник общей семьи: admin (страница с его сессией) создаёт приглашение, гость
// в отдельном контексте принимает его. Возвращает страницу участника с сессией.
export async function inviteMember(
  adminPage: Page,
  openContext: OpenContext,
  account: Account,
  familyName: string,
): Promise<Page> {
  await adminPage.goto('/invitations');
  const link = await createInvitation(adminPage);
  const memberPage = await (await openContext()).newPage();
  await openSecretLink(memberPage, link);
  await acceptInvitation(memberPage, account, familyName);
  return memberPage;
}

// N-UX-01: страница не шире окна.
export async function expectNoHorizontalScroll(page: Page) {
  const fits = await page.evaluate<boolean>(
    'document.documentElement.scrollWidth <= document.documentElement.clientWidth',
  );
  expect(fits, `горизонтальная прокрутка на ${new URL(page.url()).pathname}`).toBe(true);
}

// F7 AC-20, FR-031: на открытой `/settings` — блок процедуры удаления аккаунта (запрос к admin
// семьи); действия самоудаления нет (N-PRV-07): ни кнопки или ссылки в блоке, ни кнопки на
// странице, кроме «Сохранить» формы имени.
export async function expectAccountDeletionProcedure(page: Page) {
  await expect(page).toHaveURL('/settings');
  const block = page.getByRole('region', { name: t('settings.deleteAccount.title') });
  await expect(block).toBeVisible();
  await expect(block.getByText(t('settings.deleteAccount.text'), { exact: true })).toBeVisible();
  await expect(block.getByRole('button')).toHaveCount(0);
  await expect(block.getByRole('link')).toHaveCount(0);
  const buttons = page.getByRole('main').getByRole('button');
  await expect(buttons).toHaveCount(1);
  await expect(buttons).toHaveAccessibleName(t('settings.save'));
}

// Строка с кнопкой (N-UX-01, P-18): ширина кнопки не меньше ширины по содержимому, подпись в одну
// строку и не обрезана, кнопка внутри строки и не перекрывает соседний элемент `neighbour`.
// Отсутствия горизонтальной прокрутки для этого недостаточно. `label` — подпись в языке страницы;
// `accessibleName` — доступное имя, если оно длиннее подписи (F15: «Скрыть: {название}»).
export async function expectRowButtonFits(
  row: Locator,
  neighbour: Locator,
  label: string,
  accessibleName: string = label,
) {
  const button = row.getByRole('button', { name: accessibleName, exact: true });
  await expect(button).toBeVisible();
  await expect(button).toHaveText(label);
  const measure = await button.evaluate((element) => {
    type Rect = { top: number; left: number; right: number; width: number; height: number };
    type Range = { selectNodeContents(node: unknown): void; getClientRects(): ArrayLike<Rect> };
    type Style = Record<
      'paddingLeft' | 'paddingRight' | 'borderLeftWidth' | 'borderRightWidth',
      string
    >;
    const view = globalThis as unknown as {
      document: { createRange(): Range };
      getComputedStyle: (node: unknown) => Style;
    };
    const { document } = view;
    const box = element as unknown as {
      scrollWidth: number;
      clientWidth: number;
      getBoundingClientRect(): Rect;
    };
    const range = document.createRange();
    range.selectNodeContents(element);
    const rects = Array.from(range.getClientRects()).filter(
      (rect) => rect.width > 0 && rect.height > 0,
    );
    const tops = new Set(rects.map((rect) => Math.round(rect.top)));
    const style = view.getComputedStyle(element);
    const chrome = [
      style.paddingLeft,
      style.paddingRight,
      style.borderLeftWidth,
      style.borderRightWidth,
    ].reduce((sum, value) => sum + Number.parseFloat(value), 0);
    const textWidth =
      rects.length === 0
        ? 0
        : Math.max(...rects.map((rect) => rect.right)) -
          Math.min(...rects.map((rect) => rect.left));
    return {
      lines: tops.size,
      scrollWidth: box.scrollWidth,
      clientWidth: box.clientWidth,
      width: box.getBoundingClientRect().width,
      contentWidth: textWidth + chrome,
    };
  });
  expect(measure.lines, `подпись «${label}» — одна строка`).toBe(1);
  expect(
    measure.scrollWidth,
    `подпись «${label}» не обрезана: scrollWidth ≤ clientWidth`,
  ).toBeLessThanOrEqual(measure.clientWidth);
  expect(
    measure.width,
    `ширина кнопки «${label}» не меньше ширины по содержимому`,
  ).toBeGreaterThanOrEqual(measure.contentWidth - 0.5);

  const [rowBox, buttonBox, neighbourBox] = await Promise.all([
    row.boundingBox(),
    button.boundingBox(),
    neighbour.boundingBox(),
  ]);
  if (!rowBox || !buttonBox || !neighbourBox) throw new Error('строка, кнопка или сосед скрыты');
  expect(buttonBox.x, 'кнопка не выходит за левый край строки').toBeGreaterThanOrEqual(
    rowBox.x - 0.5,
  );
  expect(
    buttonBox.x + buttonBox.width,
    'кнопка не выходит за правый край строки',
  ).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
  const overlaps =
    buttonBox.x < neighbourBox.x + neighbourBox.width - 0.5 &&
    neighbourBox.x < buttonBox.x + buttonBox.width - 0.5 &&
    buttonBox.y < neighbourBox.y + neighbourBox.height - 0.5 &&
    neighbourBox.y < buttonBox.y + buttonBox.height - 0.5;
  expect(overlaps, `кнопка «${label}» не перекрывает соседний элемент строки`).toBe(false);
}

// Язык интерфейса страницы без изменения профиля: ответ E-2 `GET /api/me` подменяется
// (`profile.language`), язык следует за профилем (FR-028). Профили общей семьи делят сценарии:
// PATCH `/api/me` поменял бы язык параллельным сценариям.
export async function routeProfileLanguage(page: Page, language: Language) {
  await page.route('**/api/me', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    if (response.status() !== 200) {
      await route.fulfill({ response });
      return;
    }
    const me = (await response.json()) as { profile: { language: Language } };
    me.profile.language = language;
    await route.fulfill({ response, json: me });
  });
}
