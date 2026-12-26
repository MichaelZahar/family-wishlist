import type { Locator, Page } from '@playwright/test';

import {
  createInvitation,
  expect,
  expectFamilyPage,
  expectNoHorizontalScroll,
  membersList,
  openSecretLink,
  expectRowButtonFits,
  readSecretLink,
  routeProfileLanguage,
  t,
  test,
  uniqueSuffix,
  type SecretLink,
} from './support/app.ts';
import {
  childrenBlock,
  childRow,
  profileLabel,
  profilePath,
  profileSwitcher,
  routeChildName,
  trackChildWrites,
  waitForChildren,
} from './support/children.ts';
import { translate, type Language } from './support/i18n.ts';
import {
  readSharedFamily,
  SHARED_ACCESS_OWNER_STATE,
  SHARED_ADMIN_STATE,
  SHARED_EMPTY_POOL_STATE,
  SHARED_PARSE_MEMBER_2_STATE,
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
  createSharedWishlistFixture,
  createWishlistFixture,
  createWishlistViaApi,
  deleteWishlistFixture,
  deleteWishlistsViaApi,
  expectLongLinkRemoveButtonFits,
  listItems,
  LONG_DESCRIPTION_LENGTH,
  longDescription,
  type WishlistFixture,
} from './support/wishlists.ts';

