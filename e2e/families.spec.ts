import type { Page } from '@playwright/test';

import { expectNoViolations } from './support/a11y.ts';
import {
  createInvitation,
  expect,
  expectLoginPage,
  expectNoHorizontalScroll,
  membersList,
  openSecretLink,
  submitLogin,
  t,
  test,
  uniqueFamilyName,
  watchTokenInRequestUrls,
} from './support/app.ts';
import {
  readSharedFamily,
  SHARED_EMPTY_POOL_STATE,
  SHARED_PARSE_MEMBER_1_STATE,
} from './support/shared-family.ts';

// F12 T009 (specs/015-multiple-families/spec.md, US1…US4): отдельный проект после `chromium` и
// `history`. `emptyPoolMember` остаётся admin второй семьи до конца прогона, и новый вход открывает
// её; параллельные сценарии этого участника так не прошли бы. `parseMember1` в конце удалён из неё.
// Расход лимитов: 0 × E-1, 0 × E-10, 1 × B-1, 1 × FM-2, 1 × FM-4.

test.use({ viewport: { width: 360, height: 740 } });

const switcher = (page: Page) => page.getByLabel(t('families.switcher'), { exact: true });

// Общую семью узнаёт по строке её admin: число участников меняют другие сценарии прогона.
const memberRow = (page: Page, name: string) => membersList(page).filter({ hasText: name });

async function expectOpened(page: Page, familyName: string) {
  await expect(page).toHaveURL('/');
  await expect(switcher(page).locator('option:checked')).toHaveText(familyName);
  await expect(page.getByRole('heading', { level: 1, name: t('family.title') })).toBeVisible();
}

async function expectScreenOk(page: Page) {
  await expectNoViolations(page);
  await expectNoHorizontalScroll(page);
}

test('F12 AC-1…AC-4, AC-6: вторая семья, вступление с прежним аккаунтом, переключение, удаление из одной семьи', async ({
  openContext,
}) => {
  const { admin, parseMember1 } = readSharedFamily();
  const first = admin.familyName;
  const second = uniqueFamilyName();
  const owner = await (await openContext({ storageState: SHARED_EMPTY_POOL_STATE })).newPage();
  const guest = await (await openContext()).newPage();

  const link = await test.step('AC-3: создание второй семьи', async () => {
    await owner.goto('/');
    await owner.getByRole('link', { name: t('families.create.link') }).click();
    // Поле «Название семьи» есть и на «Семье» admin: форма узнаётся по заголовку страницы.
    await expect(
      owner.getByRole('heading', { level: 1, name: t('families.create.title') }),
    ).toBeVisible();
    await owner.getByLabel(t('families.create.name'), { exact: true }).fill(second);
    await expectScreenOk(owner);
    await owner.getByRole('button', { name: t('families.create.submit'), exact: true }).click();

    await expectOpened(owner, second);
    await expect(membersList(owner)).toHaveCount(1);
    await expectScreenOk(owner);

    await owner.goto('/invitations');
    return createInvitation(owner);
  });

  await test.step('AC-1, AC-2: гость входит со страницы приглашения и вступает', async () => {
    const leaks = watchTokenInRequestUrls(guest, link);
    await openSecretLink(guest, link);
    await guest.getByRole('link', { name: t('invite.signIn') }).click();
    // Заголовок, а не только адрес: поле «Email» есть и на странице приглашения.
    await expectLoginPage(guest);
    expect(await submitLogin(guest, parseMember1.email, parseMember1.password)).toBe(200);

    const join = guest.getByRole('button', { name: t('invite.join.submit'), exact: true });
    await expect(join).toBeVisible();
    await expect(guest.getByText(parseMember1.email)).toBeVisible();
    await expectScreenOk(guest);
    await join.click();

    await expectOpened(guest, second);
    await expect(membersList(guest)).toHaveCount(2);
    expect(leaks()).toBe(0);
  });

  await test.step('AC-4: переключение; соседняя вкладка показывает ту же семью', async () => {
    const neighbour = await guest.context().newPage();
    await neighbour.goto('/');
    await expectOpened(neighbour, second);

    await switcher(guest).selectOption({ label: first });
    await expectOpened(guest, first);
    await expect(memberRow(guest, admin.displayName)).toHaveCount(1);
    await expect(guest.getByRole('heading', { level: 1, name: t('family.title') })).toBeFocused();
    await expectOpened(neighbour, first);
    await neighbour.close();
  });

  await test.step('AC-6: удаление из второй семьи — аккаунт и первая семья целы', async () => {
    await owner.goto('/');
    await memberRow(owner, parseMember1.displayName)
      .getByRole('button', { name: t('family.actions.remove') })
      .click();
    await owner
      .getByRole('alertdialog')
      .getByRole('button', { name: t('family.remove.confirm'), exact: true })
      .click();
    await expect(membersList(owner)).toHaveCount(1);

    await guest.goto('/');
    await expect(memberRow(guest, admin.displayName)).toHaveCount(1);
    await expect(switcher(guest).getByRole('option', { name: second })).toHaveCount(0);

    // Прежняя сессия участника работала в первой семье: удаление её не закрыло.
    const session = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
    const other = await session.newPage();
    await other.goto('/');
    await expect(memberRow(other, admin.displayName)).toHaveCount(1);
  });
});
