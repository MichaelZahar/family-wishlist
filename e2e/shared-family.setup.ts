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
import { SHARED_ADMIN_STATE, writeSharedFamily } from './support/shared-family.ts';

// Проект `setup` (`playwright.config.ts`): общая семья прогона для сценариев, которым не нужна
// чистая семья (mobile, a11y, settings, password-reset, existing-email).
// Расход лимитов: 1 × E-1 и 1 × E-10 на прогон (FR-020).

setup(
  'общая семья: admin с сохранённой сессией и участник по приглашению',
  async ({ page, openContext }) => {
    const admin = { ...uniqueAccount('shared-admin'), familyName: uniqueFamilyName() };
    const member = uniqueAccount('shared-member');

    await registerFamily(page, admin, admin.familyName);

    await page.goto('/invitations');
    const link = await createInvitation(page);
    const memberPage = await (await openContext()).newPage();
    await openSecretLink(memberPage, link);
    await acceptInvitation(memberPage, member, admin.familyName);
    await expect(membersList(memberPage)).toHaveCount(2);

    // Файл содержит cookie сессии вымышленного аккаунта; каталог не коммитится.
    await page.context().storageState({ path: SHARED_ADMIN_STATE });
    writeSharedFamily({ admin, member });
  },
);
