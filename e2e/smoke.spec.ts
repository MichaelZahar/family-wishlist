import { expect, test } from '@playwright/test';

import { translate } from './support/i18n.ts';

test('API и БД отвечают через прокси', async ({ request }) => {
  const health = await request.get('/api/health');
  expect(health.status()).toBe(200);
  expect(await health.json()).toEqual({ status: 'ok' });
});

test.describe('гость, английский браузер', () => {
  test.use({ locale: 'en-US' });

  test('AC-6: главная перенаправляет гостя на /login', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL('/login');
    await expect(
      page.getByRole('heading', { level: 1, name: translate('en', 'login.title') }),
    ).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
});

test.describe('гость, русский браузер', () => {
  test.use({ locale: 'ru-RU' });

  test('N-UX-04: русский браузер видит русский интерфейс', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL('/login');
    await expect(
      page.getByRole('heading', { level: 1, name: translate('ru', 'login.title') }),
    ).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  });
});
