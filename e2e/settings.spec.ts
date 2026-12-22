import {
  expect,
  expectAccountDeletionProcedure,
  expectFamilyPage,
  expectLoginPage,
  inviteMember,
  submitLogin,
  t,
  test,
  uniqueAccount,
} from './support/app.ts';
import { translate } from './support/i18n.ts';
import { readSharedFamily, SHARED_ADMIN_STATE } from './support/shared-family.ts';

// T070 · User Story 5 · quickstart.md, шаг 12 (AC-10, R-AUTH-09, FR-028, FR-029).
// Язык меняет новый участник общей семьи: язык администратора общей сессии не трогается.
// F7 T054 (specs/005-admin-panel, AC-20, FR-031): участник сценария и admin общей семьи видят
// на «/settings» процедуру удаления аккаунта; действия самоудаления нет. Состояние общей семьи
// не меняется (P-12).
// Расход лимитов: 0 × E-1, 1 × E-10; входов по email участника — 1.

const en = (key: string) => translate('en', key);

test.use({ storageState: SHARED_ADMIN_STATE });

test('AC-10, F7 AC-20: язык `en` применяется сразу и сохраняется после выхода и входа в новом контексте; удаление аккаунта — по запросу к admin', async ({
  page,
  openContext,
}) => {
  const { admin } = readSharedFamily();
  const member = uniqueAccount('settings-member');

  // Окно Б: браузер русский, профиль создан с языком `ru`.
  const memberPage = await inviteMember(page, openContext, member, admin.familyName);
  await expect(memberPage.locator('html')).toHaveAttribute('lang', 'ru');

  await test.step('F7 AC-20 (FR-031): участник на «/settings» видит процедуру удаления аккаунта; кнопки удаления нет', async () => {
    await memberPage.goto('/settings');
    await expectAccountDeletionProcedure(memberPage);
  });

  await test.step('quickstart, шаг 12 (FR-028): «/settings» → язык `en` — интерфейс сразу на английском', async () => {
    await memberPage
      .getByRole('navigation', { name: t('nav.label') })
      .getByRole('link', { name: t('nav.settings') })
      .click();
    await expect(memberPage).toHaveURL('/settings');
    await expect(
      memberPage.getByRole('heading', { level: 1, name: t('settings.title') }),
    ).toBeVisible();

    const saved = memberPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/me' && response.request().method() === 'PATCH',
    );
    await memberPage.getByLabel(t('settings.language'), { exact: true }).selectOption('en');
    expect((await saved).status()).toBe(200);

    await expect(
      memberPage.getByRole('heading', { level: 1, name: en('settings.title') }),
    ).toBeVisible();
    await expect(memberPage.locator('html')).toHaveAttribute('lang', 'en');
    const language = memberPage.getByLabel(en('settings.language'), { exact: true });
    await expect(language).toHaveValue('en');
    await expect(language).toBeEnabled();
    await expect(
      memberPage.getByRole('navigation', { name: en('nav.label') }).getByRole('link', {
        name: en('nav.settings'),
      }),
    ).toBeVisible();
    await expect(memberPage.getByRole('alert')).toHaveCount(0);
  });

  await test.step('AC-10: выбор хранится в профиле — после перезагрузки интерфейс на английском', async () => {
    await memberPage.reload();
    await expect(
      memberPage.getByRole('heading', { level: 1, name: en('settings.title') }),
    ).toBeVisible();
    await expect(memberPage.locator('html')).toHaveAttribute('lang', 'en');
  });

  await test.step('FR-029: после выхода гостю — язык браузера', async () => {
    await memberPage.getByRole('button', { name: en('nav.signOut') }).click();
    await expectLoginPage(memberPage);
    await expect(memberPage.locator('html')).toHaveAttribute('lang', 'ru');
  });

  await test.step('quickstart, шаг 12 (AC-10): вход в новом контексте с русским браузером — интерфейс на английском', async () => {
    const freshPage = await (await openContext()).newPage();
    await freshPage.goto('/login');
    await expectLoginPage(freshPage);
    await expect(freshPage.locator('html')).toHaveAttribute('lang', 'ru');

    expect(await submitLogin(freshPage, member.email, member.password)).toBe(200);
    await expect(freshPage).toHaveURL('/');
    await expect(
      freshPage.getByRole('heading', { level: 1, name: en('family.title') }),
    ).toBeVisible();
    await expect(freshPage.locator('html')).toHaveAttribute('lang', 'en');
    await expect(freshPage.getByRole('button', { name: en('nav.signOut') })).toBeVisible();
    await expect(freshPage.getByText(admin.familyName, { exact: true })).toBeVisible();

    await freshPage.goto('/settings');
    await expect(freshPage.getByLabel(en('settings.language'), { exact: true })).toHaveValue('en');
  });

  await test.step('AC-10: язык другого участника не изменился — у администратора интерфейс русский', async () => {
    await page.goto('/');
    await expectFamilyPage(page, admin.familyName);
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  });

  await test.step('F7 AC-20 (FR-031): admin общей семьи на «/settings» видит ту же процедуру; кнопки удаления нет', async () => {
    await page.goto('/settings');
    await expectAccountDeletionProcedure(page);
  });
});
