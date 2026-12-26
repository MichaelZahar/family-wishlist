import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import {
  createInvitation,
  expect,
  expectFamilyPage,
  membersList,
  openSecretLink,
  readSecretLink,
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
  trackChildWrites,
  waitForChildren,
} from './support/children.ts';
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
  createWishesViaApi,
  createWishViaApi,
  deleteWishesViaApi,
  poolItems,
} from './support/wishes.ts';
import {
  addWishesViaApi,
  createSharedWishlistFixture,
  createWishlistFixture,
  createWishlistViaApi,
  deleteWishlistFixture,
  deleteWishlistsViaApi,
  listItems,
  longDescription,
  wishlistWishItems,
  type WishlistFixture,
} from './support/wishlists.ts';

// T073 · N-UX-02: страницы гостя — `/register`, `/login`, `/invite` (действующий и
// недействительный токен), `/reset-password` — и страницы с сессией — `/`, `/invitations`,
// `/settings` — без нарушений WCAG 2.1 AA уровней serious и critical.
// T053 · F2, R-16, SC-011: `/wishes` пустой и с желаниями, `/wishes/new` с ошибками полей,
// `/wishes/:wishId` с диалогом удаления, `/wishes/:wishId/edit`.
// F4 T078 · R-20, SC-011: `/wishlists` пустой и с вишлистами, `/wishlists/new` с ошибкой поля и
// раскрытым «Новое событие», `/wishlists/:id`, `/wishlists/:id/add`, `/wishes/:wishId` с блоком
// «Вишлисты», `/events` пустой и с событиями, `/events/new`, диалоги удаления вишлиста и события.
// F5 T070 · R-24, SC-014: «Открытые мне» пустая и с вишлистом, блок «Доступ» с получателем
// и панелью ссылки, диалоги «Новая ссылка» и «Отозвать ссылку», открытый вишлист с раскрытым
// описанием, `/s` по ссылке и `/s#abc` («ссылка недействительна»).
// Расход лимитов: 0 × E-1, 0 × E-10 (приглашения создаёт admin общей семьи, их не принимают;
// участник с пустым пулом создан в `setup`, его E-10 учтён там); F5 — 1 × G-1, 1 × L-14.

const WCAG_21_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const BLOCKING = new Set(['serious', 'critical']);
// Токен, которого нет в БД: формат допустим, приглашения и ссылки сброса с ним не существует.
const UNKNOWN_TOKEN = 'e2e-unknown-token';

// В отчёт попадают правило, уровень и селекторы узлов; адрес страницы с токеном — нет (C14).
async function expectNoBlockingViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  const blocking = violations
    .filter((violation) => BLOCKING.has(violation.impact ?? ''))
    .map((violation) => ({
      rule: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.map((node) => node.target.join(' ')),
    }));
  expect(blocking).toEqual([]);
}

// F7: «Показать ещё» истории приглашений нажимается, пока кнопка есть.
async function loadAllPages(page: Page) {
  const loadMore = page
    .getByRole('main')
    .getByRole('button', { name: t('invitations.history.loadMore'), exact: true });
  const rows = page.getByRole('main').getByRole('listitem');
  while ((await loadMore.count()) > 0) {
    const before = await rows.count();
    await loadMore.click();
    await expect(async () => {
      expect(await rows.count()).toBeGreaterThan(before);
    }).toPass();
  }
}

test('N-UX-02: «/register» — без нарушений serious и critical, в том числе с ошибками полей', async ({
  page,
}) => {
  await page.goto('/register');
  await expect(page.getByRole('heading', { level: 1, name: t('register.title') })).toBeVisible();
  await expectNoBlockingViolations(page);

  // Пустая форма отклоняется до запроса: E-1 не расходуется.
  await page.getByRole('button', { name: t('register.submit') }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expectNoBlockingViolations(page);
});

test('N-UX-02: «/login» — без нарушений serious и critical', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { level: 1, name: t('login.title') })).toBeVisible();
  await expectNoBlockingViolations(page);
});

