import { fileURLToPath } from 'node:url';

import type { BrowserContextOptions, Locator, Page } from '@playwright/test';

import {
  acceptInvitation,
  createInvitation,
  expect,
  expectFamilyPage,
  expectLoginPage,
  membersList,
  openSecretLink,
  registerFamily,
  submitLogin,
  t,
  test,
  uniqueAccount,
  uniqueFamilyName,
} from './support/app.ts';

// F7 · Админ-панель (specs/005-admin-panel): сценарий research.md, R-12, на отдельной семье.
// admin А регистрирует семью, участник Б вступает по приглашению; дальше — роли и удаление.
// Шаги 1–2 (история) добавляет T044, 3 — T021, 4–6 — T026, 7 — T051, 8 — T054, 9–10 — T031.
//
// Расход лимитов (файл): 1 × E-1, 1 × E-10; входов по email: А — 1 (шаг 10), Б — 0; лимит B-1 —
// 5 в минуту на пару «адрес + email» (`submitLogin` в `e2e/support/app.ts`).
//
// Сессии А и Б создаются один раз на файл: после регистрации и принятия приглашения их
// `storageState` сохраняется в `test-results/`, следующие тесты открывают контексты фикстурой
// `openContext({ storageState })`. Фикстура закрывает контекст после каждого теста: между тестами
// `serial` переходит сохранённое состояние, а не контекст. Файлы содержат cookie вымышленных
// аккаунтов; каталог не коммитится (C14).

const STATE_DIRECTORY = fileURLToPath(new URL('../test-results/.admin-panel/', import.meta.url));
const ADMIN_STATE = `${STATE_DIRECTORY}admin-a.json`;
const MEMBER_STATE = `${STATE_DIRECTORY}member-b.json`;

const MEMBERS_API = '/api/family/members/';

const familyName = uniqueFamilyName();
const adminA = uniqueAccount('panel-a');
const memberB = uniqueAccount('panel-b');

type OpenContext = (options?: BrowserContextOptions) => Promise<{ newPage(): Promise<Page> }>;

async function openPage(openContext: OpenContext, storageState: string): Promise<Page> {
  const page = await (await openContext({ storageState })).newPage();
  await page.goto('/');
  return page;
}

function navigation(page: Page) {
  return page.getByRole('navigation', { name: t('nav.label') });
}

function invitationsLink(page: Page) {
  return navigation(page).getByRole('link', { name: t('nav.invitations') });
}

function memberRow(page: Page, displayName: string): Locator {
  return membersList(page).filter({ hasText: displayName });
}

function action(row: Locator, key: string): Locator {
  return row.getByRole('button', { name: t(key), exact: true });
}

function roleLabel(row: Locator, role: 'admin' | 'member'): Locator {
  return row.getByText(t(`family.roles.${role}`), { exact: true });
}

// Ответ E-11 или E-12 на действие в строке участника.
function memberMutation(page: Page, method: 'PUT' | 'DELETE') {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.startsWith(MEMBERS_API) &&
      response.request().method() === method,
  );
}

// E-11 без подтверждения (R-11): нажатие → `200`, подпись роли в строке меняется.
async function changeRoleIn(page: Page, displayName: string, role: 'admin' | 'member') {
  const row = memberRow(page, displayName);
  const key = role === 'admin' ? 'family.actions.makeAdmin' : 'family.actions.removeAdmin';
  const response = memberMutation(page, 'PUT');
  await action(row, key).click();
  expect((await response).status()).toBe(200);
  await expect(roleLabel(row, role)).toBeVisible();
}

