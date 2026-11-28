import type { Page } from '@playwright/test';

import {
  expect,
  expectFamilyPage,
  expectLoginPage,
  fillRegisterForm,
  membersList,
  registerFamily,
  t,
  test,
  uniqueAccount,
  uniqueFamilyName,
  type Account,
} from './support/app.ts';

// T036 · User Story 1 · quickstart.md, шаги 1–2 (AC-1, R-AUTH-10).
// Расход лимитов: 1 × E-1 (короткий пароль отклоняется до запроса), 0 × E-10.

// Страница новой семьи: один участник — создатель с ролью администратора.
async function expectNewFamilyPage(page: Page, account: Account, familyName: string) {
  await expectFamilyPage(page, familyName);

  const members = membersList(page);
  await expect(members).toHaveCount(1);
  await expect(members).toContainText(account.displayName);
  await expect(members).toContainText(t('family.roles.admin'));
  await expect(members).not.toContainText(t('family.roles.member'));

  // Email на странице семьи не показывается (C14, N-PRV-03).
  await expect(page.locator('body')).not.toContainText(account.email);
}

test('AC-1, R-AUTH-10: пароль из 9 символов — отказ с сообщением о длине, аккаунт не создан', async ({
  page,
}) => {
  const account = { ...uniqueAccount('register'), password: 'e2e-pass9' };
  expect(account.password).toHaveLength(9);

  await page.goto('/register');
  await expect(page.getByRole('heading', { level: 1, name: t('register.title') })).toBeVisible();
  await fillRegisterForm(page, account, uniqueFamilyName());
  await page.getByRole('button', { name: t('register.submit') }).click();

  await expect(page.getByRole('alert')).toHaveText(t('register.passwordTooShort'));
  await expect(page).toHaveURL('/register');

  // Сессии нет: защищённая страница отправляет на вход.
  await page.goto('/');
  await expectLoginPage(page);
});

test('AC-1: регистрация открывает «/» с названием семьи и одним администратором; сессия переживает перезагрузку', async ({
  page,
}) => {
  const account = uniqueAccount('register');
  const familyName = uniqueFamilyName();

  await registerFamily(page, account, familyName);
  await expectNewFamilyPage(page, account, familyName);

  // Cookie сессии выставлена через прокси Vite и действует после перезагрузки.
  await page.reload();
  await expectNewFamilyPage(page, account, familyName);
});
