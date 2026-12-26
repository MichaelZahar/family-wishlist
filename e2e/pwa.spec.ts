import type { Locator, Page } from '@playwright/test';

import { expectNoViolations, tabTo } from './support/a11y.ts';
import { expect, expectNoHorizontalScroll, routeProfileLanguage, t, test } from './support/app.ts';
import { translate, type Language } from './support/i18n.ts';
import { SHARED_ADMIN_STATE } from './support/shared-family.ts';

// F11 (specs/013-pwa/spec.md): страница без связи, навигация на телефоне и на компьютере.
// Данных сценарии не создают. Расход лимитов: 0 × E-1, 0 × E-10, 0 × G-.
// `pnpm dev` service worker не регистрирует (FR-005): сценарий регистрирует `/sw.js` сам (R-10).

test.use({ storageState: SHARED_ADMIN_STATE });

const TABS = ['nav.wishes', 'nav.wishlists', 'nav.shared', 'nav.feed'] as const;
const MENU_LINKS = ['nav.giftNotes', 'nav.events', 'nav.invitations', 'nav.settings'] as const;

function navigation(page: Page, language: Language) {
  const nav = page.getByRole('navigation', { name: translate(language, 'nav.label') });
  // Имя вкладки может дополнять счётчик, поэтому — по началу имени.
  const link = (key: string) =>
    nav.getByRole('link', { name: new RegExp(`^${translate(language, key)}`) });
  const menu = nav.getByRole('button', { name: translate(language, 'nav.menu'), exact: true });
  const signOut = nav.getByRole('button', { name: translate(language, 'nav.signOut') });
  return { nav, link, menu, signOut };
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('элемент скрыт');
  return box;
}

test('F11 US2.1, US2.2, SC-001, R-PWA-05: без связи — «Нет подключения», в хранилище 3 файла; связь вернулась — тот же адрес с фрагментом', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await page.evaluate(`navigator.serviceWorker.register('/sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(() => navigator.serviceWorker.controller ?? new Promise((resolve) => {
      navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
    })).then(() => undefined)`);
  // Работа со связью: страницы и API идут через установленный service worker.
  await page.goto('/wishes');
  await expect(page.getByRole('heading', { level: 1, name: t('wishes.pool.title') })).toBeVisible();

  await context.setOffline(true);
  await expect(page.getByRole('alert')).toHaveText(t('offline.notice'));
  await page.goto('/settings#fragment');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('offline.title'));
  await expect(page.getByRole('button')).toHaveText([t('offline.retry')]);
  // Стиль страницы — из хранилища.
  await expect(page.getByRole('main')).toHaveCSS('max-width', '640px');
  await expectNoViolations(page);

  const stored = await page.evaluate<string[]>(`(async () => {
    const paths = [];
    for (const name of await caches.keys()) {
      for (const { url } of await (await caches.open(name)).keys()) paths.push(new URL(url).pathname);
    }
    return paths.sort();
  })()`);
  expect(stored).toEqual(['/offline.css', '/offline.html', '/offline.js']);

  await context.setOffline(false);
  await expect(page.getByRole('heading', { level: 1, name: t('settings.title') })).toBeVisible();
  await expect(page).toHaveURL('/settings#fragment');
});

