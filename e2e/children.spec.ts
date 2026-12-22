import type { Locator, Page } from '@playwright/test';

import { expect, membersList, t, test, uniqueSuffix } from './support/app.ts';
import { readSharedFamily, SHARED_ADMIN_STATE } from './support/shared-family.ts';

// F8 · Детские профили (specs/007-child-profiles): сценарий research.md, R-14, на общей семье.
// admin общей семьи создаёт временный детский профиль с управляющим `parseMember2` (Б); блоки
// US2…US7 (T035, T043, T048, T055, T063) ведут его дальше и удаляют в конце. admin и `member`
// общей семьи управляющими не становятся. Постоянные детские профили — из `shared-family.setup.ts`.
//
// Расход лимитов (файл): 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1; у CH-1…CH-5 лимита нет.

const CHILDREN_API = '/api/family/children';

// Шаг 2 quickstart.md: U+202E внутри имени удаляется (AC-18, FR-006).
const childSuffix = uniqueSuffix();
const childInputName = `Ма\u202Eша-${childSuffix}`;
const childName = `Маша-${childSuffix}`;

// Временный детский профиль цепочки: переходит между тестами `serial` в памяти воркера.
let temporaryChild: { id: string; displayName: string } | undefined;

function childrenBlock(page: Page): Locator {
  return page
    .getByRole('main')
    .locator('section')
    .filter({ has: page.getByRole('heading', { level: 2, name: t('family.children.title') }) });
}

function childrenList(page: Page): Locator {
  return page
    .getByRole('main')
    .getByRole('list', { name: t('family.children.title'), exact: true });
}

function childRow(page: Page, displayName: string): Locator {
  return childrenList(page)
    .getByRole('listitem')
    .filter({ has: page.getByText(displayName, { exact: true }) });
}

function managerLabel(name: string): string {
  return t('family.children.managerName').replace('{{name}}', name);
}

function createForm(page: Page) {
  const block = childrenBlock(page);
  return {
    name: block.getByLabel(t('family.children.create.name'), { exact: true }),
    manager: block.getByLabel(t('family.children.create.manager'), { exact: true }),
    submit: block.getByRole('button', { name: t('family.children.create.submit'), exact: true }),
  };
}

async function openFamilyPage(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: t('family.title') })).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 2, name: t('family.children.title') }),
  ).toBeVisible();
}

test.describe.serial('F8 детские профили: временный профиль общей семьи (R-14)', () => {
  test.use({ storageState: SHARED_ADMIN_STATE });

  // T028 · US1 — шаги 2, 3 quickstart.md. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14,
  // 0 × G-1.
  test('US1 шаги 2–3 (AC-1, AC-15, AC-18, SC-001, US1 сценарий 6): admin создаёт детский профиль с управляющим parseMember2 за ≤ 3 действия; имя без U+202E; в списке участников ребёнка нет; пустое имя и 81 символ — ошибка под полем, профиль не создан', async ({
    page,
  }) => {
    const { parseMember2 } = readSharedFamily();
    const created: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === CHILDREN_API) {
        created.push(request.url());
      }
    });

    await openFamilyPage(page);
    const form = createForm(page);

    await test.step('шаг 3 (US1 сценарий 6, FR-006): пустое имя — ошибка под полем, запроса CH-2 нет', async () => {
      await form.submit.click();
      await expect(form.name).toHaveAttribute('aria-invalid', 'true');
      await expect(form.name).toHaveAccessibleDescription(t('family.children.errors.nameRequired'));
      await expect(form.name).toBeFocused();
      expect(created, 'запросы CH-2').toEqual([]);
    });

    await test.step('шаг 3 (US1 сценарий 6, FR-006): имя из 81 символа — ошибка под полем, профиль не создан', async () => {
      const longName = `Д${childSuffix}`.padEnd(81, 'я');
      expect(longName).toHaveLength(81);
      await form.name.fill(longName);
      await form.submit.click();
      await expect(form.name).toHaveAttribute('aria-invalid', 'true');
      await expect(form.name).toHaveAccessibleDescription(t('errors.validation.too_big'));
      expect(created, 'запросы CH-2').toEqual([]);
      await expect(childRow(page, longName)).toHaveCount(0);
    });

    await test.step('шаг 2 (AC-1, AC-18, SC-001): имя «Ма‮ша-…», управляющий parseMember2 — 3 действия', async () => {
      const response = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === 'POST' &&
          new URL(candidate.url()).pathname === CHILDREN_API,
      );
      // Действие 1 — имя, 2 — управляющий, 3 — «Добавить» (SC-001: ≤ 3).
      await form.name.fill(childInputName);
      await form.manager.selectOption({ label: parseMember2.displayName });
      await form.submit.click();

      const answer = await response;
      expect(answer.status(), 'ответ CH-2').toBe(201);
      const body = (await answer.json()) as {
        id: string;
        displayName: string;
        manager: { displayName: string };
      };
      expect(body.displayName, 'имя ребёнка без U+202E (AC-18)').toBe(childName);
      expect(body.manager.displayName).toBe(parseMember2.displayName);
      temporaryChild = { id: body.id, displayName: body.displayName };
      expect(created, 'запросы CH-2').toHaveLength(1);
    });

    await test.step('шаг 2 (AC-1, AC-18, FR-028): в блоке «Детские профили» — имя без U+202E и «Управляющий: parseMember2»', async () => {
      const row = childRow(page, childName);
      await expect(row).toHaveCount(1);
      await expect(
        row.getByText(managerLabel(parseMember2.displayName), { exact: true }),
      ).toBeVisible();
      const name = row.getByText(childName, { exact: true });
      expect(await name.textContent(), 'в имени нет U+202E').toBe(childName);
      await expect(form.name).toHaveValue('');
      await expect(form.name).not.toHaveAttribute('aria-invalid');
    });

    await test.step('шаг 2 (AC-15, FR-002): в списке участников ребёнка нет', async () => {
      await expect(membersList(page).filter({ hasText: childName })).toHaveCount(0);
      // После обновления страницы — то же: детский профиль сохранён, участником не стал.
      await openFamilyPage(page);
      await expect(childRow(page, childName)).toHaveCount(1);
      await expect(
        childRow(page, childName).getByText(managerLabel(parseMember2.displayName), {
          exact: true,
        }),
      ).toBeVisible();
      await expect(membersList(page).filter({ hasText: childName })).toHaveCount(0);
      await expect(membersList(page).filter({ hasText: parseMember2.displayName })).toHaveCount(1);
    });

    expect(temporaryChild?.id, 'идентификатор временного детского профиля для US2…US7').toEqual(
      expect.any(String),
    );
  });
});
