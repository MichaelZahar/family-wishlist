import { fileURLToPath } from 'node:url';

import type { BrowserContextOptions, Locator, Page } from '@playwright/test';

import {
  acceptInvitation,
  createInvitation,
  expect,
  expectAccountDeletionProcedure,
  expectFamilyPage,
  expectLoginPage,
  membersList,
  openSecretLink,
  registerFamily,
  type SecretLink,
  secretToken,
  submitLogin,
  t,
  test,
  uniqueAccount,
  uniqueFamilyName,
  uniqueSuffix,
} from './support/app.ts';
import {
  changeChildManagerInUi,
  childRow,
  createChildInUi,
  managerLabel,
} from './support/children.ts';

// F7 · Админ-панель (specs/005-admin-panel): сценарий research.md, R-12, на отдельной семье.
// admin А регистрирует семью, участник Б вступает по приглашению; дальше — роли и удаление.
// Шаги 1–2 (история) добавляет T044, 3 — T021, 4–6 — T026, 7 — T051, 8 — T054, 9–10 — T031.
// F8 T055 (specs/007-child-profiles, R-14, R-CHD-06): после шага 3 А создаёт детский профиль с
// управляющим Б — удаление Б отклонено; на шаге 9 удаление А, пока А управляет ребёнком, отклонено.
// Детский профиль остаётся в семье сценария под управлением Б. Ожидания шагов F7 не меняются.
//
// Расход лимитов (файл): 1 × E-1, 1 × E-10; входов по email: А — 1 (шаг 10), Б — 0; лимит B-1 —
// 5 в минуту на пару «адрес + email» (`submitLogin` в `e2e/support/app.ts`). Шаги F8 — 0 сверх F7:
// у CH-2, CH-4 лимита нет.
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
// Шаг 7: Б переименовывает семью; шаги 8–10 видят новое название.
const renamedFamilyName = uniqueFamilyName();
const adminA = uniqueAccount('panel-a');
const memberB = uniqueAccount('panel-b');
// F8 T055: детский профиль семьи сценария (R-CHD-06).
const childName = `Ребёнок-${uniqueSuffix()}`;

// Третье приглашение шага 2 — действует до шага 7 (AC-16). Переходит между тестами `serial`
// в памяти воркера; в файлы и вывод не попадает (C14).
let activeInvitation: SecretLink | undefined;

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

function invitationRows(page: Page): Locator {
  return page.getByRole('main').getByRole('listitem');
}

function historyStatus(row: Locator, status: 'active' | 'used' | 'revoked'): Locator {
  return row.getByText(t(`invitations.history.status.${status}`), { exact: true });
}