test.describe('телефон', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  for (const language of ['ru', 'en'] as const) {
    test(`F11 US3.1, US3.2, AC-7, SC-002, FR-009 (${language}): вкладки внизу видны при прокрутке, остальное — под «Меню»`, async ({
      page,
    }) => {
      await routeProfileLanguage(page, language);
      await page.route('**/api/feed/count', (route) => route.fulfill({ json: { count: 120 } }));
      await page.goto('/settings');
      const { nav, link, menu, signOut } = navigation(page, language);
      // Число панель не растягивает и доступное имя не ломает.
      await expect(
        nav.getByRole('link', {
          name: new RegExp(`^${translate(language, 'nav.feed')}, 120 `),
        }),
      ).toBeVisible();
      await expect(menu).toBeVisible();

      const header = await boxOf(page.getByRole('banner'));
      expect(header.height, 'шапка ≤ 25% экрана').toBeLessThanOrEqual(740 / 4);

      await page.evaluate('window.scrollTo(0, document.body.scrollHeight)');
      for (const key of TABS) {
        const tab = link(key);
        await expect(tab).toBeInViewport({ ratio: 1 });
        const { height, y } = await boxOf(tab);
        expect(height, `${key}: зона нажатия`).toBeGreaterThanOrEqual(44);
        expect(y, `${key}: внизу экрана`).toBeGreaterThan(740 - 100);
        // Значок, одна строка подписи и отступы — не выше 57 px; вторая строка панель растянула бы.
        expect(height, `${key}: подпись в одну строку`).toBeLessThanOrEqual(57);
        const overflow = await tab.evaluate(
          (element) =>
            (element as unknown as { scrollWidth: number }).scrollWidth -
            (element as unknown as { clientWidth: number }).clientWidth,
        );
        expect(overflow, `${key}: подпись помещается`).toBeLessThanOrEqual(0);
      }
      // Низ страницы панелью не закрыт (FR-008).
      // Повтор: блоки настроек догружаются и удлиняют страницу.
      await expect(async () => {
        await page.evaluate('window.scrollTo(0, document.body.scrollHeight)');
        const content = await boxOf(page.getByRole('main'));
        const bar = await boxOf(link('nav.wishes'));
        expect(content.y + content.height).toBeLessThanOrEqual(bar.y);
      }).toPass({ timeout: 5_000 });

      for (const key of MENU_LINKS) await expect(link(key)).toBeHidden();
      await expect(signOut).toBeHidden();
      await menu.click();
      for (const key of MENU_LINKS) {
        await expect(link(key)).toBeVisible();
        expect((await boxOf(link(key))).height, key).toBeGreaterThanOrEqual(44);
      }
      await expect(signOut).toBeVisible();
      await expectNoHorizontalScroll(page);
      await expectNoViolations(page);

      await link('nav.events').click();
      await expect(page).toHaveURL('/events');
      await expect(link('nav.events')).toBeHidden();
      await expect(menu).toBeFocused();
      // Подмена E-2 дожидается ответа: иначе он обрывается вместе со сценарием.
      await page.unrouteAll({ behavior: 'wait' });
    });
  }

  test('F11 FR-008, US3.2: с клавиатуры — «Меню», Esc; элемент с фокусом не закрыт панелью', async ({
    page,
  }) => {
    await page.goto('/settings');
    const { link, menu } = navigation(page, 'ru');
    const language = page.getByLabel(t('settings.language'), { exact: true });
    await expect(language).toBeVisible();
    await tabTo(page, menu, '«Меню»');
    await page.keyboard.press('Enter');
    await expect(link('nav.events')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(link('nav.events')).toBeHidden();
    await expect(menu).toBeFocused();

    // Низкое окно: поле ниже края, браузер прокручивает к нему.
    await page.setViewportSize({ width: 360, height: 400 });
    await tabTo(page, language, 'язык');
    const field = await boxOf(language);
    expect(field.y + field.height).toBeLessThanOrEqual((await boxOf(link('nav.wishes'))).y);
  });
});

test('F11 US3.3, AC-8: от 640 px все пункты — в шапке, «Меню» нет', async ({ page }) => {
  for (const width of [640, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    await page.goto('/wishes');
    const { link, menu, signOut } = navigation(page, 'ru');
    const header = await boxOf(page.getByRole('banner'));
    for (const key of [...TABS, ...MENU_LINKS]) {
      const { y, height } = await boxOf(link(key));
      expect(y + height, `${key} в шапке при ${String(width)} px`).toBeLessThanOrEqual(
        header.y + header.height,
      );
    }
    await expect(signOut).toBeVisible();
    await expect(menu).toBeHidden();
  }
});