// T072 · N-UX-01, SC-009: все экраны F1 — `/register`, `/login`, `/invite`, `/reset-password`,
// `/`, `/invitations`, `/settings` — при ширине 360 px без горизонтальной прокрутки.
// T054 · F2, SC-010: `/wishes` пустой и с желаниями, `/wishes/new` с ошибками полей,
// `/wishes/:wishId` с диалогом удаления, `/wishes/:wishId/edit`.
// F4 T079 · SC-010: страницы T078 — `/wishlists` пустой и с вишлистами, `/wishlists/new` с ошибкой
// поля и раскрытым «Новое событие», `/wishlists/:id`, `/wishlists/:id/add`, `/wishes/:wishId`
// с блоком «Вишлисты», `/events` пустой и с событиями, `/events/new`, диалоги удаления.
// F5 T071 · SC-013, P-18: страницы T070 при 360 px на `ru` и `en`, геометрия строк с кнопками.
// Расход лимитов: 0 × E-1, 0 × E-10 (admin — общая семья прогона; приглашение не принимают;
// участник с пустым пулом создан в `setup`, его E-10 учтён там); F5 — 1 × G-1, 1 × L-14.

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

  // F10 T009: страницы писем. В e2e отправка не настроена (FR-012): ни одного письма не уходит.
  // Расход лимитов: 1 × E-14 (10 в час на IP).
  test('N-UX-01: «/forgot-password» и «/email-confirm» — без горизонтальной прокрутки', async ({
    page,
  }) => {
    await page.goto('/login');
    await page.getByRole('link', { name: t('login.forgotLink') }).click();
    await expect(page).toHaveURL('/forgot-password');
    await expect(
      page.getByRole('heading', { level: 1, name: t('forgotPassword.title') }),
    ).toBeVisible();
    await page.getByLabel(t('forgotPassword.email'), { exact: true }).fill('nobody@example.test');
    await page.getByRole('button', { name: t('forgotPassword.submit') }).click();
    await expect(page.getByRole('alert')).toHaveText(t('forgotPassword.unavailable'));
    await expectNoHorizontalScroll(page);

    await page.goto('/email-confirm');
    await expect(page.getByRole('alert')).toHaveText(t('emailConfirm.invalid'));
    await expectNoHorizontalScroll(page);

    await page.goto(`/email-confirm#${UNKNOWN_TOKEN}`);
    await page.reload();
    await expect(page.getByRole('button', { name: t('emailConfirm.submit') })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.getByRole('button', { name: t('emailConfirm.submit') }).click();
    await expect(page.getByRole('alert')).toHaveText(t('emailConfirm.invalid'));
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
    // F10 FR-012: отправка не настроена.
    await expect(page.getByText(t('settings.emails.unavailable'))).toBeVisible();
    await expect(page.getByLabel(t('settings.language'), { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

// F7 T058 · N-UX-01, SC-010, P-18 (specs/005-admin-panel): страницы T057 при 360 px. Длинные имена
// (80 символов — предел `DisplayName`) в общую семью не добавить без E-10 и смены имён общих
// профилей (P-12), поэтому ответы E-4 и E-6 дополняются записями с длинными именами через
// `page.route` по схемам контракта (`Member`, `InvitationHistoryItem`). Действия над этими
// записями не отправляются: диалог удаления только открывается и закрывается.
const LONG_MEMBER_ID = '00000000-0000-4000-8000-0000000e2e58';
const LONG_NAME = `Константин ${'Длинноеимябезпробелов'.repeat(4)}`.slice(0, 80);
const LONG_AUTHOR = `Александра ${'Авторприглашения'.repeat(5)}`.slice(0, 80);
const LONG_JOINER = `Максимилиан ${'Вступившийучастник'.repeat(5)}`.slice(0, 80);
const LONG_HISTORY = [
  {
    id: '00000000-0000-4000-8000-0000000e2e59',
    status: 'active',
    createdAt: '2099-01-02T10:00:00.000Z',
    expiresAt: '2099-01-09T10:00:00.000Z',
    createdByName: LONG_AUTHOR,
    usedAt: null,
    revokedAt: null,
    usedByName: null,
  },
  {
    id: '00000000-0000-4000-8000-0000000e2e5a',
    status: 'used',
    createdAt: '2099-01-01T10:00:00.000Z',
    expiresAt: '2099-01-08T10:00:00.000Z',
    createdByName: LONG_AUTHOR,
    usedAt: '2099-01-01T12:00:00.000Z',
    revokedAt: null,
    usedByName: LONG_JOINER,
  },
] as const;

interface ButtonGeometry {
  lines: number;
  width: number;
  contentWidth: number;
  scrollWidth: number;
  clientWidth: number;
  left: number;
  right: number;
}

// Геометрия кнопки: строки подписи, ширина кнопки и ширина по содержимому (подпись в одну
// строку + отступы и рамки).
async function buttonGeometry(button: Locator): Promise<ButtonGeometry> {
  return button.evaluate((element) => {
    type Rect = { top: number; left: number; right: number; width: number; height: number };
    type Range = { selectNodeContents(node: unknown): void; getClientRects(): ArrayLike<Rect> };
    type Style = Record<
      'paddingLeft' | 'paddingRight' | 'borderLeftWidth' | 'borderRightWidth',
      string
    >;
    const scope = globalThis as unknown as {
      document: { createRange(): Range };
      getComputedStyle(node: unknown): Style;
    };
    const box = element as unknown as {
      scrollWidth: number;
      clientWidth: number;
      getBoundingClientRect(): Rect;
    };
    const range = scope.document.createRange();
    range.selectNodeContents(element);
    const rects = Array.from(range.getClientRects()).filter(
      (rect) => rect.width > 0 && rect.height > 0,
    );
    const style = scope.getComputedStyle(element);
    const chrome = [
      style.paddingLeft,
      style.paddingRight,
      style.borderLeftWidth,
      style.borderRightWidth,
    ].reduce((sum, value) => sum + Number.parseFloat(value), 0);
    const rect = box.getBoundingClientRect();
    return {
      lines: new Set(rects.map((item) => Math.round(item.top))).size,
      width: rect.width,
      contentWidth: rects.reduce((sum, item) => sum + item.width, 0) + chrome,
      scrollWidth: box.scrollWidth,
      clientWidth: box.clientWidth,
      left: rect.left,
      right: rect.right,
    };
  });
}

// N-UX-01, P-18: подпись в одну строку, кнопка не уже содержимого и не выходит за строку.
async function expectButtonFits(row: Locator, label: string) {
  const button = row.getByRole('button', { name: label, exact: true });
  await expect(button).toBeVisible();
  await expect(button).toHaveText(label);
  const geometry = await buttonGeometry(button);
  const rowBox = await row.boundingBox();
  expect(rowBox, 'строка на странице').not.toBeNull();
  const { x, width } = rowBox ?? { x: 0, width: 0 };

  expect(geometry.lines, `подпись «${label}» — одна строка`).toBe(1);
  expect(
    geometry.width,
    `ширина кнопки «${label}» (${String(geometry.width)}) не меньше ширины по содержимому (${String(geometry.contentWidth)})`,
  ).toBeGreaterThanOrEqual(geometry.contentWidth - 0.5);
  expect(
    geometry.scrollWidth,
    `подпись «${label}» не обрезана: scrollWidth ≤ clientWidth`,
  ).toBeLessThanOrEqual(geometry.clientWidth);
  expect(geometry.left, `кнопка «${label}» не выходит за левый край строки`).toBeGreaterThanOrEqual(
    x - 0.5,
  );
  expect(geometry.right, `кнопка «${label}» не выходит за правый край строки`).toBeLessThanOrEqual(
    x + width + 0.5,
  );
}

// E-4: к ответу добавляется участник с длинным именем.
async function routeLongMember(page: Page) {
  await page.route('**/api/family/members', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as { members: unknown[] };
    await route.fulfill({
      response,
      json: {
        members: [
          ...body.members,
          { profileId: LONG_MEMBER_ID, displayName: LONG_NAME, role: 'member' },
        ],
      },
    });
  });
}

// E-6: к первой странице истории добавляются записи с длинными именами автора и вступившего.
async function routeLongHistory(page: Page) {
  await page.route('**/api/invitations*', async (route) => {
    const url = new URL(route.request().url());
    if (
      route.request().method() !== 'GET' ||
      url.pathname !== '/api/invitations' ||
      url.searchParams.has('cursor')
    ) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as { invitations: unknown[]; nextCursor: string | null };
    // Не больше 50 записей на странице: последние записи ответа уступают место.
    const invitations = [...LONG_HISTORY, ...body.invitations].slice(0, 50);
    await route.fulfill({ response, json: { ...body, invitations } });
  });
}

// Запросы E-11, E-12, E-13: сценарий их не отправляет (P-12).
function trackFamilyWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (
      request.method() !== 'GET' &&
      (pathname === '/api/family' || pathname.startsWith('/api/family/members/')) &&
      !pathname.endsWith('/password-reset')
    ) {
      writes.push(`${request.method()} ${pathname}`);
    }
  });
  return writes;
}

test.describe('F7: admin общей семьи', () => {
  // T058. Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  for (const language of ['ru', 'en'] as const) {
    test(`F7 T058 N-UX-01, SC-010, P-18 (${language}): «/» при 360 px — строка участника с длинным именем: «Назначить администратором», «Ссылка сброса пароля», «Удалить» в одну строку и не уже содержимого; форма переименования; диалог удаления открыт и закрыт — без горизонтальной прокрутки`, async ({
      page,
    }) => {
      const tr = (key: string) => translate(language, key);
      const { admin, member } = readSharedFamily();
      const writes = trackFamilyWrites(page);
      await routeProfileLanguage(page, language);
      await routeLongMember(page);
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(page.getByRole('heading', { level: 1, name: tr('family.title') })).toBeVisible();
      await expect(page.getByLabel(tr('family.rename.label'), { exact: true })).toHaveValue(
        admin.familyName,
      );

      const longRow = membersList(page, language).filter({ hasText: LONG_NAME });
      const memberRow = membersList(page, language).filter({ hasText: member.displayName });
      await expect(longRow).toHaveCount(1);
      await expect(memberRow).toHaveCount(1);
      for (const row of [longRow, memberRow]) {
        for (const key of [
          'family.actions.makeAdmin',
          'family.reset.action',
          'family.actions.remove',
        ]) {
          await expectButtonFits(row, tr(key));
        }
      }
      await expect(
        page.getByRole('button', { name: tr('family.rename.save'), exact: true }),
      ).toBeVisible();
      await expectNoHorizontalScroll(page);

      await longRow.getByRole('button', { name: tr('family.actions.remove'), exact: true }).click();
      const dialog = page.getByRole('alertdialog', {
        name: tr('family.remove.confirmTitle').replace('{{name}}', LONG_NAME),
      });
      await expect(dialog).toBeVisible();
      await expectNoHorizontalScroll(page);
      await dialog.getByRole('button', { name: tr('family.remove.cancel'), exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect(writes).toEqual([]);
    });
  }

  test('F7 T058 N-UX-01, SC-010: «/invitations» при 360 px — записи истории с длинными именами автора и вступившего, «Отозвать» в одну строку — без горизонтальной прокрутки', async ({
    page,
  }) => {
    await routeLongHistory(page);
    await page.goto('/invitations');
    await expect(
      page.getByRole('heading', { level: 1, name: t('invitations.title') }),
    ).toBeVisible();
    const rows = page.getByRole('main').getByRole('listitem');
    const usedRow = rows.filter({ hasText: `${t('invitations.history.usedBy')} ${LONG_JOINER}` });
    const activeRow = rows
      .filter({ hasText: `${t('invitations.history.createdBy')} ${LONG_AUTHOR}` })
      // «Действует» — подпись состояния целиком: «Действует до:» есть в каждой записи.
      .filter({ has: page.getByText(t('invitations.history.status.active'), { exact: true }) });
    await expect(usedRow).toHaveCount(1);
    await expect(usedRow).toContainText(`${t('invitations.history.createdBy')} ${LONG_AUTHOR}`);
    await expect(activeRow).toHaveCount(1);
    await expectButtonFits(activeRow, t('invitations.revoke'));
    await expectNoHorizontalScroll(page);
  });

  test('F7 T058 N-UX-01, SC-010: «/settings» при 360 px — блок удаления аккаунта без горизонтальной прокрутки', async ({
    page,
  }) => {
    await page.goto('/settings');
    const block = page.getByRole('region', { name: t('settings.deleteAccount.title') });
    await expect(block).toBeVisible();
    await expect(block.getByText(t('settings.deleteAccount.text'), { exact: true })).toBeVisible();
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

// F5 (specs/006-wishlist-access): G-1 гостевой страницы `/s` — токен только в заголовке.
const PUBLIC_WISHLIST_PATH = '/api/public/wishlist';
const MOBILE_VIEWPORT = { width: 360, height: 740 };

test.describe('F5: участник общей семьи с пустым «Открытые мне»', () => {
  // T071 · SC-013, N-UX-01. Профиль из `setup`: сценарии F5 ему вишлисты не открывают (R-20).
  // Язык — подмена E-2 (`routeProfileLanguage`), профиль не меняется.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × G-1, 0 × L-14.
  test.use({ storageState: SHARED_EMPTY_POOL_STATE });

  for (const language of ['ru', 'en'] as const) {
    test(`SC-013, N-UX-01 (${language}): «/shared» пустая при 360 px — без горизонтальной прокрутки`, async ({
      page,
    }) => {
      const tr = (key: string) => translate(language, key);
      await routeProfileLanguage(page, language);
      await page.goto('/shared');
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(
        page.getByRole('heading', { level: 1, name: tr('shared.list.title') }),
      ).toBeVisible();
      await expect(page.getByText(tr('shared.list.empty'), { exact: true })).toBeVisible();
      await expectNoHorizontalScroll(page);
    });
  }
});

test.describe('F5: владелец вишлистов, получатель и гость', () => {
  // T071 · SC-013, N-UX-01, P-18: страницы T070 при 360 px на `ru` и `en` — без горизонтальной
  // прокрутки; кнопки «Отозвать доступ», «Новая ссылка», «Отозвать ссылку» и раскрытия описания
  // не уже ширины по содержимому, подпись в одну строку (`expectRowButtonFits`). Описание из 2000
  // символов раскрыто. Вишлист `accessOwner` с длинными названиями — W-2, EV-2, L-2, L-7; открыт
  // `parseMember2` через L-12: `access.spec.ts` US4 проверяет место вишлиста первым на «Открытые
  // мне» `parseMember1` (R-20). Язык владельца и получателя — подмена E-2
  // (`routeProfileLanguage`); гостя — язык браузера контекста. Ссылка выпускается один раз (L-14);
  // `/s` на `en` получает ответ G-1 из `ru` подменой `route` — до API запрос не доходит.
  // Данные удаляются в `finally` (L-5).
  // Расход лимитов: 0 × E-1, 0 × E-10, 1 × G-1 (гость `ru`; `/s#abc` G-1 не запрашивает — U2),
  // 1 × L-14 у `accessOwner`.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('SC-013, N-UX-01, P-18: блок «Доступ», диалоги ссылки, «Открытые мне», открытый вишлист с раскрытым описанием, «/s» и «ссылка недействительна» при 360 px на ru и en — без горизонтальной прокрутки, кнопки строк целиком', async ({
    page,
    openContext,
  }) => {
    const { parseMember2 } = readSharedFamily();
    const run = uniqueSuffix();
    await routeLinkImages(page.context());
    await page.goto('/');
    let fixture: Partial<WishlistFixture> = {};
    // Запросы G-1, дошедшие до API, и ответы G-1 подменой `route`.
    let publicRequests = 0;
    let replayed = 0;

    try {
      const description = longDescription(run);
      fixture = await createSharedWishlistFixture(
        page,
        {
          wish: { ...longWishWithImage(run, `mobile-shared-${run}`), description },
          event: longTitle('360 px событие F5', run),
          wishlist: longTitle('360 px открытый вишлист', run),
        },
        parseMember2.displayName,
      );
      const { wish, wishlist } = fixture as WishlistFixture;
      const sharedWish = { title: wish.title, description };

      const recipientContext = await openContext({
        storageState: SHARED_PARSE_MEMBER_2_STATE,
        viewport: MOBILE_VIEWPORT,
      });
      await routeLinkImages(recipientContext);
      const recipientPage = await recipientContext.newPage();

      let link: SecretLink = { url: '' };
      let publicResponse: { status: number; contentType: string; body: Buffer } | null = null;

      for (const language of ['ru', 'en'] as const) {
        const tr = (key: string) => translate(language, key);
        const access = page.getByRole('region', { name: tr('wishlists.access.title') });
        const linkButton = (key: string) =>
          access.getByRole('button', { name: tr(`wishlists.access.link.${key}`), exact: true });

        await test.step(`${language}: блок «Доступ» — панель ссылки, строка получателя, кнопки ссылки, диалоги`, async () => {
          await routeProfileLanguage(page, language);
          await page.goto(`/wishlists/${wishlist.id}`);
          await expect(page.locator('html')).toHaveAttribute('lang', language);
          await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();

          if (language === 'ru') {
            await linkButton('issue').click();
            link = await readSecretLink(page, tr('wishlists.access.link.panelLink'));
            await expectNoHorizontalScroll(page);
            await linkButton('close').click();
          }
          await expect(
            access.getByText(tr('wishlists.access.link.active'), { exact: true }),
          ).toBeVisible();

          const recipientRow = access.getByRole('listitem').filter({
            has: page.getByRole('button', { name: tr('wishlists.access.revoke'), exact: true }),
            hasText: parseMember2.displayName,
          });
          await expect(recipientRow).toHaveCount(1);
          await expectRowButtonFits(
            recipientRow,
            recipientRow.getByText(parseMember2.displayName, { exact: true }),
            tr('wishlists.access.revoke'),
          );
          const linkRow = access
            .locator('p')
            .filter({
              has: page.getByRole('button', {
                name: tr('wishlists.access.link.reissue'),
                exact: true,
              }),
            })
            .filter({
              has: page.getByRole('button', {
                name: tr('wishlists.access.link.revoke'),
                exact: true,
              }),
            });
          await expect(linkRow).toHaveCount(1);
          await expectRowButtonFits(
            linkRow,
            linkButton('revoke'),
            tr('wishlists.access.link.reissue'),
          );
          await expectRowButtonFits(
            linkRow,
            linkButton('reissue'),
            tr('wishlists.access.link.revoke'),
          );
          await expectNoHorizontalScroll(page);

          for (const [open, title, cancel] of [
            ['reissue', 'reissueConfirmTitle', 'reissueCancel'],
            ['revoke', 'revokeConfirmTitle', 'revokeCancel'],
          ] as const) {
            await linkButton(open).click();
            const dialog = page.getByRole('alertdialog', {
              name: tr(`wishlists.access.link.${title}`),
            });
            await expect(dialog).toBeVisible();
            await expectNoHorizontalScroll(page);
            await dialog
              .getByRole('button', { name: tr(`wishlists.access.link.${cancel}`), exact: true })
              .click();
            await expect(dialog).toHaveCount(0);
          }
        });

        await test.step(`${language}: «Открытые мне» с вишлистом; открытый вишлист с раскрытым описанием`, async () => {
          await routeProfileLanguage(recipientPage, language);
          await recipientPage.goto('/shared');
          await expect(recipientPage.locator('html')).toHaveAttribute('lang', language);
          await expect(
            listItems(recipientPage).getByRole('link', { name: wishlist.title, exact: true }),
          ).toBeVisible();
          await expectNoHorizontalScroll(recipientPage);

          await recipientPage.goto(`/shared/${wishlist.id}`);
          await expect(
            recipientPage.getByRole('heading', { level: 1, name: wishlist.title }),
          ).toBeVisible();
          await expectDescriptionToggleFits(recipientPage, sharedWish, language);
          await expectNoHorizontalScroll(recipientPage);
        });

        await test.step(`${language}: «/s» по ссылке с раскрытым описанием; «/s#abc» — «ссылка недействительна»`, async () => {
          const guestContext = await openContext({
            locale: language === 'ru' ? 'ru-RU' : 'en-US',
            viewport: MOBILE_VIEWPORT,
          });
          await routeLinkImages(guestContext);
          if (publicResponse) {
            const replay = publicResponse;
            await guestContext.route(`**${PUBLIC_WISHLIST_PATH}*`, async (route) => {
              replayed += 1;
              await route.fulfill({
                status: replay.status,
                contentType: replay.contentType,
                body: replay.body,
              });
            });
          }
          const guestPage = await guestContext.newPage();
          guestPage.on('request', (request) => {
            if (new URL(request.url()).pathname === PUBLIC_WISHLIST_PATH) publicRequests += 1;
          });
          const response = guestPage.waitForResponse(
            (candidate) => new URL(candidate.url()).pathname === PUBLIC_WISHLIST_PATH,
          );
          await openSecretLink(guestPage, link);
          const received = await response;
          expect(received.status(), 'ответ G-1').toBe(200);
          publicResponse ??= {
            status: received.status(),
            contentType: received.headers()['content-type'] ?? 'application/json',
            body: await received.body(),
          };
          await expect(guestPage.locator('html')).toHaveAttribute('lang', language);
          await expect(
            guestPage.getByRole('heading', { level: 1, name: wishlist.title }),
          ).toBeVisible();
          await expectDescriptionToggleFits(guestPage, sharedWish, language);
          await expectNoHorizontalScroll(guestPage);

          await openSecretLink(guestPage, { url: `${new URL(link.url).origin}/s#abc` });
          await expect(
            guestPage.getByRole('heading', { level: 1, name: tr('guest.invalid.title') }),
          ).toBeVisible();
          await expectNoHorizontalScroll(guestPage);
          await guestPage.waitForLoadState('networkidle');
        });
      }

      expect(
        publicRequests - replayed,
        'R-20: запросов G-1 до API за сценарий T071',
      ).toBeLessThanOrEqual(1);
    } finally {
      await deleteWishlistFixture(page, fixture);
    }
  });
});

// Строка желания получателя и гостя: кнопка раскрытия описания целиком до и после раскрытия
// (P-18); описание из 2000 символов раскрыто на месте полностью (FR-011).
async function expectDescriptionToggleFits(
  page: Page,
  wish: { title: string; description: string },
  language: Language,
) {
  const tr = (key: string) => translate(language, key);
  const row = listItems(page).filter({ hasText: wish.title });
  await expect(row).toHaveCount(1);
  const titleText = row.getByText(wish.title, { exact: true });
  await expectRowButtonFits(row, titleText, tr('shared.wish.showDescription'));
  await row.getByRole('button', { name: tr('shared.wish.showDescription'), exact: true }).click();
  const hide = row.getByRole('button', { name: tr('shared.wish.hideDescription'), exact: true });
  await expect(hide).toHaveAttribute('aria-expanded', 'true');
  const description = row.getByText(wish.description, { exact: true });
  await expect(description).toBeVisible();
  expect(
    (
      await description.evaluate(
        (element) => (element as unknown as { textContent: string | null }).textContent ?? '',
      )
    ).length,
    'описание раскрыто целиком',
  ).toBe(LONG_DESCRIPTION_LENGTH);
  await expectRowButtonFits(row, titleText, tr('shared.wish.hideDescription'));
}

// F8 T070 · R-17, SC-011, N-UX-01, P-18 (specs/007-child-profiles): экраны T069 при 360 px на `ru`
// и `en`. Имя ребёнка из 80 символов (предел FR-006) с длинным словом без пробелов — подмена
// ответа CH-1 (`routeChildName`) для постоянного `accessOwnerChild`: постоянных детей сценарии не
// переименовывают, а временный ребёнок у любого участника общей семьи меняет то, что проверяют
// другие сценарии: варианты переключателя `accessOwner` и `parseMember2` (`children.spec.ts` US2,
// US6, US7), отсутствие переключателя у admin, `parseMember1`, `emptyPoolMember` (US2 шаг 1);
// `member` и admin детьми не управляют (R-14). Язык — подмена E-2 (`routeProfileLanguage`).
const LONG_CHILD_NAME = `Анастасия ${'Длинноеимяребёнкабезпробелов'.repeat(4)}`.slice(0, 80);

// Шапка с переключателем при 360 px: переключатель и метка в пределах окна, подпись метки
// не обрезана, навигация видна; горизонтальной прокрутки нет.
async function expectSwitcherAndLabelFit(page: Page, language: Language, name: string) {
  const tr = (key: string) => translate(language, key);
  const viewport = page.viewportSize()?.width ?? MOBILE_VIEWPORT.width;
  const select = profileSwitcher(page, language);
  const label = profileLabel(page, name, tr('profiles.label'));
  await expect(select).toBeVisible();
  await expect(label).toBeVisible();
  await expect(page.getByRole('navigation', { name: tr('nav.label') })).toBeVisible();
  for (const [element, what] of [
    [select, 'переключатель'],
    [label, 'метка профиля'],
    [page.getByRole('banner'), 'шапка'],
  ] as const) {
    const box = await element.boundingBox();
    if (!box) throw new Error(`${what} скрыт`);
    expect(box.x, `${what} не выходит за левый край окна`).toBeGreaterThanOrEqual(-0.5);
    expect(box.x + box.width, `${what} не выходит за правый край окна`).toBeLessThanOrEqual(
      viewport + 0.5,
    );
  }
  const overflow = await label.evaluate((element) => {
    const box = element as unknown as { scrollWidth: number; clientWidth: number };
    return { scrollWidth: box.scrollWidth, clientWidth: box.clientWidth };
  });
  expect(overflow.scrollWidth, 'метка профиля не обрезана').toBeLessThanOrEqual(
    overflow.clientWidth,
  );
  await expectNoHorizontalScroll(page);
}

test.describe('F8: управляющий постоянного детского профиля', () => {
  // Пул и вишлист `accessOwnerChild` по позиции никто не проверяет; желание и вишлист сценария —
  // с `uniqueSuffix`, удаляются в `finally` (W-5, L-5 с `X-Profile-Id`). Имя `accessOwner`
  // не проверяется: `access.spec.ts` US6 временно меняет его в другом воркере.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  for (const language of ['ru', 'en'] as const) {
    test(`F8 T070 SC-011, N-UX-01 (${language}): пул и вишлист постоянного ребёнка при 360 px — переключатель и метка с именем 80 символов не ломают шапку, без горизонтальной прокрутки`, async ({
      page,
    }) => {
      const tr = (key: string) => translate(language, key);
      const { accessOwnerChild: child } = readSharedFamily();
      const scope = { profileId: child.id };
      const run = uniqueSuffix();
      await routeProfileLanguage(page, language);
      await routeChildName(page, child.id, LONG_CHILD_NAME);
      await page.goto('/');
      const wish = await createWishViaApi(page, longWish(run), scope);
      let wishlistId: string | undefined;
      try {
        const wishlist = await createWishlistViaApi(
          page,
          longTitle('360 px вишлист ребёнка', run),
          undefined,
          scope,
        );
        wishlistId = wishlist.id;
        await addWishesViaApi(page, wishlist.id, [wish.id], scope);

        const children = waitForChildren(page);
        await page.goto(profilePath(child.id, 'wishes'));
        expect((await children).status(), 'ответ CH-1').toBe(200);
        await expect(page.locator('html')).toHaveAttribute('lang', language);
        await expect(
          page.getByRole('heading', { level: 1, name: tr('wishes.pool.title') }),
        ).toBeVisible();
        await expect(profileSwitcher(page, language)).toHaveValue(child.id);
        await expect(
          profileSwitcher(page, language).locator('option', { hasText: LONG_CHILD_NAME }),
        ).toHaveCount(1);
        await expect(
          poolItems(page).getByRole('link', { name: wish.title, exact: true }),
        ).toBeVisible();
        await expectSwitcherAndLabelFit(page, language, LONG_CHILD_NAME);

        await page.goto(profilePath(child.id, `wishlists/${wishlist.id}`));
        await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
        await expect(profileSwitcher(page, language)).toHaveValue(child.id);
        // Строка желания вишлиста — с «Исключить» в языке страницы (`wishlistWishItems` — `ru`).
        await expect(
          listItems(page)
            .filter({
              has: page.getByRole('button', { name: tr('wishlists.view.removeWish'), exact: true }),
            })
            .filter({ hasText: wish.title }),
        ).toHaveCount(1);
        await expectSwitcherAndLabelFit(page, language, LONG_CHILD_NAME);
      } finally {
        if (wishlistId !== undefined) await deleteWishlistsViaApi(page, [wishlistId], scope);
        await deleteWishesViaApi(page, [wish.id], scope);
      }
    });
  }
});

test.describe('F8: admin общей семьи', () => {
  // Блок «Детские профили» на «Семья»: строка `accessOwnerChild` с именем 80 символов (подмена
  // CH-1), формы создания, изменения имени и смены управляющего, диалог удаления — открыты
  // и закрыты без отправки (CH-2…CH-5 не отправляются). Строка — по точному имени: в блоке есть
  // временные дети `children.spec.ts` (R-14).
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1.
  test.use({ storageState: SHARED_ADMIN_STATE });

  for (const language of ['ru', 'en'] as const) {
    test(`F8 T070 SC-011, N-UX-01, P-18 (${language}): «/» при 360 px — строка ребёнка с именем 80 символов: «Изменить имя», «Сменить управляющего», «Удалить» в одну строку и не уже содержимого; формы создания, изменения имени, смены управляющего и диалог удаления — без горизонтальной прокрутки`, async ({
      page,
    }) => {
      const tr = (key: string) => translate(language, key);
      const { accessOwnerChild: child } = readSharedFamily();
      const writes = trackChildWrites(page);
      await routeProfileLanguage(page, language);
      await routeChildName(page, child.id, LONG_CHILD_NAME);
      const children = waitForChildren(page);
      await page.goto('/');
      expect((await children).status(), 'ответ CH-1').toBe(200);
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(page.getByRole('heading', { level: 1, name: tr('family.title') })).toBeVisible();

      const block = childrenBlock(page, language);
      const row = childRow(page, LONG_CHILD_NAME, language);
      await expect(row).toHaveCount(1);
      const actions = [
        'family.children.rename.action',
        'family.children.manager.action',
        'family.children.delete.action',
      ];
      for (const key of actions) await expectButtonFits(row, tr(key));
      await expectNoHorizontalScroll(page);

      await test.step('форма создания с именем 80 символов', async () => {
        const form = block
          .locator('form')
          .filter({ has: page.getByRole('heading', { name: tr('family.children.create.title') }) });
        await expect(form).toHaveCount(1);
        const name = form.getByLabel(tr('family.children.create.name'), { exact: true });
        await name.fill(LONG_CHILD_NAME);
        await expect(
          form.getByLabel(tr('family.children.create.manager'), { exact: true }),
        ).toBeVisible();
        await expectButtonFits(form, tr('family.children.create.submit'));
        await expectNoHorizontalScroll(page);
        await name.fill('');
      });

      await test.step('форма изменения имени открыта и отменена', async () => {
        await row
          .getByRole('button', { name: tr('family.children.rename.action'), exact: true })
          .click();
        const input = row.getByLabel(tr('family.children.rename.name'), { exact: true });
        await expect(input).toHaveValue(LONG_CHILD_NAME);
        for (const key of ['family.children.rename.save', 'family.children.rename.cancel']) {
          await expectButtonFits(row, tr(key));
        }
        await expectNoHorizontalScroll(page);
        await row
          .getByRole('button', { name: tr('family.children.rename.cancel'), exact: true })
          .click();
        await expect(input).toHaveCount(0);
      });

      await test.step('форма смены управляющего открыта и отменена', async () => {
        await row
          .getByRole('button', { name: tr('family.children.manager.action'), exact: true })
          .click();
        const select = row.getByLabel(tr('family.children.manager.select'), { exact: true });
        await expect(select).toBeFocused();
        for (const key of ['family.children.manager.save', 'family.children.manager.cancel']) {
          await expectButtonFits(row, tr(key));
        }
        await expectNoHorizontalScroll(page);
        await row
          .getByRole('button', { name: tr('family.children.manager.cancel'), exact: true })
          .click();
        await expect(select).toHaveCount(0);
      });

      await test.step('диалог удаления открыт и отменён', async () => {
        await row
          .getByRole('button', { name: tr('family.children.delete.action'), exact: true })
          .click();
        const dialog = page.getByRole('alertdialog', {
          name: tr('family.children.delete.confirmTitle').replace('{{name}}', LONG_CHILD_NAME),
        });
        await expect(dialog).toBeVisible();
        for (const key of ['family.children.delete.confirm', 'family.children.delete.cancel']) {
          await expectButtonFits(dialog, tr(key));
        }
        await expectNoHorizontalScroll(page);
        await dialog
          .getByRole('button', { name: tr('family.children.delete.cancel'), exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
      });

      await expect(childRow(page, LONG_CHILD_NAME, language)).toHaveCount(1);
      expect(writes, 'CH-2…CH-5 не отправлены').toEqual([]);
    });
  }
});
