import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import {
  createInvitation,
  expect,
  expectFamilyPage,
  membersList,
  openSecretLink,
  readSecretLink,
  t,
  test,
  uniqueSuffix,
} from './support/app.ts';
import {
  readSharedFamily,
  SHARED_ADMIN_STATE,
  SHARED_EMPTY_POOL_STATE,
} from './support/shared-family.ts';
import { createWishViaApi, poolItems } from './support/wishes.ts';
import {
  createWishlistFixture,
  deleteWishlistFixture,
  listItems,
  type WishlistFixture,
} from './support/wishlists.ts';

// T073 · N-UX-02: страницы гостя — `/register`, `/login`, `/invite` (действующий и
// недействительный токен), `/reset-password` — и страницы с сессией — `/`, `/invitations`,
// `/settings` — без нарушений WCAG 2.1 AA уровней serious и critical.
// T053 · F2, R-16, SC-011: `/wishes` пустой и с желаниями, `/wishes/new` с ошибками полей,
// `/wishes/:wishId` с диалогом удаления, `/wishes/:wishId/edit`.
// F4 T078 · R-20, SC-011: `/wishlists` пустой и с вишлистами, `/wishlists/new` с ошибкой поля и
// раскрытым «Новое событие», `/wishlists/:id`, `/wishlists/:id/add`, `/wishes/:wishId` с блоком
// «Вишлисты», `/events` пустой и с событиями, `/events/new`, диалоги удаления вишлиста и события.
// Расход лимитов: 0 × E-1, 0 × E-10 (приглашения создаёт admin общей семьи, их не принимают;
// участник с пустым пулом создан в `setup`, его E-10 учтён там).

const WCAG_21_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const BLOCKING = new Set(['serious', 'critical']);
// Токен, которого нет в БД: формат допустим, приглашения и ссылки сброса с ним не существует.
const UNKNOWN_TOKEN = 'e2e-unknown-token';

// В отчёт попадают правило, уровень и селекторы узлов; адрес страницы с токеном — нет (C14).
async function expectNoBlockingViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  const blocking = violations
    .filter((violation) => BLOCKING.has(violation.impact ?? ''))
    .map((violation) => ({
      rule: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.map((node) => node.target.join(' ')),
    }));
  expect(blocking).toEqual([]);
}

test('N-UX-02: «/register» — без нарушений serious и critical, в том числе с ошибками полей', async ({
  page,
}) => {
  await page.goto('/register');
  await expect(page.getByRole('heading', { level: 1, name: t('register.title') })).toBeVisible();
  await expectNoBlockingViolations(page);

  // Пустая форма отклоняется до запроса: E-1 не расходуется.
  await page.getByRole('button', { name: t('register.submit') }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expectNoBlockingViolations(page);
});

test('N-UX-02: «/login» — без нарушений serious и critical', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { level: 1, name: t('login.title') })).toBeVisible();
  await expectNoBlockingViolations(page);
});

test('N-UX-02: «/invite» с действующим токеном — без нарушений serious и critical', async ({
  page,
  openContext,
}) => {
  const adminPage = await (await openContext({ storageState: SHARED_ADMIN_STATE })).newPage();
  await adminPage.goto('/invitations');
  const link = await createInvitation(adminPage);

  await openSecretLink(page, link);
  await expect(page.getByRole('heading', { level: 1, name: t('invite.title') })).toBeVisible();
  await expect(page.getByRole('button', { name: t('invite.submit') })).toBeVisible();
  await expectNoBlockingViolations(page);
});

