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
} from './support/app.ts';
import { readSharedFamily, SHARED_ADMIN_STATE } from './support/shared-family.ts';

// T073 · N-UX-02: страницы гостя — `/register`, `/login`, `/invite` (действующий и
// недействительный токен), `/reset-password` — и страницы с сессией — `/`, `/invitations`,
// `/settings` — без нарушений WCAG 2.1 AA уровней serious и critical.
// Расход лимитов: 0 × E-1, 0 × E-10 (приглашения создаёт admin общей семьи, их не принимают).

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
    await rows
      .first()
      .getByRole('button', { name: t('invitations.revoke'), exact: true })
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
    await expect(page.getByLabel(t('settings.language'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});
