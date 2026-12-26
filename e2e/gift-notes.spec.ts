import type { Page } from '@playwright/test';

import { expectNoViolations } from './support/a11y.ts';
import { expect, expectNoHorizontalScroll, t, test, uniqueSuffix } from './support/app.ts';
import {
  readSharedFamily,
  SHARED_PARSE_MEMBER_1_STATE,
  SHARED_PARSE_MEMBER_2_STATE,
} from './support/shared-family.ts';
import {
  createWishlistViaApi,
  deleteWishlistsViaApi,
  familyProfileIdViaApi,
  listItems,
  shareWishlistViaApi,
} from './support/wishlists.ts';

// F16 · Идеи подарков (specs/016-gift-notes). Автор — `parseMember2`, владелец вишлиста —
// `parseMember1` общей семьи: `accessOwner` не подходит, его имя меняет `access.spec.ts` US6 в
// другом воркере. Сценарий удаляет свои идеи, имена и вишлист в `finally`.
//
// Расход лимитов (файл): 0 × E-1, 0 × E-10, 0 × B-1, 0 × G-1; W-6 — ответ подменён;
// у `parseMember1` 2 × L-12, 2 × L-5.

const PRODUCT_URL = 'https://shop.example.test/ski';
const IMAGE_URL = 'https://cdn.example.test/ski.svg';
const IMAGE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#3a7"/></svg>';

const recipientField = (page: Page) =>
  page.getByRole('combobox', { name: t('giftNotes.recipients.label') });
const ideas = (page: Page) => page.getByRole('region', { name: t('giftNotes.ideas.title') });

async function cleanUp(page: Page, titles: string[], names: string[]) {
  await page.evaluate(
    async ({ titles, names }) => {
      const read = async (path: string) =>
        await (await fetch(path, { credentials: 'include' })).json();
      const { notes } = (await read('/api/gift-notes')) as {
        notes: { id: string; title: string }[];
      };
      const saved = (await read('/api/gift-notes/recipients')) as {
        names: { id: string; name: string }[];
      };
      const paths = [
        ...notes.filter(({ title }) => titles.includes(title)).map(({ id }) => id),
        ...saved.names.filter(({ name }) => names.includes(name)).map(({ id }) => `names/${id}`),
      ];
      for (const path of paths) {
        await fetch(`/api/gift-notes/${path}`, { method: 'DELETE', credentials: 'include' });
      }
    },
    { titles, names },
  );
}

test.use({ storageState: SHARED_PARSE_MEMBER_2_STATE });

