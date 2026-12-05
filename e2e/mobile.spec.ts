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
import { createWishViaApi, poolItems, type WishRequest } from './support/wishes.ts';

// T072 · N-UX-01, SC-009: все экраны F1 — `/register`, `/login`, `/invite`, `/reset-password`,
// `/`, `/invitations`, `/settings` — при ширине 360 px без горизонтальной прокрутки.
// T054 · F2, SC-010: `/wishes` пустой и с желаниями, `/wishes/new` с ошибками полей,
// `/wishes/:wishId` с диалогом удаления, `/wishes/:wishId/edit`.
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
    await rows
      .first()
      .getByRole('button', { name: t('invitations.revoke'), exact: true })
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