async function expectInvitationsPage(page: Page) {
  await expect(page).toHaveURL('/invitations');
  await expect(page.getByRole('heading', { level: 1, name: t('invitations.title') })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
}

async function expectInvitationsForbidden(page: Page) {
  await expect(page).toHaveURL('/invitations');
  await expect(page.getByRole('alert')).toHaveText(t('errors.forbidden'));
  await expect(page.getByRole('button', { name: t('invitations.create') })).toHaveCount(0);
  await expect(invitationsLink(page)).toHaveCount(0);
}

// FR-008: у единственного admin в своей строке нет «Снять роль администратора» и «Удалить».
async function expectNoOwnAdminActions(page: Page, displayName: string) {
  const row = memberRow(page, displayName);
  await expect(roleLabel(row, 'admin')).toBeVisible();
  await expect(action(row, 'family.actions.removeAdmin')).toHaveCount(0);
  await expect(action(row, 'family.actions.remove')).toHaveCount(0);
}

test.describe.serial('F7 админ-панель: роли и удаление участника (R-12)', () => {
  // Расход лимитов: 1 × E-1, 1 × E-10; входов по email — 0.
  test('подготовка: А регистрирует семью, Б вступает по приглашению; сессии сохраняются', async ({
    page,
    openContext,
  }) => {
    await registerFamily(page, adminA, familyName);

    await page.goto('/invitations');
    const link = await createInvitation(page);
    const memberPage = await (await openContext()).newPage();
    await openSecretLink(memberPage, link);
    await acceptInvitation(memberPage, memberB, familyName);
    await expect(membersList(memberPage)).toHaveCount(2);

    await page.context().storageState({ path: ADMIN_STATE });
    await memberPage.context().storageState({ path: MEMBER_STATE });
  });

  // T021 · шаг 3 (US1 сценарий 2, FR-010). Расход лимитов: 0 × E-1, 0 × E-10.
  test('шаг 3 (US1 сценарий 2): А начинает удаление Б — диалог называет Б и состав удаляемого; «Отмена» — Б в списке, запроса удаления нет', async ({
    openContext,
  }) => {
    const pageA = await openPage(openContext, ADMIN_STATE);
    const removals: string[] = [];
    pageA.on('request', (request) => {
      if (
        request.method() === 'DELETE' &&
        new URL(request.url()).pathname.startsWith(MEMBERS_API)
      ) {
        removals.push(request.url());
      }
    });

    await expectFamilyPage(pageA, familyName);
    const rowB = memberRow(pageA, memberB.displayName);
    await action(rowB, 'family.actions.remove').click();

    const dialog = pageA.getByRole('alertdialog', {
      name: t('family.remove.confirmTitle').replace('{{name}}', memberB.displayName),
    });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(t('family.remove.confirmText'))).toBeVisible();

    await dialog.getByRole('button', { name: t('family.remove.cancel'), exact: true }).click();

    await expect(dialog).toHaveCount(0);
    await expect(rowB).toBeVisible();
    await expect(membersList(pageA)).toHaveCount(2);
    expect(removals).toEqual([]);
  });

  // T026, T031 · шаги 4–6 (AC-1, AC-2, AC-3, FR-004, FR-008). Расход лимитов: 0 × E-1,
  // 0 × E-10; входов по email — 0.
  test('шаги 4–6 (AC-1…AC-3, FR-004, FR-008): роль действует со следующего запроса без повторного входа; снятие своей роли скрывает действия admin', async ({
    openContext,
  }) => {
    const pageA = await openPage(openContext, ADMIN_STATE);
    const pageB = await openPage(openContext, MEMBER_STATE);
    await expectFamilyPage(pageA, familyName);
    await expectFamilyPage(pageB, familyName);
    await expect(invitationsLink(pageB)).toHaveCount(0);

    await test.step('шаг 4 (AC-1): А назначает Б admin; Б в той же сессии открывает /invitations', async () => {
      await changeRoleIn(pageA, memberB.displayName, 'admin');

      await pageB.goto('/invitations');
      await expectInvitationsPage(pageB);
      await expect(invitationsLink(pageB)).toBeVisible();
    });

    await test.step('шаг 5 (AC-2, FR-008): А снимает роль с Б; Б — отказ на /invitations, ссылки нет; у А нет своих действий', async () => {
      await changeRoleIn(pageA, memberB.displayName, 'member');
      await expectNoOwnAdminActions(pageA, adminA.displayName);

      await pageB.goto('/invitations');
      await expectInvitationsForbidden(pageB);
    });

    await test.step('шаг 6 (AC-3, FR-004): А снова назначает Б admin и снимает роль с себя — действия admin и «Приглашения» скрыты без перезагрузки', async () => {
      await changeRoleIn(pageA, memberB.displayName, 'admin');
      await expect(invitationsLink(pageA)).toBeVisible();

      // Без перезагрузки: после E-11 страница перезапрашивает E-2 и E-4.
      const loads: string[] = [];
      pageA.on('framenavigated', (frame) => {
        if (frame === pageA.mainFrame()) loads.push(frame.url());
      });

      await changeRoleIn(pageA, adminA.displayName, 'member');

      await expect(invitationsLink(pageA)).toHaveCount(0);
      for (const key of [
        'family.actions.makeAdmin',
        'family.actions.removeAdmin',
        'family.actions.remove',
        'family.reset.action',
      ]) {
        await expect(
          pageA.getByRole('main').getByRole('button', { name: t(key), exact: true }),
          key,
        ).toHaveCount(0);
      }
      expect(loads).toEqual([]);
    });
  });

  // T031 · шаги 9–10 (AC-9, AC-10, FR-008). Шаги 7 и 8 (T051, T054) вставляются перед этим
  // тестом. Расход лимитов: 0 × E-1, 0 × E-10; входов по email: А — 1 (шаг 10).
  test('шаги 9–10 (AC-9, AC-10, FR-008): Б назначает А admin; А удаляет себя — /login; Б без А и без своих действий; вход А отклонён', async ({
    openContext,
  }) => {
    const pageA = await openPage(openContext, ADMIN_STATE);
    const pageB = await openPage(openContext, MEMBER_STATE);
    await expectFamilyPage(pageA, familyName);
    await expectFamilyPage(pageB, familyName);

    await test.step('шаг 9 (AC-9): Б назначает А admin; А удаляет себя с подтверждением — /login', async () => {
      await changeRoleIn(pageB, adminA.displayName, 'admin');

      // А видит свою роль admin после перезапроса E-2.
      await pageA.reload();
      const ownRow = memberRow(pageA, adminA.displayName);
      await expect(roleLabel(ownRow, 'admin')).toBeVisible();
      await action(ownRow, 'family.actions.remove').click();

      const dialog = pageA.getByRole('alertdialog', { name: t('family.remove.confirmSelfTitle') });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(t('family.remove.confirmText'))).toBeVisible();
      const removal = memberMutation(pageA, 'DELETE');
      await dialog.getByRole('button', { name: t('family.remove.confirm'), exact: true }).click();
      expect((await removal).status()).toBe(204);

      await expectLoginPage(pageA);
    });

    await test.step('шаг 9 (AC-9, FR-008): Б видит семью без А; у Б — единственного admin — нет своих действий', async () => {
      await pageB.reload();
      await expectFamilyPage(pageB, familyName);
      await expect(membersList(pageB)).toHaveCount(1);
      await expect(memberRow(pageB, adminA.displayName)).toHaveCount(0);
      await expectNoOwnAdminActions(pageB, memberB.displayName);
    });

    await test.step('шаг 10 (AC-10): А входит с прежними email и паролем — сообщение неверного входа', async () => {
      await expectLoginPage(pageA);
      expect(await submitLogin(pageA, adminA.email, adminA.password)).toBe(401);
      await expect(pageA.getByRole('alert')).toHaveText(t('errors.invalidCredentials'));
      await expectLoginPage(pageA);
    });
  });
});