test('US1, US2, US3, US4: идея по ссылке для двоих, имя запомнено, «Ваши идеи» в вишлисте, владелец их не видит', async ({
  page,
  openContext,
}) => {
  const suffix = uniqueSuffix();
  const title = `Лыжи ${suffix}`;
  const changed = `Лыжи беговые ${suffix}`;
  const friend = `Коллега ${suffix}`;
  const ownerContext = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
  const owner = await ownerContext.newPage();
  await owner.goto('/wishlists');
  await page.goto('/wishes');
  const { parseMember1, parseMember2 } = readSharedFamily();
  const ownerName = parseMember1.displayName;
  const authorId = await familyProfileIdViaApi(owner, parseMember2.displayName);
  const wishlist = await createWishlistViaApi(owner, `Вишлист ${suffix}`);

  try {
    await shareWishlistViaApi(owner, wishlist.id, [authorId]);
    // Идей для владельца нет — блока нет (AC-5).
    const loaded = page.waitForResponse(/\/api\/gift-notes\/for-wishlist\//);
    await page.goto(`/shared/${wishlist.id}`);
    expect((await loaded).status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(ideas(page)).toHaveCount(0);

    await page.route(IMAGE_URL, (route) =>
      route.fulfill({ contentType: 'image/svg+xml', body: IMAGE_SVG }),
    );
    await page.route('**/api/wishes/parse', (route) =>
      route.fulfill({
        json: {
          status: 'success',
          title,
          price: null,
          currency: null,
          imageUrl: IMAGE_URL,
          store: 'shop.example.test',
        },
      }),
    );
    await page.getByRole('link', { name: t('nav.giftNotes'), exact: true }).click();
    await page.getByRole('link', { name: t('giftNotes.list.create'), exact: true }).click();
    await page.getByLabel(t('giftNotes.form.url'), { exact: true }).pressSequentially(PRODUCT_URL);
    await page.keyboard.press('Tab');
    await expect(page.getByLabel(t('giftNotes.form.title'), { exact: true })).toBeFocused();
    await expect(page.getByLabel(t('giftNotes.form.title'), { exact: true })).toHaveValue(title);
    await expect(page.locator(`form img[src="${IMAGE_URL}"]`)).toBeVisible();

    await recipientField(page).click();
    await page
      .getByRole('option', { name: `${ownerName} ${t('giftNotes.recipients.inFamily')}` })
      .click();
    await expect(recipientField(page)).toBeFocused();
    await page.keyboard.type(friend);
    await page.keyboard.press('Enter');
    await expectNoViolations(page);
    await page.getByRole('button', { name: t('giftNotes.form.save') }).click();

    await expect(page).toHaveURL('/gift-notes');
    const row = listItems(page).filter({ hasText: title });
    await expect(row).toContainText(`${ownerName}, ${friend}`);
    await expect(row.getByRole('link', { name: PRODUCT_URL })).toHaveAttribute('href', PRODUCT_URL);
    await expect(row.locator(`img[src="${IMAGE_URL}"]`)).toBeVisible();
    await expectNoViolations(page);

    // AC-3: имя не из семьи подсказано в следующей идее. Подсказки выбираются с клавиатуры.
    await page.getByRole('link', { name: t('giftNotes.list.create'), exact: true }).click();
    await recipientField(page).fill(friend.toUpperCase());
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('option', { name: friend, exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expectNoViolations(page);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('list', { name: t('giftNotes.recipients.selected') })).toHaveText(
      new RegExp(friend),
    );

    // AC-4: блок в вишлисте: картинка, название — ссылка на товар.
    await page.goto(`/shared/${wishlist.id}`);
    await expect(ideas(page).getByRole('link', { name: title, exact: true })).toHaveAttribute(
      'href',
      PRODUCT_URL,
    );
    await expect(ideas(page).locator(`img[src="${IMAGE_URL}"]`)).toBeVisible();
    await expectNoViolations(page);

    // US1.5: изменение из списка; картинка остаётся.
    await page.goto('/gift-notes');
    await row.getByRole('link', { name: t('giftNotes.list.edit'), exact: true }).click();
    await page.getByLabel(t('giftNotes.form.title'), { exact: true }).fill(changed);
    await page.getByRole('button', { name: t('giftNotes.form.save') }).click();
    await expect(listItems(page).filter({ hasText: changed })).toHaveCount(1);
    await expect(
      listItems(page).filter({ hasText: changed }).locator(`img[src="${IMAGE_URL}"]`),
    ).toBeVisible();

    // AC-6: владелец вишлиста идеи не видит.
    await owner.goto(`/wishlists/${wishlist.id}`);
    await expect(owner.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
    await owner.waitForLoadState('networkidle');
    await expect(ideas(owner)).toHaveCount(0);
    await owner.goto('/gift-notes');
    await expect(owner.getByText(t('giftNotes.list.private'))).toBeVisible();
    await owner.waitForLoadState('networkidle');
    await expect(owner.getByText(changed)).toHaveCount(0);

    // US1.5, AC-8: удаление идеи с подтверждением; «Забыть» имя.
    await listItems(page)
      .filter({ hasText: changed })
      .getByRole('button', { name: t('giftNotes.list.delete') })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: t('giftNotes.delete.confirm') })
      .click();
    await expect(page.getByText(changed)).toHaveCount(0);
    const forget = page.getByRole('button', {
      name: t('giftNotes.names.forgetLabel').replace('{{name}}', friend),
    });
    await forget.click();
    await expect(forget).toHaveCount(0);
  } finally {
    await cleanUp(page, [title, changed], [friend]);
    await deleteWishlistsViaApi(owner, [wishlist.id]);
  }
});

test('FR-007: 360 px — список, форма с подсказками и блок без горизонтальной прокрутки', async ({
  page,
  openContext,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const suffix = uniqueSuffix();
  const title = `${'Оченьдлинноеназвание'.repeat(8)} ${suffix}`;
  const more = [1, 2, 3].map((index) => `Идея ${index} ${suffix}`);
  const longName = `${'Длинноеимя'.repeat(5)}${suffix}`;
  const ownerContext = await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE });
  const owner = await ownerContext.newPage();
  await owner.goto('/wishlists');
  const { parseMember1, parseMember2 } = readSharedFamily();
  const ownerName = parseMember1.displayName;
  await page.goto('/wishes');
  const ownerId = await familyProfileIdViaApi(page, ownerName);
  const authorId = await familyProfileIdViaApi(owner, parseMember2.displayName);
  const wishlist = await createWishlistViaApi(owner, `Вишлист 360 ${suffix}`);

  try {
    await shareWishlistViaApi(owner, wishlist.id, [authorId]);
    await page.goto('/gift-notes/new');
    await page.getByLabel(t('giftNotes.form.title'), { exact: true }).fill(title);
    await recipientField(page).fill(longName);
    await expect(page.getByRole('listbox')).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.keyboard.press('Enter');
    await recipientField(page).click();
    await page
      .getByRole('option', { name: `${ownerName} ${t('giftNotes.recipients.inFamily')}` })
      .click();
    await expectNoHorizontalScroll(page);
    await page.getByRole('button', { name: t('giftNotes.form.save') }).click();
    await expect(listItems(page).filter({ hasText: title })).toHaveCount(1);
    await expectNoHorizontalScroll(page);

    await page.goto(`/shared/${wishlist.id}`);
    await expect(ideas(page).getByRole('listitem')).toHaveCount(1);
    await expectNoHorizontalScroll(page);

    // US3.5: идей больше, чем помещается, — прокручивается ряд, в том числе с клавиатуры.
    await page.evaluate(
      async ({ titles, profileId }) => {
        for (const extra of titles) {
          await fetch('/api/gift-notes', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: extra, recipients: [{ profileId }] }),
          });
        }
      },
      { titles: more, profileId: ownerId },
    );
    await page.reload();
    await expect(ideas(page).getByRole('listitem')).toHaveCount(1 + more.length);
    await expectNoHorizontalScroll(page);
    const strip = ideas(page).getByRole('group');
    await strip.focus();
    await page.keyboard.press('ArrowRight');
    await expect
      .poll(() =>
        strip.evaluate((element) => (element as unknown as { scrollLeft: number }).scrollLeft),
      )
      .toBeGreaterThan(0);
    await expectNoViolations(page);
  } finally {
    await cleanUp(page, [title, ...more], [longName]);
    await deleteWishlistsViaApi(owner, [wishlist.id]);
  }
});
