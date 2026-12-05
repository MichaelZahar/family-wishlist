import {
  acceptInvitation,
  createInvitation,
  expect,
  membersList,
  openSecretLink,
  registerFamily,
  test as setup,
  uniqueAccount,
  uniqueFamilyName,
} from './support/app.ts';
import {
  SHARED_ADMIN_STATE,
  SHARED_EMPTY_POOL_STATE,
  writeSharedFamily,
} from './support/shared-family.ts';

// Проект `setup` (`playwright.config.ts`): общая семья прогона для сценариев, которым не нужна
// чистая семья (mobile, a11y, settings, password-reset, existing-email, wishes).
// Расход лимитов: 1 × E-1 и 2 × E-10 на прогон (FR-020): участник F1 и участник с пустым
// пулом желаний F2 (T053).

setup(
  'общая семья: admin с сохранённой сессией, участник по приглашению и участник с пустым пулом',
  async ({ page, openContext }) => {
    const admin = { ...uniqueAccount('shared-admin'), familyName: uniqueFamilyName() };
    const member = uniqueAccount('shared-member');
    const emptyPoolMember = uniqueAccount('shared-empty-pool');

    await registerFamily(page, admin, admin.familyName);

    await page.goto('/invitations');
    const link = await createInvitation(page);
    const memberPage = await (await openContext()).newPage();
    await openSecretLink(memberPage, link);
    await acceptInvitation(memberPage, member, admin.familyName);
    await expect(membersList(memberPage)).toHaveCount(2);

    // F2, T053: участник, который желаний не создаёт; его сессия — пустой пул в a11y и mobile.
    await page.goto('/invitations');
    const emptyPoolLink = await createInvitation(page);
    const emptyPoolPage = await (await openContext()).newPage();
    await openSecretLink(emptyPoolPage, emptyPoolLink);
    await acceptInvitation(emptyPoolPage, emptyPoolMember, admin.familyName);
    await expect(membersList(emptyPoolPage)).toHaveCount(3);

    // Файлы содержат cookie сессий вымышленных аккаунтов; каталог не коммитится.
    await page.context().storageState({ path: SHARED_ADMIN_STATE });
    await emptyPoolPage.context().storageState({ path: SHARED_EMPTY_POOL_STATE });
    writeSharedFamily({ admin, member, emptyPoolMember });
  },
);