// F10 T009: страницы писем. В e2e отправка не настроена (FR-012): ни одного письма не уходит.
// Расход лимитов: 1 × E-14 (10 в час на IP).
test('N-UX-02: «/forgot-password» и «/email-confirm» — без нарушений serious и critical', async ({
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
  await expectNoBlockingViolations(page);

  await page.goto('/email-confirm');
  await expect(page.getByRole('alert')).toHaveText(t('emailConfirm.invalid'));
  await expectNoBlockingViolations(page);

  await page.goto(`/email-confirm#${UNKNOWN_TOKEN}`);
  await page.reload();
  await expect(page.getByRole('button', { name: t('emailConfirm.submit') })).toBeVisible();
  await expectNoBlockingViolations(page);
  await page.getByRole('button', { name: t('emailConfirm.submit') }).click();
  await expect(page.getByRole('alert')).toHaveText(t('emailConfirm.invalid'));
});

test('N-UX-02: «/invite» с действующим токеном — без нарушений serious и critical', async ({
  page,
  openContext,
}) => {
  const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
  await adminPage.goto('/invitations');
  const link = await createInvitation(adminPage);

  await openSecretLink(page, link);
  await expect(page.getByRole('heading', { level: 1, name: t('invite.title') })).toBeVisible();
  await expect(page.getByRole('button', { name: t('invite.submit') })).toBeVisible();
  await expectNoBlockingViolations(page);
});

test('N-UX-02: «/invite» с недействительным токеном — без нарушений serious и critical', async ({
  page,
}) => {
  await page.goto(`/invite#${UNKNOWN_TOKEN}`);
  await expect(page.getByRole('heading', { level: 1, name: t('invite.title') })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(t('errors.invitationInvalid'));
  await expectNoBlockingViolations(page);
});

test('N-UX-02: «/reset-password» — без нарушений serious и critical: форма и отказ без токена', async ({
  page,
}) => {
  // Страница токен при открытии не проверяет: форма показана для любого непустого фрагмента.
  await page.goto(`/reset-password#${UNKNOWN_TOKEN}`);
  await expect(
    page.getByRole('heading', { level: 1, name: t('resetPassword.title') }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: t('resetPassword.submit') })).toBeVisible();
  await expectNoBlockingViolations(page);

  await page.goto('about:blank');
  await page.goto('/reset-password');
  await expect(page.getByRole('alert')).toHaveText(t('errors.resetLinkInvalid'));
  await expectNoBlockingViolations(page);
});

test.describe('admin общей семьи', () => {
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('N-UX-02: «/» — без нарушений serious и critical, в том числе с панелью ссылки сброса', async ({
    page,
  }) => {
    const { admin } = readSharedFamily();
    await page.goto('/');
    await expectFamilyPage(page, admin.familyName);
    await expect(membersList(page).first()).toBeVisible();
    await expectNoBlockingViolations(page);

    // admin выпускает ссылку для своего профиля: чужие сценарии её не используют,
    // сессии она не завершает.
    await membersList(page)
      .filter({ hasText: admin.displayName })
      .getByRole('button', { name: t('family.reset.action') })
      .click();
    await readSecretLink(page, t('family.reset.linkLabel'));
    await expectNoBlockingViolations(page);
  });

  test('N-UX-02: «/invitations» — без нарушений serious и critical: список, панель ссылки, диалог отзыва', async ({
    page,
  }) => {
    await page.goto('/invitations');
    await expect(
      page.getByRole('heading', { level: 1, name: t('invitations.title') }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: t('invitations.create') })).toBeVisible();
    await expectNoBlockingViolations(page);

    await createInvitation(page);
    const rows = page.getByRole('main').getByRole('listitem');
    await expect(rows.first()).toBeVisible();
    await expectNoBlockingViolations(page);

    // Диалог только открывается: в общей семье есть приглашения других сценариев.
    // F7 T043 (P-15): `rows` — история; первая запись может быть чужой и уже использованной
    // (приглашения сценариев, идущих параллельно), поэтому берётся первая кнопка «Отозвать».
    await rows
      .getByRole('button', { name: t('invitations.revoke'), exact: true })
      .first()
      .click();
    const dialog = page.getByRole('alertdialog', { name: t('invitations.revokeConfirm.title') });
    await expect(dialog).toBeVisible();
    await expectNoBlockingViolations(page);
    await dialog.getByRole('button', { name: t('invitations.revokeConfirm.cancel') }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('N-UX-02: «/settings» — без нарушений serious и critical', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: t('settings.title') })).toBeVisible();
    // F10 FR-012: отправка не настроена.
    await expect(page.getByText(t('settings.emails.unavailable'))).toBeVisible();
    await expect(page.getByLabel(t('settings.language'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});

test.describe('F7: admin общей семьи', () => {
  // T057 · N-UX-02, SC-010 (specs/005-admin-panel): `/` с действиями admin в строках участников
  // и формой переименования; открытый диалог удаления участника — затем «Отмена»; `/invitations`
  // с историей; `/settings` с блоком удаления аккаунта. Состояние общей семьи не меняется (P-12):
  // роли, участники и название остаются прежними, E-11, E-12, E-13 не отправляются.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  // Запросы E-11, E-12, E-13 страницы: сценарий их не отправляет (P-12).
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

  test('F7 T057 N-UX-02, SC-010: «/» с действиями admin в строках и формой переименования; диалог удаления участника открыт и отменён — без нарушений serious и critical', async ({
    page,
  }) => {
    const { admin, member } = readSharedFamily();
    const writes = trackFamilyWrites(page);
    await page.goto('/');
    await expectFamilyPage(page, admin.familyName);

    const memberRow = membersList(page).filter({ hasText: member.displayName });
    await expect(
      memberRow.getByRole('button', { name: t('family.actions.makeAdmin'), exact: true }),
    ).toBeVisible();
    await expect(
      memberRow.getByRole('button', { name: t('family.actions.remove'), exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel(t('family.rename.label'), { exact: true })).toHaveValue(
      admin.familyName,
    );
    await expect(
      page.getByRole('button', { name: t('family.rename.save'), exact: true }),
    ).toBeVisible();
    await expectNoBlockingViolations(page);

    await memberRow.getByRole('button', { name: t('family.actions.remove'), exact: true }).click();
    const dialog = page.getByRole('alertdialog', {
      name: t('family.remove.confirmTitle').replace('{{name}}', member.displayName),
    });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(t('family.remove.confirmText'))).toBeVisible();
    await expectNoBlockingViolations(page);
    await dialog.getByRole('button', { name: t('family.remove.cancel'), exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(memberRow).toBeVisible();
    expect(writes).toEqual([]);
  });

  test('F7 T057 N-UX-02, SC-010: «/invitations» с историей — запись «использовано» участника общей семьи, все страницы загружены — без нарушений serious и critical', async ({
    page,
  }) => {
    const { member } = readSharedFamily();
    await page.goto('/invitations');
    await expect(
      page.getByRole('heading', { level: 1, name: t('invitations.title') }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: t('invitations.history.title') }),
    ).toBeVisible();
    // Приглашение, по которому участник общей семьи вступил в `setup`, — запись «использовано».
    // Сценарии прогона выпускают приглашения в общей семье: запись может быть не на первой
    // странице — страницы догружаются до конца.
    const rows = page.getByRole('main').getByRole('listitem');
    await expect(rows.first()).toBeVisible();
    await loadAllPages(page);
    await expect(
      rows
        .filter({ hasText: `${t('invitations.history.usedBy')} ${member.displayName}` })
        .getByText(t('invitations.history.status.used'), { exact: true }),
    ).toBeVisible();
    await expectNoBlockingViolations(page);
  });

  test('F7 T057 N-UX-02, SC-010: «/settings» с блоком удаления аккаунта — без нарушений serious и critical', async ({
    page,
  }) => {
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: t('settings.title') })).toBeVisible();
    const block = page.getByRole('region', { name: t('settings.deleteAccount.title') });
    await expect(block).toBeVisible();
    await expect(block.getByText(t('settings.deleteAccount.text'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});

test.describe('F2: участник общей семьи с пустым пулом', () => {
  // T053. Профиль из `setup`; желаний под ним не создают.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_EMPTY_POOL_STATE });

  test('SC-011, N-UX-02: «/wishes» пустой — без нарушений serious и critical', async ({ page }) => {
    await page.goto('/wishes');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
    ).toBeVisible();
    await expect(page.getByText(t('wishes.pool.empty'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});

test.describe('F2: admin общей семьи', () => {
  // T053. Желание сценария — W-2 из контекста страницы; пул admin делят сценарии.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('SC-011, N-UX-02: «/wishes» с желаниями — без нарушений serious и critical', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    await page.goto('/');
    const wish = await createWishViaApi(page, {
      title: `a11y пул ${suffix}`,
      url: `https://example.test/a11y?run=${suffix}`,
      price: '1500.50',
      currency: 'AED',
    });

    await page.goto('/wishes');
    await expect(
      poolItems(page).getByRole('link', { name: wish.title, exact: true }),
    ).toBeVisible();
    await expectNoBlockingViolations(page);
  });

  test('SC-011, N-UX-02: «/wishes/new» — без нарушений serious и critical, в том числе с ошибками полей', async ({
    page,
  }) => {
    await page.goto('/wishes/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.new.title') }),
    ).toBeVisible();
    await expectNoBlockingViolations(page);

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
    await expectNoBlockingViolations(page);
  });

  test('SC-011, N-UX-02: «/wishes/:wishId» — без нарушений serious и critical, в том числе с диалогом удаления', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    await page.goto('/');
    const wish = await createWishViaApi(page, {
      title: `a11y желание ${suffix}`,
      description: 'Описание желания',
      url: `https://example.test/a11y-view?run=${suffix}`,
      price: '99.90',
      currency: 'EUR',
    });

    await page.goto(`/wishes/${wish.id}`);
    await expect(page.getByRole('heading', { level: 1, name: wish.title })).toBeVisible();
    await expectNoBlockingViolations(page);

    // Диалог только открывается и закрывается отменой.
    await page
      .getByRole('main')
      .getByRole('button', { name: t('wishes.view.delete'), exact: true })
      .click();
    const dialog = page.getByRole('alertdialog', { name: t('wishes.delete.confirmTitle') });
    await expect(dialog).toBeVisible();
    await expectNoBlockingViolations(page);
    await dialog.getByRole('button', { name: t('wishes.delete.cancel'), exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('SC-011, N-UX-02: «/wishes/:wishId/edit» — без нарушений serious и critical', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    await page.goto('/');
    const wish = await createWishViaApi(page, {
      title: `a11y изменение ${suffix}`,
      description: 'Описание желания',
      url: `https://example.test/a11y-edit?run=${suffix}`,
      price: '10',
      currency: 'USD',
    });

    await page.goto(`/wishes/${wish.id}/edit`);
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.edit.title') }),
    ).toBeVisible();
    await expect(page.getByLabel(t('wishes.form.title'), { exact: true })).toHaveValue(wish.title);
    await expectNoBlockingViolations(page);
  });
});

test.describe('F3: admin общей семьи', () => {
  // T074 · SC-012, N-UX-02: состояния разбора ссылки на `/wishes/new`, пул с картинками
  // и заглушками, `/wishes/:wishId` с картинкой. Ответы W-6 — `page.route` (`mockParse`) по
  // контракту `LinkParseResult`, до API запрос не доходит; картинки
  // `https://images.example.test/…` — из файла (`routeLinkImages`).
  // T095 · FR-049: `/wishlists/:wishlistId` с картинкой и заглушкой.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6.
  test.use({ storageState: SHARED_ADMIN_STATE });

  // Картинки `routeLinkImages` — PNG 1 × 1: `naturalWidth` 1 — картинка загружена.
  const formImage = (page: Page) =>
    page.getByRole('main').getByRole('figure', { name: t('wishes.form.image') });

  test('SC-012, N-UX-02: «/wishes/new» — без нарушений serious и critical: индикатор разбора, миниатюра с кнопкой «Убрать картинку», сообщение о сбое', async ({
    page,
  }) => {
    const run = uniqueSuffix();
    const images = await routeLinkImages(page.context());
    const parse = await mockParse(page);
    await page.goto('/wishes/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.new.title') }),
    ).toBeVisible();

    // Индикатор: ответ W-6 задержан до проверки.
    await urlField(page).fill(`https://shop.example.test/a11y-parse?run=${run}`);
    await urlField(page).blur();
    await expect(parseStatus(page)).toHaveText(t('wishes.form.parsing'));
    expect(parse.count).toBe(1);
    await expectNoBlockingViolations(page);

    // Миниатюра с кнопкой «Убрать картинку».
    parse.respond({
      status: 'success',
      title: `a11y разбор ${run}`,
      price: '34990',
      currency: 'RUB',
      imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/a11y-form-${run}.png`,
      store: 'Shop',
    });
    await expect(formImage(page).locator('img')).toHaveJSProperty('naturalWidth', 1);
    expect(images.count(`/a11y-form-${run}.png`)).toBe(1);
    await expect(
      formImage(page).getByRole('button', { name: t('wishes.form.removeImage'), exact: true }),
    ).toBeVisible();
    await expect(parseStatus(page)).toHaveText('');
    await expectNoBlockingViolations(page);

    // Сообщение о сбое: новая ссылка.
    parse.respond({ status: 'failed' });
    await urlField(page).fill(`https://shop.example.test/a11y-failed?run=${run}`);
    await urlField(page).blur();
    await expect(parseStatus(page)).toHaveText(t('wishes.form.parseFailed'));
    await expect(formImage(page)).toHaveCount(0);
    expect(parse.count).toBe(2);
    await expectNoBlockingViolations(page);
  });

  test('SC-012, N-UX-02: «/wishes/:wishId» с картинкой — без нарушений serious и critical', async ({
    page,
  }) => {
    const run = uniqueSuffix();
    const images = await routeLinkImages(page.context());
    await page.goto('/');
    const wish = await createWishViaApi(page, {
      title: `a11y желание с картинкой ${run}`,
      url: `https://shop.example.test/a11y-view?run=${run}`,
      imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/a11y-view-${run}.png`,
      store: 'Shop',
      parseStatus: 'success',
      price: '99.90',
      currency: 'EUR',
    });

    await page.goto(`/wishes/${wish.id}`);
    await expect(page.getByRole('heading', { level: 1, name: wish.title })).toBeVisible();
    await expect(page.getByRole('main').locator('img.wish-image')).toHaveJSProperty(
      'naturalWidth',
      1,
    );
    expect(images.count(`/a11y-view-${run}.png`)).toBe(1);
    await expect(page.getByRole('main')).toContainText(t('wishes.view.store'));
    await expectNoBlockingViolations(page);
  });

  test('F3 T095 FR-049, N-UX-02: «/wishlists/:wishlistId» с картинкой и заглушкой — без нарушений serious и critical', async ({
    page,
  }) => {
    // Вишлист и желания сценария — L-2, L-7, W-2; удаляются в конце (пул admin делят сценарии).
    const run = uniqueSuffix();
    const images = await routeLinkImages(page.context());
    await page.goto('/');
    // Данные создаются внутри `try`: уборка — при сбое на любом шаге, в том числе на L-2.
    const wishIds: string[] = [];
    const wishlistIds: string[] = [];
    try {
      const withImage = await createWishViaApi(page, {
        title: `a11y вишлист картинка ${run}`,
        url: `https://shop.example.test/a11y-wishlist-1?run=${run}`,
        imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/a11y-wishlist-${run}.png`,
        store: 'Shop',
        parseStatus: 'success',
        price: '1500',
        currency: 'RUB',
      });
      wishIds.push(withImage.id);
      const withoutImage = await createWishViaApi(page, {
        title: `a11y вишлист без картинки ${run}`,
      });
      wishIds.push(withoutImage.id);
      const wishlist = await createWishlistViaApi(page, `a11y вишлист F3 ${run}`);
      wishlistIds.push(wishlist.id);

      await addWishesViaApi(page, wishlist.id, [withImage.id, withoutImage.id]);
      await page.goto(`/wishlists/${wishlist.id}`);
      await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
      const row = (title: string) =>
        listItems(page).filter({ has: page.getByRole('link', { name: title, exact: true }) });
      await expect(row(withImage.title).locator('img')).toHaveJSProperty('naturalWidth', 1);
      // Проверка a11y, не ленивой загрузки: картинка запрошена хотя бы раз.
      expect(images.count(`/a11y-wishlist-${run}.png`)).toBeGreaterThanOrEqual(1);
      await expect(row(withoutImage.title).locator('.wish-image-placeholder')).toHaveCount(1);
      await expectNoBlockingViolations(page);
    } finally {
      await deleteWishlistsViaApi(page, wishlistIds);
      await deleteWishesViaApi(page, wishIds);
    }
  });
});

test.describe('F3: пул владельца вишлистов F5', () => {
  // T074 · SC-012, N-UX-02: пул с картинками и заглушками. От `accessOwner`, не admin: сценарий
  // меняет первую страницу пула, а `wishes.spec.ts` US2 проверяет `first()` пула admin общей
  // семьи в другом воркере. Позицию, первую строку и пустоту пула `accessOwner` сценарии не
  // проверяют. Желания сценария удаляются в `finally`. Картинки — `routeLinkImages`.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('SC-012, N-UX-02: «/wishes» с картинками и заглушками — без нарушений serious и critical', async ({
    page,
  }) => {
    const run = uniqueSuffix();
    await routeLinkImages(page.context());
    // Картинка, которая не загрузилась, — заглушка (FR-019).
    await page.route(`${LINK_PAGE_IMAGE_ORIGIN}/a11y-broken-*`, (route) => route.abort());
    await page.goto('/');
    const created = await createWishesViaApi(page, [
      {
        title: `a11y картинка ${run}`,
        url: `https://shop.example.test/a11y-pool-1?run=${run}`,
        imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/a11y-pool-${run}.png`,
        store: 'Shop',
        parseStatus: 'success',
        price: '1500',
        currency: 'RUB',
      },
      {
        title: `a11y без картинки ${run}`,
        url: `https://shop.example.test/a11y-pool-2?run=${run}`,
      },
      {
        title: `a11y сбой картинки ${run}`,
        url: `https://shop.example.test/a11y-pool-3?run=${run}`,
        imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/a11y-broken-${run}.png`,
        store: 'Shop',
        parseStatus: 'partial',
      },
    ]);
    try {
      const [withImage, withoutImage, broken] = created;
      if (!withImage || !withoutImage || !broken) throw new Error('W-2 не вернул желания');

      await page.goto('/wishes');
      const row = (title: string) =>
        poolItems(page).filter({ has: page.getByRole('link', { name: title, exact: true }) });
      await expect(row(withImage.title).locator('img')).toHaveJSProperty('naturalWidth', 1);
      await expect(row(withoutImage.title).locator('.wish-image-placeholder')).toHaveCount(1);
      await expect(row(broken.title).locator('.wish-image-placeholder')).toHaveCount(1);
      await expect(row(broken.title).locator('img')).toHaveCount(0);
      await expectNoBlockingViolations(page);
    } finally {
      await deleteWishesViaApi(
        page,
        created.map((wish) => wish.id),
      );
    }
  });
});

test.describe('F4: участник общей семьи с пустым пулом', () => {
  // T078. Профиль из `setup`: вишлистов и событий у него нет, сценарии их не создают.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_EMPTY_POOL_STATE });

  test('SC-011, N-UX-02: «/wishlists» и «/events» пустые — без нарушений serious и critical', async ({
    page,
  }) => {
    await page.goto('/wishlists');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishlists.list.title') }),
    ).toBeVisible();
    await expect(page.getByText(t('wishlists.list.empty'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);

    await page.goto('/events');
    await expect(
      page.getByRole('heading', { level: 1, name: t('events.list.title') }),
    ).toBeVisible();
    await expect(page.getByText(t('events.list.empty'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});

test.describe('F4: admin общей семьи', () => {
  // T078. Желание, событие и вишлист сценария — W-2, EV-2, L-2, L-7; удаляются в конце (R-1
  // ревью: пул admin делят сценарии). Проверки не опираются на первую страницу пула.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('SC-011, N-UX-02: вишлисты, вишлист, пул для выбора, желание с блоком «Вишлисты», события и диалоги удаления — без нарушений serious и critical', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    await page.goto('/');
    let fixture: Partial<WishlistFixture> = {};

    try {
      fixture = await createWishlistFixture(page, {
        wish: { title: `a11y в вишлисте ${suffix}`, price: '99.90', currency: 'EUR' },
        event: `a11y событие ${suffix}`,
        wishlist: `a11y вишлист ${suffix}`,
      });
      const { wish, event, wishlist } = fixture as WishlistFixture;

      await test.step('«/wishlists» с вишлистами', async () => {
        await page.goto('/wishlists');
        await expect(
          listItems(page).getByRole('link', { name: wishlist.title, exact: true }),
        ).toBeVisible();
        await expectNoBlockingViolations(page);
      });

      await test.step('«/wishlists/:id» с событием и желанием; диалог удаления', async () => {
        await page.goto(`/wishlists/${wishlist.id}`);
        await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
        await expect(page.getByRole('main')).toContainText(event.title);
        await expect(
          listItems(page).getByRole('link', { name: wish.title, exact: true }),
        ).toBeVisible();
        await expectNoBlockingViolations(page);

        await page
          .getByRole('main')
          .getByRole('button', { name: t('wishlists.view.delete'), exact: true })
          .click();
        const dialog = page.getByRole('alertdialog', { name: t('wishlists.delete.confirmTitle') });
        await expect(dialog).toBeVisible();
        await expectNoBlockingViolations(page);
        await dialog
          .getByRole('button', { name: t('wishlists.delete.cancel'), exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
      });

      await test.step('«/wishlists/:id/add»', async () => {
        await page.goto(`/wishlists/${wishlist.id}/add`);
        await expect(
          page.getByRole('heading', { level: 1, name: t('wishlists.add.title') }),
        ).toBeVisible();
        await expect(page.getByRole('main').getByRole('checkbox').first()).toBeVisible();
        await expectNoBlockingViolations(page);
      });

      await test.step('«/wishes/:wishId» с блоком «Вишлисты»', async () => {
        await page.goto(`/wishes/${wish.id}`);
        await expect(page.getByRole('heading', { level: 1, name: wish.title })).toBeVisible();
        await expect(
          page.getByRole('main').getByRole('checkbox', { name: wishlist.title, exact: true }),
        ).toBeChecked();
        await expectNoBlockingViolations(page);
      });

      await test.step('«/events» с событиями; диалог удаления', async () => {
        await page.goto('/events');
        const item = listItems(page).filter({ hasText: event.title });
        await expect(item).toHaveCount(1);
        await expectNoBlockingViolations(page);

        await item.getByRole('button', { name: t('events.list.delete'), exact: true }).click();
        const dialog = page.getByRole('alertdialog', { name: t('events.delete.confirmTitle') });
        await expect(dialog).toBeVisible();
        await expectNoBlockingViolations(page);
        await dialog.getByRole('button', { name: t('events.delete.cancel'), exact: true }).click();
        await expect(dialog).toHaveCount(0);
      });
    } finally {
      await deleteWishlistFixture(page, fixture);
    }
  });

  test('SC-011, N-UX-02: «/wishlists/new» с ошибкой поля и раскрытым «Новое событие», «/events/new» — без нарушений serious и critical', async ({
    page,
  }) => {
    await page.goto('/wishlists/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishlists.new.title') }),
    ).toBeVisible();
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
    await expectNoBlockingViolations(page);

    await page.goto('/events/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('events.new.title') }),
    ).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});

// F5 (specs/006-wishlist-access): G-1 гостевой страницы `/s` — токен только в заголовке.
const PUBLIC_WISHLIST_PATH = '/api/public/wishlist';

test.describe('F5: участник общей семьи с пустым «Открытые мне»', () => {
  // T070 · R-24, SC-014. Профиль из `setup`: сценарии F5 ему вишлисты не открывают (R-20).
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × G-1, 0 × L-14.
  test.use({ storageState: SHARED_EMPTY_POOL_STATE });

  test('SC-014, N-UX-02: «/shared» пустая — без нарушений serious и critical', async ({ page }) => {
    await page.goto('/shared');
    await expect(
      page.getByRole('heading', { level: 1, name: t('shared.list.title') }),
    ).toBeVisible();
    await expect(page.getByText(t('shared.list.empty'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});

test.describe('F5: владелец вишлистов, получатель и гость', () => {
  // T070 · R-24, SC-014, N-UX-02. Вишлист `accessOwner` с событием и желанием со всеми полями
  // и описанием из 2000 символов — W-2, EV-2, L-2, L-7; открыт `parseMember2` через L-12.
  // Получатель — `parseMember2`, а не `parseMember1`: `access.spec.ts` US4 проверяет место
  // вишлиста первым на «Открытые мне» `parseMember1`, а этот файл идёт в другом воркере
  // параллельно (R-20). Ссылка — через UI блока «Доступ» (L-14); диалоги «Новая ссылка»
  // и «Отозвать ссылку» закрываются отменой. Гость — `openContext` без `storageState`.
  // Данные удаляются в `finally` (L-5).
  // Расход лимитов: 0 × E-1, 0 × E-10, 1 × G-1 (гость по ссылке; `/s#abc` G-1 не запрашивает — U2),
  // 1 × L-14 у `accessOwner`.
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('SC-014, N-UX-02: блок «Доступ» с получателем и панелью ссылки, диалоги «Новая ссылка» и «Отозвать ссылку», «Открытые мне» с вишлистом, открытый вишлист с раскрытым описанием, «/s» и «ссылка недействительна» — без нарушений serious и critical', async ({
    page,
    openContext,
  }) => {
    const { parseMember2 } = readSharedFamily();
    const run = uniqueSuffix();
    await routeLinkImages(page.context());
    await page.goto('/');
    let fixture: Partial<WishlistFixture> = {};
    let publicRequests = 0;

    try {
      fixture = await createSharedWishlistFixture(
        page,
        {
          wish: {
            title: `a11y открытое желание ${run}`,
            description: longDescription(run),
            url: `https://shop.example.test/a11y-shared?run=${run}`,
            price: '1500.50',
            currency: 'EUR',
            imageUrl: `${LINK_PAGE_IMAGE_ORIGIN}/a11y-shared-${run}.png`,
            store: 'Shop',
            parseStatus: 'success',
          },
          event: `a11y событие F5 ${run}`,
          wishlist: `a11y открытый вишлист ${run}`,
        },
        parseMember2.displayName,
      );
      const { wish, wishlist } = fixture as WishlistFixture;
      const access = page.getByRole('region', { name: t('wishlists.access.title') });
      const linkButton = (key: string) =>
        access.getByRole('button', { name: t(`wishlists.access.link.${key}`), exact: true });
      let link: SecretLink = { url: '' };

      await test.step('блок «Доступ» с получателем и панелью ссылки', async () => {
        await page.goto(`/wishlists/${wishlist.id}`);
        await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
        await expect(
          access.getByRole('listitem').filter({
            has: page.getByRole('button', { name: t('wishlists.access.revoke'), exact: true }),
            hasText: parseMember2.displayName,
          }),
        ).toHaveCount(1);
        await linkButton('issue').click();
        link = await readSecretLink(page, t('wishlists.access.link.panelLink'));
        await expect(linkButton('reissue')).toBeVisible();
        await expectNoBlockingViolations(page);
        await linkButton('close').click();
        await expect(
          page.getByLabel(t('wishlists.access.link.panelLink'), { exact: true }),
        ).toHaveCount(0);
      });

      await test.step('диалоги «Новая ссылка» и «Отозвать ссылку» — закрываются отменой', async () => {
        for (const [open, title, cancel] of [
          ['reissue', 'reissueConfirmTitle', 'reissueCancel'],
          ['revoke', 'revokeConfirmTitle', 'revokeCancel'],
        ] as const) {
          await linkButton(open).click();
          const dialog = page.getByRole('alertdialog', {
            name: t(`wishlists.access.link.${title}`),
          });
          await expect(dialog).toBeVisible();
          await expectNoBlockingViolations(page);
          await dialog
            .getByRole('button', { name: t(`wishlists.access.link.${cancel}`), exact: true })
            .click();
          await expect(dialog).toHaveCount(0);
        }
        await expect(
          access.getByText(t('wishlists.access.link.active'), { exact: true }),
        ).toBeVisible();
      });

      await test.step('«Открытые мне» с вишлистом; открытый вишлист с раскрытым описанием', async () => {
        const recipientContext = await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE });
        await routeLinkImages(recipientContext);
        const recipientPage = await recipientContext.newPage();
        await recipientPage.goto('/shared');
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: t('shared.list.title') }),
        ).toBeVisible();
        await expect(
          listItems(recipientPage).getByRole('link', { name: wishlist.title, exact: true }),
        ).toBeVisible();
        await expectNoBlockingViolations(recipientPage);

        await recipientPage.goto(`/shared/${wishlist.id}`);
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: wishlist.title }),
        ).toBeVisible();
        await expandDescription(recipientPage, wish.title);
        await expectNoBlockingViolations(recipientPage);
      });

      await test.step('«/s» по ссылке с раскрытым описанием; «/s#abc» — «ссылка недействительна»', async () => {
        const guestContext = await openContext();
        await routeLinkImages(guestContext);
        const guestPage = await guestContext.newPage();
        guestPage.on('request', (request) => {
          if (new URL(request.url()).pathname === PUBLIC_WISHLIST_PATH) publicRequests += 1;
        });
        await openSecretLink(guestPage, link);
        await expect(
          guestPage.getByRole('heading', { level: 1, name: wishlist.title }),
        ).toBeVisible();
        await expandDescription(guestPage, wish.title);
        await expectNoBlockingViolations(guestPage);

        await openSecretLink(guestPage, { url: `${new URL(link.url).origin}/s#abc` });
        await expect(
          guestPage.getByRole('heading', { level: 1, name: t('guest.invalid.title') }),
        ).toBeVisible();
        await expect(guestPage.getByRole('main')).toContainText(t('guest.invalid.text'));
        await expectNoBlockingViolations(guestPage);
        await guestPage.waitForLoadState('networkidle');
      });

      expect(publicRequests, 'R-20: запросов G-1 за сценарий T070').toBeLessThanOrEqual(1);
    } finally {
      await deleteWishlistFixture(page, fixture);
    }
  });
});

// F8 T069 · R-17, SC-012, N-UX-02 (specs/007-child-profiles): переключатель профиля, пул
// и вишлист постоянного детского профиля `accessOwnerChild` с меткой, клавиатурный выбор профиля.
// От `accessOwner` (R-14): `member` и admin общей семьи детьми не управляют. Пул и вишлисты
// ребёнка по позиции никто не проверяет: желание и вишлист сценария ищутся по названию
// с `uniqueSuffix` и удаляются в `finally` (W-5, L-5 с `X-Profile-Id`). Имя `accessOwner`
// не проверяется: `access.spec.ts` US6 временно меняет его в другом воркере.
// Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1.
test.describe('F8: управляющий постоянного детского профиля', () => {
  test.use({ storageState: SHARED_ACCESS_OWNER_STATE });

  test('F8 T069 SC-012, N-UX-02: шапка с переключателем, пул и вишлист постоянного ребёнка accessOwner с меткой — без нарушений serious и critical', async ({
    page,
  }) => {
    const { accessOwnerChild: child } = readSharedFamily();
    const scope = { profileId: child.id };
    const run = uniqueSuffix();
    await page.goto('/');
    const wish = await createWishViaApi(page, { title: `a11y желание ребёнка ${run}` }, scope);
    let wishlistId: string | undefined;
    try {
      const wishlist = await createWishlistViaApi(
        page,
        `a11y вишлист ребёнка ${run}`,
        undefined,
        scope,
      );
      wishlistId = wishlist.id;
      await addWishesViaApi(page, wishlist.id, [wish.id], scope);

      const children = waitForChildren(page);
      await page.goto(profilePath(child.id, 'wishes'));
      expect((await children).status(), 'ответ CH-1').toBe(200);
      await expect(
        page.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
      ).toBeVisible();
      await expect(profileSwitcher(page)).toHaveValue(child.id);
      await expect(profileLabel(page, child.displayName)).toBeVisible();
      await expect(
        poolItems(page).getByRole('link', { name: wish.title, exact: true }),
      ).toBeVisible();
      await expectNoBlockingViolations(page);

      await page.goto(profilePath(child.id, `wishlists/${wishlist.id}`));
      await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
      await expect(profileSwitcher(page)).toHaveValue(child.id);
      await expect(profileLabel(page, child.displayName)).toBeVisible();
      await expect(wishlistWishItems(page).filter({ hasText: wish.title })).toHaveCount(1);
      await expectNoBlockingViolations(page);
    } finally {
      if (wishlistId !== undefined) await deleteWishlistsViaApi(page, [wishlistId], scope);
      await deleteWishesViaApi(page, [wish.id], scope);
    }
  });

  test('F8 T069 SC-012, N-UX-02 (R-17): переключатель достижим `Tab`, ребёнок выбирается стрелкой и `Enter`; после смены фокус на заголовке страницы', async ({
    page,
  }) => {
    const { accessOwnerChild: child } = readSharedFamily();
    const children = waitForChildren(page);
    await page.goto('/wishes');
    expect((await children).status(), 'ответ CH-1').toBe(200);
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
    ).toBeVisible();
    const select = profileSwitcher(page);
    await expect(select).toBeVisible();
    const ownId = await select.inputValue();
    expect(ownId, 'выбран свой профиль').not.toBe(child.id);

    // Порядок `Tab` — от начала документа; переключатель — в шапке, до `main`.
    await page.locator('body').focus();
    let reached = false;
    for (let step = 0; step < 30 && !reached; step += 1) {
      await page.keyboard.press('Tab');
      reached = await select.evaluate((element) => {
        const scope = globalThis as unknown as { document: { activeElement: unknown } };
        return scope.document.activeElement === element;
      });
    }
    expect(reached, 'переключатель достижим `Tab`').toBe(true);

    // Постоянный ребёнок создан в `setup` первым у `accessOwner`: следующий после своего
    // профиля вариант в порядке CH-1 (`created_at`).
    if (process.platform === 'darwin') {
      // Chromium на macOS открывает по стрелке нативное меню `<select>`, клавиши Playwright
      // до него не доходят. Стрелки и `Enter` проверяются в CI (Linux); здесь — тот же выбор
      // из сфокусированного переключателя и фокус после смены профиля.
      test.info().annotations.push({
        type: 'platform',
        description: 'macOS: выбор стрелками не эмулируется, проверяется в CI (Linux)',
      });
      await select.selectOption(child.id);
    } else {
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
    }
    await expect(page).toHaveURL(new RegExp(`${profilePath(child.id, 'wishes')}$`));
    await expect(select).toHaveValue(child.id);
    const heading = page.getByRole('heading', { level: 1, name: t('wishes.pool.title') });
    await expect(heading).toBeFocused();
    await expect(profileLabel(page, child.displayName)).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});

// F8 T069 · R-17, SC-012, N-UX-02: страница семьи с блоком «Детские профили» у admin, диалог
// удаления постоянного ребёнка открыт и отменён: CH-5 не отправлен, строка на месте. Строка
// ищется по точному имени: блок содержит временных детей `children.spec.ts` (R-14).
// Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1.
test.describe('F8: admin общей семьи', () => {
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('F8 T069 SC-012, N-UX-02: «/» с блоком «Детские профили»; диалог удаления ребёнка открыт и отменён, состояние не меняется — без нарушений serious и critical', async ({
    page,
  }) => {
    const { admin, accessOwnerChild: child } = readSharedFamily();
    const writes = trackChildWrites(page);
    const children = waitForChildren(page);
    await page.goto('/');
    expect((await children).status(), 'ответ CH-1').toBe(200);
    await expectFamilyPage(page, admin.familyName);
    const row = childRow(page, child.displayName);
    await expect(row).toHaveCount(1);
    await expect(
      childrenBlock(page).getByRole('button', { name: t('family.children.create.submit') }),
    ).toBeVisible();
    await expectNoBlockingViolations(page);

    const remove = row.getByRole('button', {
      name: t('family.children.delete.action'),
      exact: true,
    });
    await remove.click();
    const dialog = page.getByRole('alertdialog', {
      name: t('family.children.delete.confirmTitle').replace('{{name}}', child.displayName),
    });
    await expect(dialog).toBeVisible();
    await expectNoBlockingViolations(page);
    await dialog
      .getByRole('button', { name: t('family.children.delete.cancel'), exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(remove).toBeFocused();
    await expect(childRow(page, child.displayName)).toHaveCount(1);
    expect(writes, 'CH-2…CH-5 не отправлены').toEqual([]);
  });
});

// Раскрывает описание желания `title` на открытом вишлисте получателя или гостя (FR-011).
async function expandDescription(page: Page, title: string) {
  const row = listItems(page).filter({ hasText: title });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: t('shared.wish.showDescription'), exact: true }).click();
  await expect(
    row.getByRole('button', { name: t('shared.wish.hideDescription'), exact: true }),
  ).toHaveAttribute('aria-expanded', 'true');
}