function revokeButton(scope: Locator): Locator {
  return scope.getByRole('button', { name: t('invitations.revoke'), exact: true });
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
  // T044 · шаги 1–2 (FR-027, AC-13, FR-025). А регистрирует семью, Б вступает по первому
  // приглашению; сессии сохраняются. Расход лимитов: 1 × E-1, 1 × E-10; входов по email — 0.
  test('шаги 1–2 (FR-027, AC-13, FR-025): пустая история; использованное, отозванное и действующее приглашения — записи истории без ссылок; сессии сохраняются', async ({
    page,
    openContext,
  }) => {
    await registerFamily(page, adminA, familyName);

    await test.step('шаг 1 (FR-027): до выпуска приглашений — пустое состояние истории и «Создать приглашение»', async () => {
      await invitationsLink(page).click();
      await expectInvitationsPage(page);
      await expect(page.getByText(t('invitations.history.empty'), { exact: true })).toBeVisible();
      await expect(invitationRows(page)).toHaveCount(0);
      await expect(page.getByRole('button', { name: t('invitations.create') })).toBeEnabled();
    });

    const links: SecretLink[] = [];

    await test.step('шаг 2 (AC-13): Б принимает первое приглашение — в истории оно «использовано» с именем Б', async () => {
      const first = await createInvitation(page);
      links.push(first);
      const memberPage = await (await openContext()).newPage();
      await openSecretLink(memberPage, first);
      await acceptInvitation(memberPage, memberB, familyName);
      await expect(membersList(memberPage)).toHaveCount(2);
      await memberPage.context().storageState({ path: MEMBER_STATE });

      await page.reload();
      const rows = invitationRows(page);
      await expect(rows).toHaveCount(1);
      await expect(historyStatus(rows, 'used')).toBeVisible();
      await expect(rows).toContainText(`${t('invitations.history.usedBy')} ${memberB.displayName}`);
      await expect(rows).toContainText(
        `${t('invitations.history.createdBy')} ${adminA.displayName}`,
      );
      await expect(revokeButton(rows)).toHaveCount(0);
    });

    await test.step('шаг 2 (FR-025): А выпускает второе и отзывает его из истории с подтверждением — «отозвано» с датой отзыва', async () => {
      const second = await createInvitation(page);
      links.push(second);
      const rows = invitationRows(page);
      await expect(rows).toHaveCount(2);
      // Новые — первыми (AC-13).
      await expect(historyStatus(rows.nth(0), 'active')).toBeVisible();

      await revokeButton(rows.nth(0)).click();
      const dialog = page.getByRole('alertdialog', { name: t('invitations.revokeConfirm.title') });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: t('invitations.revokeConfirm.confirm') }).click();
      await expect(dialog).toHaveCount(0);

      await expect(historyStatus(rows.nth(0), 'revoked')).toBeVisible();
      const revokedAt = rows
        .nth(0)
        .locator('p', { hasText: t('invitations.history.revokedAt') })
        .getByRole('time');
      await expect(revokedAt).toHaveCount(1);
      const revokedTime = Date.parse((await revokedAt.getAttribute('datetime')) ?? '');
      expect(Math.abs(Date.now() - revokedTime)).toBeLessThan(5 * 60 * 1000);
      await expect(revokeButton(rows)).toHaveCount(0);
      await expect(historyStatus(rows.nth(1), 'used')).toBeVisible();
    });

    await test.step('шаг 2 (AC-13): А выпускает третье — «действует»; ссылок и токенов в записях нет', async () => {
      const third = await createInvitation(page);
      // Три разные ссылки; сравнение — `boolean` (C14).
      expect(links.some((link) => secretToken(link) === secretToken(third))).toBe(false);
      links.push(third);
      activeInvitation = third;

      // Перезагрузка: записи — из ответа E-6, панель показанной ссылки скрыта.
      await page.reload();
      const rows = invitationRows(page);
      await expect(rows).toHaveCount(3);
      await expect(historyStatus(rows.nth(0), 'active')).toBeVisible();
      await expect(historyStatus(rows.nth(1), 'revoked')).toBeVisible();
      await expect(historyStatus(rows.nth(2), 'used')).toBeVisible();
      await expect(revokeButton(rows)).toHaveCount(1);
      await expect(revokeButton(rows.nth(0))).toHaveCount(1);

      // Сравнения — `boolean`: токен в вывод не попадает (C14).
      await expect(rows.getByRole('link')).toHaveCount(0);
      const mainText = await page.getByRole('main').innerText();
      expect(links.some((link) => mainText.includes(secretToken(link)))).toBe(false);
      expect(mainText.includes('/invite')).toBe(false);
    });

    await page.context().storageState({ path: ADMIN_STATE });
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

  // F8 T055 · R-CHD-06 после шага 3 (AC-12, FR-025, FR-027; US6 сценарии 4, 6). А — admin, Б —
  // member. А создаёт детский профиль с управляющим Б; удаление Б — отказ, Б в списке; А меняет
  // управляющего на себя. Расход лимитов: 0 × E-1, 0 × E-10; входов по email — 0.
  test('F8 R-CHD-06 после шага 3 (AC-12, FR-025, FR-027, US6 сценарии 4, 6): Б управляет детским профилем — удаление Б отклонено с подсказкой сменить управляющего, Б в списке; А меняет управляющего на себя', async ({
    openContext,
  }) => {
    const pageA = await openPage(openContext, ADMIN_STATE);
    await expectFamilyPage(pageA, familyName);

    await test.step('А создаёт детский профиль с управляющим Б', async () => {
      await createChildInUi(pageA, childName, memberB.displayName);
    });

    await test.step('удаление Б — `409`, `errors.managesChildProfile`; Б в списке, управляющий — Б', async () => {
      const rowB = memberRow(pageA, memberB.displayName);
      await action(rowB, 'family.actions.remove').click();
      const dialog = pageA.getByRole('alertdialog', {
        name: t('family.remove.confirmTitle').replace('{{name}}', memberB.displayName),
      });
      await expect(dialog).toBeVisible();
      const removal = memberMutation(pageA, 'DELETE');
      await dialog.getByRole('button', { name: t('family.remove.confirm'), exact: true }).click();
      const answer = await removal;
      expect(answer.status(), 'ответ E-12').toBe(409);
      expect(((await answer.json()) as { error: { code: string } }).error.code).toBe(
        'MANAGES_CHILD_PROFILE',
      );
      await expect(dialog).toHaveCount(0);
      await expect(pageA.getByRole('main').getByRole('alert')).toHaveText(
        t('errors.managesChildProfile'),
      );
      await expect(rowB).toBeVisible();
      await expect(membersList(pageA)).toHaveCount(2);

      await pageA.reload();
      await expect(memberRow(pageA, memberB.displayName)).toBeVisible();
      await expect(membersList(pageA)).toHaveCount(2);
      await expect(
        childRow(pageA, childName).getByText(managerLabel(memberB.displayName), { exact: true }),
      ).toBeVisible();
    });

    await test.step('А меняет управляющего на себя', async () => {
      await changeChildManagerInUi(pageA, childName, adminA.displayName);
    });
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
        // Только строки участников: «Удалить» строки детского профиля F8 — тот же текст (P-21).
        await expect(
          membersList(pageA).getByRole('button', { name: t(key), exact: true }),
          key,
        ).toHaveCount(0);
      }
      expect(loads).toEqual([]);
    });
  });

  // T051 · шаг 7 (AC-16, FR-030). Б — admin после шага 6. Расход лимитов: 0 × E-1, 0 × E-10;
  // страница приглашения без принятия E-10 не расходует.
  test('шаг 7 (AC-16, FR-030): Б переименовывает семью; А после перезагрузки видит новое название; страница действующего приглашения — новое название', async ({
    openContext,
  }) => {
    const pageA = await openPage(openContext, ADMIN_STATE);
    const pageB = await openPage(openContext, MEMBER_STATE);
    await expectFamilyPage(pageA, familyName);
    await expectFamilyPage(pageB, familyName);

    await test.step('Б меняет название — `200`, новое название на странице семьи', async () => {
      const field = pageB.getByLabel(t('family.rename.label'), { exact: true });
      await expect(field).toHaveValue(familyName);
      await field.fill(renamedFamilyName);
      const renamed = pageB.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/family' &&
          response.request().method() === 'PATCH',
      );
      await pageB.getByRole('button', { name: t('family.rename.save'), exact: true }).click();
      expect((await renamed).status()).toBe(200);
      await expect(pageB.getByText(t('family.rename.saved'), { exact: true })).toBeVisible();
      await expectFamilyPage(pageB, renamedFamilyName);
    });

    await test.step('А после перезагрузки «/» видит новое название, прежнего нет', async () => {
      await pageA.reload();
      await expectFamilyPage(pageA, renamedFamilyName);
      await expect(pageA.getByText(familyName, { exact: true })).toHaveCount(0);
    });

    await test.step('новый контекст без сессии: страница третьего приглашения шага 2 — новое название', async () => {
      expect(activeInvitation).toBeDefined();
      if (!activeInvitation) return;
      const guestPage = await (await openContext()).newPage();
      await openSecretLink(guestPage, activeInvitation);
      await expect(
        guestPage.getByRole('heading', { level: 1, name: t('invite.title') }),
      ).toBeVisible();
      await expect(guestPage.getByRole('main')).toContainText(renamedFamilyName);
      await expect(guestPage.getByRole('main')).not.toContainText(familyName);
      await expect(guestPage.getByRole('button', { name: t('invite.submit') })).toBeVisible();
    });
  });

  // T054 · шаг 8 (AC-20, FR-031). А — member после шага 6. Расход лимитов: 0 × E-1, 0 × E-10.
  test('шаг 8 (AC-20, FR-031): А (member) на «/settings» видит процедуру удаления аккаунта; кнопки удаления нет', async ({
    openContext,
  }) => {
    const pageA = await openPage(openContext, ADMIN_STATE);
    await expectFamilyPage(pageA, renamedFamilyName);
    await expect(invitationsLink(pageA)).toHaveCount(0);

    await navigation(pageA)
      .getByRole('link', { name: t('nav.settings') })
      .click();
    await expectAccountDeletionProcedure(pageA);
  });

  // T031 · шаги 9–10 (AC-9, AC-10, FR-008). Расход лимитов: 0 × E-1, 0 × E-10; входов по
  // email: А — 1 (шаг 10).
  test('шаги 9–10 (AC-9, AC-10, FR-008): Б назначает А admin; А удаляет себя — /login; Б без А и без своих действий; вход А отклонён', async ({
    openContext,
  }) => {
    const pageA = await openPage(openContext, ADMIN_STATE);
    const pageB = await openPage(openContext, MEMBER_STATE);
    await expectFamilyPage(pageA, renamedFamilyName);
    await expectFamilyPage(pageB, renamedFamilyName);

    await test.step('шаг 9 (AC-9): Б назначает А admin; А удаляет себя с подтверждением — /login', async () => {
      await changeRoleIn(pageB, adminA.displayName, 'admin');

      // А видит свою роль admin после перезапроса E-2.
      await pageA.reload();
      const ownRow = memberRow(pageA, adminA.displayName);
      await expect(roleLabel(ownRow, 'admin')).toBeVisible();

      // F8 T055 · R-CHD-06 (AC-12, FR-025; US6 сценарий 5): А управляет детским профилем —
      // удаление себя отклонено; Б меняет управляющего на себя, затем удаление А проходит.
      await test.step('F8 R-CHD-06: удаление А самим собой — `409`, `errors.managesChildProfile`, А в списке', async () => {
        await action(ownRow, 'family.actions.remove').click();
        const refused = pageA.getByRole('alertdialog', {
          name: t('family.remove.confirmSelfTitle'),
        });
        await expect(refused).toBeVisible();
        const attempt = memberMutation(pageA, 'DELETE');
        await refused
          .getByRole('button', { name: t('family.remove.confirm'), exact: true })
          .click();
        expect((await attempt).status(), 'ответ E-12').toBe(409);
        await expect(refused).toHaveCount(0);
        await expect(pageA.getByRole('main').getByRole('alert')).toHaveText(
          t('errors.managesChildProfile'),
        );
        await expect(pageA).toHaveURL('/');
        await expect(ownRow).toBeVisible();
        await expect(membersList(pageA)).toHaveCount(2);
      });

      await test.step('F8 R-CHD-06: Б меняет управляющего на себя', async () => {
        await pageB.reload();
        await expectFamilyPage(pageB, renamedFamilyName);
        await expect(
          childRow(pageB, childName).getByText(managerLabel(adminA.displayName), { exact: true }),
        ).toBeVisible();
        await changeChildManagerInUi(pageB, childName, memberB.displayName);
      });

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
      await expectFamilyPage(pageB, renamedFamilyName);
      await expect(membersList(pageB)).toHaveCount(1);
      await expect(memberRow(pageB, adminA.displayName)).toHaveCount(0);
      await expectNoOwnAdminActions(pageB, memberB.displayName);
      // F8 R-CHD-06: детский профиль остаётся под управлением Б.
      await expect(
        childRow(pageB, childName).getByText(managerLabel(memberB.displayName), { exact: true }),
      ).toBeVisible();
    });

    await test.step('шаг 10 (AC-10): А входит с прежними email и паролем — сообщение неверного входа', async () => {
      await expectLoginPage(pageA);
      expect(await submitLogin(pageA, adminA.email, adminA.password)).toBe(401);
      await expect(pageA.getByRole('alert')).toHaveText(t('errors.invalidCredentials'));
      await expectLoginPage(pageA);
    });
  });
});
