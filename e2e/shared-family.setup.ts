import {
  acceptInvitation,
  createInvitation,
  expect,
  inviteMember,
  membersList,
  openSecretLink,
  registerFamily,
  test as setup,
  uniqueAccount,
  uniqueFamilyName,
  uniqueSuffix,
} from './support/app.ts';
import { createChildViaApi } from './support/children.ts';
import {
  SHARED_ACCESS_OWNER_STATE,
  SHARED_ADMIN_STATE,
  SHARED_EMPTY_POOL_STATE,
  SHARED_PARSE_MEMBER_1_STATE,
  SHARED_PARSE_MEMBER_2_STATE,
  writeSharedFamily,
  type SharedChild,
} from './support/shared-family.ts';
import { familyProfileIdViaApi } from './support/wishlists.ts';

// Проект `setup` (`playwright.config.ts`): общая семья прогона для сценариев, которым не нужна
// чистая семья (mobile, a11y, settings, password-reset, existing-email, wishes, link-parsing,
// access).
// Расход лимитов: 1 × E-1 и 5 × E-10 на прогон (FR-020): участник F1, участник с пустым
// пулом желаний F2 (T053), два участника для разбора ссылок F3 (T050), владелец вишлистов F5
// (T029; specs/006-wishlist-access/research.md, R-20). W-6 — 0. Два постоянных детских профиля
// F8 (T028; specs/007-child-profiles/research.md, R-14) — CH-2 без лимита частоты: E-1 и E-10
// не меняются.

setup(
  'общая семья: admin с сохранённой сессией, участник по приглашению, участник с пустым пулом, два участника для разбора ссылок, владелец вишлистов F5, два постоянных детских профиля F8',
  async ({ page, openContext }) => {
    const admin = { ...uniqueAccount('shared-admin'), familyName: uniqueFamilyName() };
    const member = uniqueAccount('shared-member');
    const emptyPoolMember = uniqueAccount('shared-empty-pool');
    const parseMember1 = uniqueAccount('shared-parse-1');
    const parseMember2 = uniqueAccount('shared-parse-2');
    const accessOwner = uniqueAccount('shared-access-owner');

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

    // F3, T050: два участника для разбора ссылок — лимит W-6 у каждого свой (M8).
    const parsePage1 = await inviteMember(page, openContext, parseMember1, admin.familyName);
    await expect(membersList(parsePage1)).toHaveCount(4);
    const parsePage2 = await inviteMember(page, openContext, parseMember2, admin.familyName);
    await expect(membersList(parsePage2)).toHaveCount(5);

    // F5, T029: владелец вишлистов сценариев доступа (R-20).
    const accessOwnerPage = await inviteMember(page, openContext, accessOwner, admin.familyName);
    await expect(membersList(accessOwnerPage)).toHaveCount(6);

    // F8, T028 (R-14): admin создаёт через CH-2 постоянные детские профили с управляющими
    // `accessOwner` и `parseMember2`. Сам admin управляющим не становится.
    await page.goto('/');
    const createChild = async (label: string, manager: string): Promise<SharedChild> => {
      const child = await createChildViaApi(page, {
        displayName: `E2E ребёнок ${label} ${uniqueSuffix()}`,
        managerProfileId: await familyProfileIdViaApi(page, manager),
      });
      return { id: child.id, displayName: child.displayName };
    };
    const accessOwnerChild = await createChild('access-owner', accessOwner.displayName);
    const parseMember2Child = await createChild('parse-2', parseMember2.displayName);
    // AC-15: детские профили в список участников не входят.
    await expect(membersList(page)).toHaveCount(6);

    // Файлы содержат cookie сессий вымышленных аккаунтов; каталог не коммитится.
    await page.context().storageState({ path: SHARED_ADMIN_STATE });
    await emptyPoolPage.context().storageState({ path: SHARED_EMPTY_POOL_STATE });
    await parsePage1.context().storageState({ path: SHARED_PARSE_MEMBER_1_STATE });
    await parsePage2.context().storageState({ path: SHARED_PARSE_MEMBER_2_STATE });
    await accessOwnerPage.context().storageState({ path: SHARED_ACCESS_OWNER_STATE });
    writeSharedFamily({
      admin,
      member,
      emptyPoolMember,
      parseMember1,
      parseMember2,
      accessOwner,
      accessOwnerChild,
      parseMember2Child,
    });
  },
);
