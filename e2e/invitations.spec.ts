import type { Locator, Page } from '@playwright/test';

import {
  acceptInvitation,
  createInvitation,
  describeSecretLink,
  expect,
  expectFamilyPage,
  membersList,
  openSecretLink,
  registerFamily,
  secretToken,
  signOut,
  t,
  test,
  uniqueAccount,
  uniqueFamilyName,
  watchTokenInRequestUrls,
} from './support/app.ts';

// T057 · User Story 3 · quickstart.md, шаги 3–7 (AC-2…AC-5, R-AUTH-06, SC-003, SC-011).
// F7 T043 (specs/005-admin-panel, research.md, R-10; C11): история заменяет список действующих
// (FR-041) — использованное и отозванное приглашения остаются записями в своём состоянии.
// Два контекста браузера: А — admin, Б — приглашённый.
// Расход лимитов: 1 × E-1 (чистая семья: счётчики участников и приглашений), 1 × E-10.

const DAY_MS = 24 * 60 * 60 * 1000;
// SC-003, SC-011: число действий с главного экрана.
const MAX_ACTIONS = 3;

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

// Счётчик настоящих кликов на странице; обнуляется полной загрузкой (`page.goto`).
const CLICK_COUNTER = `
  window.__e2eClicks = 0;
  window.addEventListener('click', (event) => {
    if (event.isTrusted) window.__e2eClicks += 1;
  }, true);
`;

async function clicksSinceLoad(page: Page): Promise<number> {
  return page.evaluate<number>('window.__e2eClicks');
}

function navigation(page: Page) {
  return page.getByRole('navigation', { name: t('nav.label') });
}

function invitationRows(page: Page) {
  return page.getByRole('main').getByRole('listitem');
}

// Состояние записи истории (FR-020): строка ровно с подписью состояния.
function historyStatus(row: Locator, status: 'active' | 'used' | 'revoked') {
  return row.getByText(t(`invitations.history.status.${status}`), { exact: true });
}

// Дата записи истории по подписи поля: `invitations.history.usedAt`, `revokedAt`.
function historyTime(row: Locator, key: 'usedAt' | 'revokedAt') {
  return row.locator('p', { hasText: t(`invitations.history.${key}`) }).getByRole('time');
}

async function expectRecentTime(time: Locator) {
  await expect(time).toHaveCount(1);
  const value = Date.parse((await time.getAttribute('datetime')) ?? '');
  expect(Math.abs(Date.now() - value)).toBeLessThan(5 * 60 * 1000);
}

