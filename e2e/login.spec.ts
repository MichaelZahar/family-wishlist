import type { Page } from '@playwright/test';

import {
  expect,
  expectFamilyPage,
  expectLoginPage,
  membersList,
  registerFamily,
  signOut,
  submitLogin,
  t,
  test,
  uniqueAccount,
  uniqueFamilyName,
  type Account,
} from './support/app.ts';
import { readSharedFamily } from './support/shared-family.ts';

// T043 · User Story 2 · quickstart.md, шаги 8–9 (AC-6, AC-7).
// AC-6 — участник общей семьи прогона с пустым пулом (`emptyPoolMember`): вход в новом контексте,
// своя сессия; сохранённую сессию `SHARED_EMPTY_POOL_STATE` сценарий не завершает и данных не
// создаёт. Не `member`: по его email входят wishes, wishlists и existing-email — с AC-6 было бы
// 6 входов на ключ «адрес + email» при лимите 5 в минуту (FR-019); по email `emptyPoolMember`
// другие сценарии не входят.
// AC-7 — отдельная семья: счётчик лимита входа не делится с другими сценариями.
// Расход лимитов: 1 × E-1 (AC-7), 0 × E-10; входов по email участника AC-6 — 3 (лимит 5 в минуту).

// FR-019: 5 попыток входа в минуту на пару «адрес + email»; шестая — превышение лимита.
const SIGN_IN_LIMIT = 5;

// «Своя семья» участника: название семьи и собственная строка в списке с ролью участника.
async function expectOwnFamilyPage(page: Page, member: Account, familyName: string) {
  await expectFamilyPage(page, familyName);
  const own = membersList(page).filter({ hasText: member.displayName });
  await expect(own).toHaveCount(1);
  await expect(own).toContainText(t('family.roles.member'));
}

test('AC-6: после выхода «/» ведёт на /login; вход тем же email и паролем открывает свою семью; cookie сессии — HttpOnly и SameSite=Lax', async ({
  openContext,
}) => {
  const { admin, emptyPoolMember: values } = readSharedFamily();
  const familyName = admin.familyName;

  // Участник общей семьи входит в новом контексте: сессия своя, выход завершает только её.
  const page = await (await openContext()).newPage();
  const context = page.context();
  await page.goto('/login');
  await expectLoginPage(page);
  expect(await submitLogin(page, values.email, values.password)).toBe(200);
  await expectOwnFamilyPage(page, values, familyName);

  await test.step('quickstart, шаг 8: выход → гость на /login, «/» недоступна', async () => {
    await signOut(page);
    await expect(page.locator('body')).not.toContainText(familyName);

    await page.goto('/');
    await expectLoginPage(page);

    // Сессия завершена на сервере, а не только в кеше web: после перезагрузки гость остаётся гостем.
    await page.reload();
    await expectLoginPage(page);
    await page.goto('/');
    await expectLoginPage(page);

    const cookies = await context.cookies();
    expect(cookies.filter((cookie) => cookie.name.includes('session_token'))).toHaveLength(0);
  });

  await test.step('AC-6, R-AUTH-07: вход тем же email и паролем → «/» со своей семьёй', async () => {
    expect(await submitLogin(page, values.email, values.password)).toBe(200);
    await expectOwnFamilyPage(page, values, familyName);

    await page.reload();
    await expectOwnFamilyPage(page, values, familyName);
  });

  await test.step('N-SEC-13, R-8: cookie сессии — HttpOnly и SameSite=Lax', async () => {
    const cookies = await context.cookies();
    // Значение cookie не сравнивается и не выводится (C14): проверяются только атрибуты.
    const attributes = cookies
      .filter((cookie) => cookie.name.includes('session_token'))
      .map(({ httpOnly, sameSite }) => ({ httpOnly, sameSite }));
    expect(attributes).toEqual([{ httpOnly: true, sameSite: 'Lax' }]);
  });

  await test.step('R-20: email в другом регистре и с пробелами по краям — вход проходит', async () => {
    await signOut(page);

    const typed = `  ${values.email.toUpperCase()}  `;
    expect(typed).not.toBe(values.email);
    expect(await submitLogin(page, typed, values.password)).toBe(200);
    await expectOwnFamilyPage(page, values, familyName);
  });
});

test('AC-7: неверный пароль — одинаковый отказ, поле пароля очищено; шестая попытка за минуту — сообщение о лимите', async ({
  page,
}) => {
  // Отдельный аккаунт: счётчик 5 в минуту — по паре «адрес + email», успешные входы другого теста
  // его не расходуют (общий лимит адреса — 30 в час, прогон расходует 18), а этот тест не блокирует вход остальным.
  const values = uniqueAccount('login-limit');
  await registerFamily(page, values, uniqueFamilyName());
  await signOut(page);

  const emailInput = page.getByLabel(t('login.email'), { exact: true });
  const passwordInput = page.getByLabel(t('login.password'), { exact: true });
  const alert = page.getByRole('alert');

  await test.step('AC-7, N-SEC-07: неизвестный email — тот же текст отказа, что и для неверного пароля', async () => {
    const unknown = uniqueAccount('login-unknown');
    expect(await submitLogin(page, unknown.email, unknown.password)).toBe(401);
    await expect(alert).toHaveText(t('errors.invalidCredentials'));
    await expect(passwordInput).toHaveValue('');
  });

  await test.step('quickstart, шаг 9: первые 5 неверных входов — одинаковый отказ', async () => {
    for (let attempt = 1; attempt <= SIGN_IN_LIMIT; attempt += 1) {
      const status = await submitLogin(page, values.email, `wrong-pass-${attempt.toString()}`);
      expect(status, `попытка ${attempt.toString()}`).toBe(401);
      await expect(alert).toHaveText(t('errors.invalidCredentials'));
      // FR-018: пароль в поле не остаётся, email сохраняется.
      await expect(passwordInput).toHaveValue('');
      await expect(emailInput).toHaveValue(values.email);
      await expect(page).toHaveURL('/login');
    }
  });

  await test.step('quickstart, шаг 9: шестой вход за минуту — сообщение о лимите', async () => {
    const status = await submitLogin(page, values.email, 'wrong-pass-6');
    expect(status).toBe(429);
    await expect(alert).toHaveText(t('errors.rateLimited'));
    await expect(passwordInput).toHaveValue('');
    await expect(page).toHaveURL('/login');
  });

  await test.step('AC-7: лимит не выдаёт сессию — «/» ведёт на /login', async () => {
    await page.goto('/');
    await expectLoginPage(page);
  });
});
