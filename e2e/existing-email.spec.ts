import {
  expect,
  expectFamilyPage,
  expectLoginPage,
  fillRegisterForm,
  membersList,
  submitLogin,
  t,
  test,
  uniqueAccount,
  uniqueFamilyName,
} from './support/app.ts';
import { readSharedFamily } from './support/shared-family.ts';

// T077 · quickstart.md, шаг 13 (FR-035; spec.md, User Story 1, сценарий 5).
// Занятый email — участник общей семьи прогона, вступивший по приглашению.
// Расход лимитов: 1 × E-1 (отклонённый запрос тоже считается), 0 × E-10; входов участника — 1.

const REGISTER_PATH = '/api/register';

test('FR-035: регистрация с email существующего участника — отказ «email уже занят»; аккаунт и семья не созданы', async ({
  page,
}) => {
  const { admin, member } = readSharedFamily();
  const intruder = uniqueAccount('existing-email');
  const familyName = uniqueFamilyName();

  await page.goto('/register');
  await fillRegisterForm(page, { ...intruder, email: member.email }, familyName);

  const responsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === REGISTER_PATH && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: t('register.submit') }).click();
  expect((await responsePromise).status()).toBe(409);

  await test.step('quickstart, шаг 13: явный отказ, форма остаётся на «/register»', async () => {
    await expect(page.getByRole('alert')).toHaveText(t('errors.emailTaken'));
    await expect(page).toHaveURL('/register');
    await expect(page.getByLabel(t('register.email'), { exact: true })).toHaveValue(member.email);
  });

  await test.step('FR-035: сессия не начата', async () => {
    await page.goto('/');
    await expectLoginPage(page);
  });

  await test.step('FR-035: аккаунт не изменён — прежний пароль открывает прежнюю семью, новой семьи нет', async () => {
    // Пароль из отклонённой регистрации не подошёл бы: вход проверяет исходный пароль участника.
    expect(await submitLogin(page, member.email, member.password)).toBe(200);
    await expectFamilyPage(page, admin.familyName);
    await expect(page.locator('body')).not.toContainText(familyName);
    const own = membersList(page).filter({ hasText: member.displayName });
    await expect(own).toHaveCount(1);
    await expect(own).toContainText(t('family.roles.member'));
    await expect(membersList(page).filter({ hasText: intruder.displayName })).toHaveCount(0);
  });
});
