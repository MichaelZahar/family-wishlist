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
} from './support/app.ts';
import { readSharedFamily, SHARED_ADMIN_STATE } from './support/shared-family.ts';

// T072 · N-UX-01, SC-009: все экраны F1 — `/register`, `/login`, `/invite`, `/reset-password`,
// `/`, `/invitations`, `/settings` — при ширине 360 px без горизонтальной прокрутки.
// Расход лимитов: 0 × E-1, 0 × E-10 (admin — общая семья прогона; приглашение не принимают).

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