async function expectInvalidInvitation(page: Page) {
  await expect(page).toHaveURL(/\/invite(#.*)?$/);
  await expect(page.getByRole('heading', { level: 1, name: t('invite.title') })).toBeVisible();
  // FR-009: подсказка запросить новое приглашение у администратора; формы нет.
  await expect(page.getByRole('alert')).toHaveText(t('errors.invitationInvalid'));
  await expect(page.getByRole('button', { name: t('invite.submit') })).toHaveCount(0);
  await expect(page.getByLabel(t('invite.email'), { exact: true })).toHaveCount(0);
}

test('AC-2…AC-5, R-AUTH-06, SC-003, SC-011: приглашение создаётся, принимается один раз и отзывается; member приглашениями не управляет', async ({
  page,
  context,
  baseURL,
  openContext,
}) => {
  const admin = uniqueAccount('inv-admin');
  const member = uniqueAccount('inv-member');
  const familyName = uniqueFamilyName();

  await context.addInitScript(CLICK_COUNTER);
  await registerFamily(page, admin, familyName);
  await expect(membersList(page)).toHaveCount(1);

  const first =
    await test.step('quickstart, шаг 3 (AC-2, FR-036, SC-003): admin создаёт приглашение за ≤ 3 клика с «/»', async () => {
      await page.goto('/');
      await expectFamilyPage(page, familyName);

      await navigation(page)
        .getByRole('link', { name: t('nav.invitations') })
        .click();
      await expect(page).toHaveURL('/invitations');
      await expect(
        page.getByRole('heading', { level: 1, name: t('invitations.title') }),
      ).toBeVisible();
      // F7 FR-027: пустая история.
      await expect(page.getByText(t('invitations.history.empty'), { exact: true })).toBeVisible();

      const link = await createInvitation(page);
      expect(await clicksSinceLoad(page)).toBeLessThanOrEqual(MAX_ACTIONS);

      // ADR-007: токен — во фрагменте, не в query.
      expect(describeSecretLink(link, baseURL)).toEqual({
        sameOrigin: true,
        pathname: '/invite',
        hasQuery: false,
        hasTokenInFragment: true,
      });

      // В истории одна запись «действует»: дата создания и срок 7 дней (FR-006, F7 FR-020).
      const rows = invitationRows(page);
      await expect(rows).toHaveCount(1);
      await expect(historyStatus(rows, 'active')).toBeVisible();
      await expect(rows).toContainText(t('invitations.history.createdAt'));
      await expect(rows).toContainText(t('invitations.history.expiresAt'));
      const times = rows.getByRole('time');
      await expect(times).toHaveCount(2);
      const createdAt = Date.parse((await times.nth(0).getAttribute('datetime')) ?? '');
      const expiresAt = Date.parse((await times.nth(1).getAttribute('datetime')) ?? '');
      expect(expiresAt - createdAt).toBe(7 * DAY_MS);
      expect(Math.abs(Date.now() - createdAt)).toBeLessThan(5 * 60 * 1000);

      // FR-038: в списке ссылки и токена нет. Сравнение — `boolean`, токен в вывод не попадает.
      const rowText = await rows.innerText();
      expect(rowText.includes(secretToken(link))).toBe(false);
      await expect(rows.getByRole('link')).toHaveCount(0);

      // «Скопировать ссылку» кладёт в буфер обмена ту же ссылку.
      await page.getByRole('button', { name: t('invitations.copy') }).click();
      await expect(page.getByRole('main').getByRole('status')).toHaveText(t('invitations.copied'));
      const clipboard = await page.evaluate<string>('navigator.clipboard.readText()');
      expect(clipboard === link.url).toBe(true);

      return link;
    });

  const memberPage = await (await openContext()).newPage();
  const tokenLeaks = watchTokenInRequestUrls(memberPage, first);

  await test.step('quickstart, шаг 4 (AC-3): приглашённый регистрируется по ссылке и видит семью admin; роль — участник', async () => {
    await openSecretLink(memberPage, first);
    await expect(memberPage.getByRole('main')).toContainText(familyName);
    await acceptInvitation(memberPage, member, familyName);

    const members = membersList(memberPage);
    await expect(members).toHaveCount(2);
    const own = members.filter({ hasText: member.displayName });
    await expect(own).toHaveCount(1);
    await expect(own).toContainText(t('family.roles.member'));
    await expect(own).not.toContainText(t('family.roles.admin'));
    const owner = members.filter({ hasText: admin.displayName });
    await expect(owner).toHaveCount(1);
    await expect(owner).toContainText(t('family.roles.admin'));

    // FR-023: member ссылку сброса не выпускает. Email не показывается (N-PRV-03).
    await expect(memberPage.getByRole('button', { name: t('family.reset.action') })).toHaveCount(0);
    await expect(memberPage.locator('body')).not.toContainText(member.email);
    await expect(memberPage.locator('body')).not.toContainText(admin.email);

    // Сессия начата: перезагрузка оставляет участника в семье.
    await memberPage.reload();
    await expectFamilyPage(memberPage, familyName);

    // ADR-007: токен ушёл только в теле `POST`.
    expect(tokenLeaks()).toBe(0);
  });

  await test.step('AC-3, F7 FR-020, FR-041: admin видит двух участников; использованное приглашение — запись «использовано» с именем вступившего', async () => {
    await page.goto('/');
    await expectFamilyPage(page, familyName);
    await expect(membersList(page)).toHaveCount(2);
    await expect(membersList(page).filter({ hasText: member.displayName })).toContainText(
      t('family.roles.member'),
    );

    await page.goto('/invitations');
    const rows = invitationRows(page);
    await expect(rows).toHaveCount(1);
    await expect(historyStatus(rows, 'used')).toBeVisible();
    await expect(historyStatus(rows, 'active')).toHaveCount(0);
    await expect(rows).toContainText(`${t('invitations.history.usedBy')} ${member.displayName}`);
    await expectRecentTime(historyTime(rows, 'usedAt'));
    // FR-025: отозвать можно только действующее.
    await expect(
      rows.getByRole('button', { name: t('invitations.revoke'), exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText(t('invitations.history.empty'), { exact: true })).toHaveCount(0);
  });

  await test.step('quickstart, шаг 6 (AC-5, FR-037): member не видит пункт приглашений; раздел «/invitations» недоступен', async () => {
    const invitationRequests: string[] = [];
    memberPage.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/api/invitations')) invitationRequests.push(request.method());
    });

    await memberPage.goto('/');
    await expectFamilyPage(memberPage, familyName);
    const nav = navigation(memberPage);
    await expect(nav.getByRole('link', { name: t('nav.settings') })).toBeVisible();
    await expect(nav.getByRole('link', { name: t('nav.invitations') })).toHaveCount(0);

    await memberPage.goto('/invitations');
    await expect(memberPage.getByRole('main').getByRole('alert')).toHaveText(t('errors.forbidden'));
    await expect(memberPage.getByRole('button', { name: t('invitations.create') })).toHaveCount(0);
    await expect(invitationRows(memberPage)).toHaveCount(0);
    await expect(nav.getByRole('link', { name: t('nav.invitations') })).toHaveCount(0);
    // FR-012, FR-037: интерфейс member запросов к приглашениям не делает.
    expect(invitationRequests).toEqual([]);
  });

  const second =
    await test.step('quickstart, шаг 7 (R-AUTH-06, SC-011): admin создаёт второе приглашение и отзывает его за ≤ 3 клика с «/»', async () => {
      const link = await createInvitation(page);
      expect(describeSecretLink(link, baseURL).hasTokenInFragment).toBe(true);
      expect(secretToken(link) === secretToken(first)).toBe(false);
      // Новое приглашение — первым (F7 AC-13); использованное остаётся ниже.
      await expect(invitationRows(page)).toHaveCount(2);
      await expect(historyStatus(invitationRows(page).nth(0), 'active')).toBeVisible();
      await expect(historyStatus(invitationRows(page).nth(1), 'used')).toBeVisible();

      await page.goto('/');
      await expectFamilyPage(page, familyName);
      await navigation(page)
        .getByRole('link', { name: t('nav.invitations') })
        .click();
      await invitationRows(page)
        .getByRole('button', { name: t('invitations.revoke'), exact: true })
        .click();
      const dialog = page.getByRole('alertdialog', { name: t('invitations.revokeConfirm.title') });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: t('invitations.revokeConfirm.confirm') }).click();

      // F7 FR-025: запись сразу в состоянии «отозвано» с датой отзыва; «Отозвать» у неё нет.
      await expect(dialog).toHaveCount(0);
      const expectRevoked = async () => {
        const rows = invitationRows(page);
        await expect(rows).toHaveCount(2);
        await expect(historyStatus(rows.nth(0), 'revoked')).toBeVisible();
        await expectRecentTime(historyTime(rows.nth(0), 'revokedAt'));
        await expect(historyStatus(rows.nth(1), 'used')).toBeVisible();
        await expect(historyStatus(rows, 'active')).toHaveCount(0);
        await expect(
          rows.getByRole('button', { name: t('invitations.revoke'), exact: true }),
        ).toHaveCount(0);
      };
      await expectRevoked();
      expect(await clicksSinceLoad(page)).toBeLessThanOrEqual(MAX_ACTIONS);

      // Отзыв сохранён на сервере, а не только в кеше web.
      await page.reload();
      await expectRevoked();

      return link;
    });

  await signOut(memberPage);

  await test.step('quickstart, шаг 5 (AC-4): использованная ссылка после выхода — отказ с подсказкой обратиться к администратору', async () => {
    await openSecretLink(memberPage, first);
    await expectInvalidInvitation(memberPage);
  });

  await test.step('quickstart, шаг 7 (R-AUTH-06, N-SEC-06): отозванная ссылка — тот же отказ', async () => {
    await openSecretLink(memberPage, second);
    await expectInvalidInvitation(memberPage);
  });

  await test.step('AC-4: по недействительным ссылкам аккаунт не создан — участников по-прежнему двое', async () => {
    await page.goto('/');
    await expectFamilyPage(page, familyName);
    await expect(membersList(page)).toHaveCount(2);
  });
});
