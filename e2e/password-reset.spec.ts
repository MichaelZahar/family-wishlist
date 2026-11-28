import type { Page } from '@playwright/test';

import {
  describeSecretLink,
  expect,
  expectFamilyPage,
  expectLoginPage,
  inviteMember,
  membersList,
  openSecretLink,
  readSecretLink,
  submitLogin,
  t,
  test,
  uniqueAccount,
  uniqueSuffix,
  watchTokenInRequestUrls,
} from './support/app.ts';
import { readSharedFamily, SHARED_ADMIN_STATE } from './support/shared-family.ts';

// T064 · User Story 4 · quickstart.md, шаги 10–11 (AC-8, R-AUTH-08, FR-021, FR-022, FR-025).
// admin — общая семья прогона (сессия из `storageState`); участник — новый, по приглашению.
// Расход лимитов: 0 × E-1, 1 × E-10; входов по email участника — 3 (лимит 5 в минуту).

const HOUR_MS = 60 * 60 * 1000;

test.use({ storageState: SHARED_ADMIN_STATE });

async function submitNewPassword(page: Page, password: string) {
  await expect(
    page.getByRole('heading', { level: 1, name: t('resetPassword.title') }),
  ).toBeVisible();
  await page.getByLabel(t('resetPassword.newPassword'), { exact: true }).fill(password);
  await page.getByRole('button', { name: t('resetPassword.submit') }).click();
}

test('AC-8: admin выпускает ссылку сброса; участник задаёт новый пароль — старый не входит, новый входит, прежняя сессия завершена, ссылка одноразовая', async ({
  page,
  baseURL,
  openContext,
}) => {
  const { admin } = readSharedFamily();
  const member = uniqueAccount('reset-member');
  const newPassword = `e2e-new-pass-${uniqueSuffix()}`;

  // Окно Б: участник с действующей сессией.
  const memberPage = await inviteMember(page, openContext, member, admin.familyName);

  const link =
    await test.step('quickstart, шаг 10 (FR-021): admin на «/» выпускает ссылку сброса для участника; срок — 24 ч', async () => {
      await page.goto('/');
      await expectFamilyPage(page, admin.familyName);
      const row = membersList(page).filter({ hasText: member.displayName });
      await expect(row).toHaveCount(1);
      await row.getByRole('button', { name: t('family.reset.action') }).click();

      // Заголовок панели называет участника: ключ `family.reset.title` с именем.
      await expect(
        page.getByRole('heading', {
          level: 2,
          name: t('family.reset.title').replace('{{name}}', member.displayName),
        }),
      ).toBeVisible();

      const issued = await readSecretLink(page, t('family.reset.linkLabel'));
      // ADR-007: токен — во фрагменте, не в query.
      expect(describeSecretLink(issued, baseURL)).toEqual({
        sameOrigin: true,
        pathname: '/reset-password',
        hasQuery: false,
        hasTokenInFragment: true,
      });

      const expiresAt = page
        .getByRole('main')
        .getByText(t('family.reset.expiresAt'))
        .getByRole('time');
      const remaining = Date.parse((await expiresAt.getAttribute('datetime')) ?? '') - Date.now();
      expect(remaining).toBeGreaterThan(24 * HOUR_MS - 5 * 60 * 1000);
      expect(remaining).toBeLessThanOrEqual(24 * HOUR_MS + 5 * 60 * 1000);

      return issued;
    });

  // Сброс — в отдельном контексте без сессии: «другое устройство» участника.
  const resetPage = await (await openContext()).newPage();
  const tokenLeaks = watchTokenInRequestUrls(resetPage, link);

  await test.step('quickstart, шаг 11 (FR-022): участник открывает ссылку и задаёт новый пароль', async () => {
    await openSecretLink(resetPage, link);
    await submitNewPassword(resetPage, newPassword);
    await expect(resetPage.getByRole('status')).toHaveText(t('resetPassword.success'));
    // ADR-007: токен ушёл только в теле `POST`.
    expect(tokenLeaks()).toBe(0);
  });

  await test.step('AC-8, R-AUTH-08: прежняя сессия участника завершена', async () => {
    await memberPage.reload();
    await expectLoginPage(memberPage);
    await memberPage.goto('/');
    await expectLoginPage(memberPage);
  });

  await test.step('AC-8: старый пароль не входит, новый входит', async () => {
    await resetPage.getByRole('link', { name: t('resetPassword.loginLink') }).click();
    await expectLoginPage(resetPage);

    expect(await submitLogin(resetPage, member.email, member.password)).toBe(401);
    await expect(resetPage.getByRole('alert')).toHaveText(t('errors.invalidCredentials'));
    await expect(resetPage).toHaveURL('/login');

    expect(await submitLogin(resetPage, member.email, newPassword)).toBe(200);
    await expectFamilyPage(resetPage, admin.familyName);
    await expect(membersList(resetPage).filter({ hasText: member.displayName })).toContainText(
      t('family.roles.member'),
    );
  });

  await test.step('quickstart, шаг 11 (FR-025): ссылка повторно не работает, пароль не меняется', async () => {
    const reusePage = await (await openContext()).newPage();
    await openSecretLink(reusePage, link);
    await submitNewPassword(reusePage, `e2e-reuse-pass-${uniqueSuffix()}`);
    await expect(reusePage.getByRole('alert')).toHaveText(t('errors.resetLinkInvalid'));
    await expect(reusePage.getByRole('button', { name: t('resetPassword.submit') })).toHaveCount(0);

    // Пароль прежний: тот, что задан по ссылке в первый раз.
    await reusePage.goto('/login');
    expect(await submitLogin(reusePage, member.email, newPassword)).toBe(200);
    await expectFamilyPage(reusePage, admin.familyName);
  });

  await test.step('FR-022: сессия администратора не затронута', async () => {
    await page.reload();
    await expectFamilyPage(page, admin.familyName);
  });
});
