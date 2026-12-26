import type { Page } from '@playwright/test';

import { expectNoViolations } from './support/a11y.ts';
import { expect, expectNoHorizontalScroll, t, test } from './support/app.ts';
import { SHARED_ADMIN_STATE } from './support/shared-family.ts';

// F13 (specs/014-google-sign-in): экраны входа через Google. Ключа Google в e2e нет, поэтому GO-1,
// GO-2 и страница Google подменяются; путь через сервер проверяют тесты API
// (`apps/api/src/modules/google/routes.test.ts`). Лимиты не расходуются.

const GOOGLE_PAGE = 'https://accounts.google.com/o/oauth2/v2/auth';

async function stubStatus(page: Page, status: { available: boolean; linked: boolean }) {
  await page.route('**/api/google', (route) => route.fulfill({ json: status }));
}

async function expectScreenOk(page: Page) {
  await expectNoViolations(page);
  await expectNoHorizontalScroll(page);
}

test.use({ viewport: { width: 360, height: 740 } });

test('F13 US2, FR-011: отказ на «/login», уход на страницу Google и возврат «Назад»', async ({
  page,
}) => {
  await stubStatus(page, { available: true, linked: false });
  await page.route('**/api/google/sign-in', (route) =>
    route.fulfill({ json: { url: `${GOOGLE_PAGE}?state=e2e` } }),
  );
  await page.route(`${GOOGLE_PAGE}**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Google</h1>' }),
  );

  await page.goto('/login?google=not_linked');
  await expect(page.getByRole('alert')).toHaveText(t('login.google.notLinked'));
  await expect(page).toHaveURL('/login');
  const button = page.getByRole('button', { name: t('login.google.submit') });
  await expect(button).toBeVisible();
  await expectScreenOk(page);

  await button.click();
  await expect(page).toHaveURL(`${GOOGLE_PAGE}?state=e2e`);
  await page.goBack();
  await button.click();
  await expect(page).toHaveURL(`${GOOGLE_PAGE}?state=e2e`);
});

test('F13 US3: Google не настроен — кнопки на «/login» нет', async ({ page }) => {
  const status = page.waitForResponse('**/api/google');
  await page.goto('/login');
  expect(await (await status).json()).toEqual({ available: false, linked: false });

  await expect(page.getByRole('button', { name: t('login.submit') })).toBeVisible();
  await expect(page.getByRole('button', { name: t('login.google.submit') })).toHaveCount(0);
});

test.describe('участник', () => {
  test.use({ storageState: SHARED_ADMIN_STATE });

  for (const linked of [false, true]) {
    test(`F13 US1, FR-011: «/settings», Google ${linked ? 'привязан' : 'не привязан, адрес другой'}`, async ({
      page,
    }) => {
      await stubStatus(page, { available: true, linked });
      await page.goto(linked ? '/settings' : '/settings?google=other_email');

      const name = t(linked ? 'settings.google.unlink' : 'settings.google.link');
      await expect(page.getByRole('button', { name })).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(linked ? 0 : 1);
      await expect(page).toHaveURL('/settings');
      await expectScreenOk(page);
    });
  }

  test('F13 FR-008: загрузка после входа через Google чистит адрес и сообщает соседней вкладке', async ({
    page,
  }) => {
    await page.goto('/settings');
    await page.evaluate(`{
      const channel = new BroadcastChannel('family-wishlist.session');
      channel.onmessage = ({ data }) => { document.title = 'signal:' + data; };
    }`);
    const signedIn = await page.context().newPage();
    await signedIn.goto('/?google=signed_in');

    await expect(signedIn).toHaveURL('/');
    await expect(page).toHaveTitle('signal:changed');
  });
});