test('N-UX-02: «/invite» с недействительным токеном — без нарушений serious и critical', async ({
  page,
}) => {
  await page.goto(`/invite#${UNKNOWN_TOKEN}`);
  await expect(page.getByRole('heading', { level: 1, name: t('invite.title') })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(t('errors.invitationInvalid'));
  await expectNoBlockingViolations(page);
});

test('N-UX-02: «/reset-password» — без нарушений serious и critical: форма и отказ без токена', async ({
  page,
}) => {
  // Страница токен при открытии не проверяет: форма показана для любого непустого фрагмента.
  await page.goto(`/reset-password#${UNKNOWN_TOKEN}`);
  await expect(
    page.getByRole('heading', { level: 1, name: t('resetPassword.title') }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: t('resetPassword.submit') })).toBeVisible();
  await expectNoBlockingViolations(page);

  await page.goto('about:blank');
  await page.goto('/reset-password');
  await expect(page.getByRole('alert')).toHaveText(t('errors.resetLinkInvalid'));
  await expectNoBlockingViolations(page);
});

test.describe('admin общей семьи', () => {
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('N-UX-02: «/» — без нарушений serious и critical, в том числе с панелью ссылки сброса', async ({
    page,
  }) => {
    const { admin } = readSharedFamily();
    await page.goto('/');
    await expectFamilyPage(page, admin.familyName);
    await expect(membersList(page).first()).toBeVisible();
    await expectNoBlockingViolations(page);

    // admin выпускает ссылку для своего профиля: чужие сценарии её не используют,
    // сессии она не завершает.
    await membersList(page)
      .filter({ hasText: admin.displayName })
      .getByRole('button', { name: t('family.reset.action') })
      .click();
    await readSecretLink(page, t('family.reset.linkLabel'));
    await expectNoBlockingViolations(page);
  });

  test('N-UX-02: «/invitations» — без нарушений serious и critical: список, панель ссылки, диалог отзыва', async ({
    page,
  }) => {
    await page.goto('/invitations');
    await expect(
      page.getByRole('heading', { level: 1, name: t('invitations.title') }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: t('invitations.create') })).toBeVisible();
    await expectNoBlockingViolations(page);

    await createInvitation(page);
    const rows = page.getByRole('main').getByRole('listitem');
    await expect(rows.first()).toBeVisible();
    await expectNoBlockingViolations(page);

    // Диалог только открывается: в общей семье есть приглашения других сценариев.
    await rows
      .first()
      .getByRole('button', { name: t('invitations.revoke'), exact: true })
      .click();
    const dialog = page.getByRole('alertdialog', { name: t('invitations.revokeConfirm.title') });
    await expect(dialog).toBeVisible();
    await expectNoBlockingViolations(page);
    await dialog.getByRole('button', { name: t('invitations.revokeConfirm.cancel') }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('N-UX-02: «/settings» — без нарушений serious и critical', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: t('settings.title') })).toBeVisible();
    await expect(page.getByLabel(t('settings.language'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});

test.describe('F2: участник общей семьи с пустым пулом', () => {
  // T053. Профиль из `setup`; желаний под ним не создают.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_EMPTY_POOL_STATE });

  test('SC-011, N-UX-02: «/wishes» пустой — без нарушений serious и critical', async ({ page }) => {
    await page.goto('/wishes');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
    ).toBeVisible();
    await expect(page.getByText(t('wishes.pool.empty'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});

test.describe('F2: admin общей семьи', () => {
  // T053. Желание сценария — W-2 из контекста страницы; пул admin делят сценарии.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('SC-011, N-UX-02: «/wishes» с желаниями — без нарушений serious и critical', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    await page.goto('/');
    const wish = await createWishViaApi(page, {
      title: `a11y пул ${suffix}`,
      url: `https://example.test/a11y?run=${suffix}`,
      price: '1500.50',
      currency: 'AED',
    });

    await page.goto('/wishes');
    await expect(
      poolItems(page).getByRole('link', { name: wish.title, exact: true }),
    ).toBeVisible();
    await expectNoBlockingViolations(page);
  });

  test('SC-011, N-UX-02: «/wishes/new» — без нарушений serious и critical, в том числе с ошибками полей', async ({
    page,
  }) => {
    await page.goto('/wishes/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.new.title') }),
    ).toBeVisible();
    await expectNoBlockingViolations(page);

    // Ошибки трёх полей; форма отклоняется до запроса: желание не создаётся.
    await page.getByLabel(t('wishes.form.title'), { exact: true }).fill('   ');
    await page.getByLabel(t('wishes.form.url'), { exact: true }).fill('ftp://example.test');
    await page.getByLabel(t('wishes.form.price'), { exact: true }).fill('100');
    await page.getByRole('button', { name: t('wishes.form.save') }).click();
    await expect(page.getByLabel(t('wishes.form.title'), { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(page.getByLabel(t('wishes.form.currency'), { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(page).toHaveURL('/wishes/new');
    await expectNoBlockingViolations(page);
  });

  test('SC-011, N-UX-02: «/wishes/:wishId» — без нарушений serious и critical, в том числе с диалогом удаления', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    await page.goto('/');
    const wish = await createWishViaApi(page, {
      title: `a11y желание ${suffix}`,
      description: 'Описание желания',
      url: `https://example.test/a11y-view?run=${suffix}`,
      price: '99.90',
      currency: 'EUR',
    });

    await page.goto(`/wishes/${wish.id}`);
    await expect(page.getByRole('heading', { level: 1, name: wish.title })).toBeVisible();
    await expectNoBlockingViolations(page);

    // Диалог только открывается и закрывается отменой.
    await page
      .getByRole('main')
      .getByRole('button', { name: t('wishes.view.delete'), exact: true })
      .click();
    const dialog = page.getByRole('alertdialog', { name: t('wishes.delete.confirmTitle') });
    await expect(dialog).toBeVisible();
    await expectNoBlockingViolations(page);
    await dialog.getByRole('button', { name: t('wishes.delete.cancel'), exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('SC-011, N-UX-02: «/wishes/:wishId/edit» — без нарушений serious и critical', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    await page.goto('/');
    const wish = await createWishViaApi(page, {
      title: `a11y изменение ${suffix}`,
      description: 'Описание желания',
      url: `https://example.test/a11y-edit?run=${suffix}`,
      price: '10',
      currency: 'USD',
    });

    await page.goto(`/wishes/${wish.id}/edit`);
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishes.edit.title') }),
    ).toBeVisible();
    await expect(page.getByLabel(t('wishes.form.title'), { exact: true })).toHaveValue(wish.title);
    await expectNoBlockingViolations(page);
  });
});

test.describe('F4: участник общей семьи с пустым пулом', () => {
  // T078. Профиль из `setup`: вишлистов и событий у него нет, сценарии их не создают.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_EMPTY_POOL_STATE });

  test('SC-011, N-UX-02: «/wishlists» и «/events» пустые — без нарушений serious и critical', async ({
    page,
  }) => {
    await page.goto('/wishlists');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishlists.list.title') }),
    ).toBeVisible();
    await expect(page.getByText(t('wishlists.list.empty'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);

    await page.goto('/events');
    await expect(
      page.getByRole('heading', { level: 1, name: t('events.list.title') }),
    ).toBeVisible();
    await expect(page.getByText(t('events.list.empty'), { exact: true })).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});

test.describe('F4: admin общей семьи', () => {
  // T078. Желание, событие и вишлист сценария — W-2, EV-2, L-2, L-7; удаляются в конце (R-1
  // ревью: пул admin делят сценарии). Проверки не опираются на первую страницу пула.
  // Расход лимитов: 0 × E-1, 0 × E-10.
  test.use({ storageState: SHARED_ADMIN_STATE });

  test('SC-011, N-UX-02: вишлисты, вишлист, пул для выбора, желание с блоком «Вишлисты», события и диалоги удаления — без нарушений serious и critical', async ({
    page,
  }) => {
    const suffix = uniqueSuffix();
    await page.goto('/');
    let fixture: Partial<WishlistFixture> = {};

    try {
      fixture = await createWishlistFixture(page, {
        wish: { title: `a11y в вишлисте ${suffix}`, price: '99.90', currency: 'EUR' },
        event: `a11y событие ${suffix}`,
        wishlist: `a11y вишлист ${suffix}`,
      });
      const { wish, event, wishlist } = fixture as WishlistFixture;

      await test.step('«/wishlists» с вишлистами', async () => {
        await page.goto('/wishlists');
        await expect(
          listItems(page).getByRole('link', { name: wishlist.title, exact: true }),
        ).toBeVisible();
        await expectNoBlockingViolations(page);
      });

      await test.step('«/wishlists/:id» с событием и желанием; диалог удаления', async () => {
        await page.goto(`/wishlists/${wishlist.id}`);
        await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
        await expect(page.getByRole('main')).toContainText(event.title);
        await expect(
          listItems(page).getByRole('link', { name: wish.title, exact: true }),
        ).toBeVisible();
        await expectNoBlockingViolations(page);

        await page
          .getByRole('main')
          .getByRole('button', { name: t('wishlists.view.delete'), exact: true })
          .click();
        const dialog = page.getByRole('alertdialog', { name: t('wishlists.delete.confirmTitle') });
        await expect(dialog).toBeVisible();
        await expectNoBlockingViolations(page);
        await dialog
          .getByRole('button', { name: t('wishlists.delete.cancel'), exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
      });

      await test.step('«/wishlists/:id/add»', async () => {
        await page.goto(`/wishlists/${wishlist.id}/add`);
        await expect(
          page.getByRole('heading', { level: 1, name: t('wishlists.add.title') }),
        ).toBeVisible();
        await expect(page.getByRole('main').getByRole('checkbox').first()).toBeVisible();
        await expectNoBlockingViolations(page);
      });

      await test.step('«/wishes/:wishId» с блоком «Вишлисты»', async () => {
        await page.goto(`/wishes/${wish.id}`);
        await expect(page.getByRole('heading', { level: 1, name: wish.title })).toBeVisible();
        await expect(
          page.getByRole('main').getByRole('checkbox', { name: wishlist.title, exact: true }),
        ).toBeChecked();
        await expectNoBlockingViolations(page);
      });

      await test.step('«/events» с событиями; диалог удаления', async () => {
        await page.goto('/events');
        const item = listItems(page).filter({ hasText: event.title });
        await expect(item).toHaveCount(1);
        await expectNoBlockingViolations(page);

        await item.getByRole('button', { name: t('events.list.delete'), exact: true }).click();
        const dialog = page.getByRole('alertdialog', { name: t('events.delete.confirmTitle') });
        await expect(dialog).toBeVisible();
        await expectNoBlockingViolations(page);
        await dialog.getByRole('button', { name: t('events.delete.cancel'), exact: true }).click();
        await expect(dialog).toHaveCount(0);
      });
    } finally {
      await deleteWishlistFixture(page, fixture);
    }
  });

  test('SC-011, N-UX-02: «/wishlists/new» с ошибкой поля и раскрытым «Новое событие», «/events/new» — без нарушений serious и critical', async ({
    page,
  }) => {
    await page.goto('/wishlists/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('wishlists.new.title') }),
    ).toBeVisible();
    await page
      .getByLabel(t('wishlists.form.event'), { exact: true })
      .selectOption({ label: t('wishlists.form.newEvent') });
    await expect(page.getByRole('group', { name: t('wishlists.form.newEvent') })).toBeVisible();
    // Название из пробелов отклоняется до запроса: вишлист и событие не создаются.
    await page.getByLabel(t('wishlists.form.title'), { exact: true }).fill('   ');
    await page.getByRole('button', { name: t('wishlists.form.save') }).click();
    await expect(page.getByLabel(t('wishlists.form.title'), { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(page).toHaveURL('/wishlists/new');
    await expectNoBlockingViolations(page);

    await page.goto('/events/new');
    await expect(
      page.getByRole('heading', { level: 1, name: t('events.new.title') }),
    ).toBeVisible();
    await expectNoBlockingViolations(page);
  });
});
