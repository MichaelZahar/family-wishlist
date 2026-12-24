import type { Locator, Page } from '@playwright/test';

import {
  expect,
  membersList,
  openSecretLink,
  readSecretLink,
  t,
  uniqueSuffix,
  type SecretLink,
} from './support/app.ts';
import {
  changeChildManagerInUi,
  childCreateForm,
  childrenList,
  childRow,
  deleteChildIfPresentViaApi,
  managerLabel,
  profilePath,
  renameChildViaApi,
} from './support/children.ts';
import {
  CLIPBOARD_PERMISSIONS,
  FULL_PAGE,
  pasteUrl,
  routeLinkImages,
  test,
  urlField,
  waitForParse,
} from './support/link-pages.ts';
import {
  readSharedFamily,
  SHARED_ACCESS_OWNER_STATE,
  SHARED_ADMIN_STATE,
  SHARED_EMPTY_POOL_STATE,
  SHARED_PARSE_MEMBER_1_STATE,
  SHARED_PARSE_MEMBER_2_STATE,
} from './support/shared-family.ts';
import { createWishesViaApi, poolItems } from './support/wishes.ts';
import {
  eventDateText,
  familyProfileIdViaApi,
  listEventsViaApi,
  listItems,
  listWishlistsViaApi,
  localDate,
  wishlistWishItems,
} from './support/wishlists.ts';

// F8 · Детские профили (specs/007-child-profiles): сценарий research.md, R-14, на общей семье.
// admin общей семьи создаёт временный детский профиль с управляющим `parseMember2` (Б); блоки
// US2…US7 (T035, T043, T048, T055, T063) ведут его дальше и удаляют в конце; с US6 (T055)
// управляющий — `accessOwner`. admin и `member` общей семьи управляющими не становятся.
// Постоянные детские профили — из `shared-family.setup.ts`; US8 (T066) — отдельный тест вне
// цепочки, только их строки на «Семья».
//
// Расход лимитов (файл): 0 × E-1, 0 × E-10, 1 × W-6 (`accessOwner`, US6), 1 × L-14 (`parseMember2`,
// US5), ≤ 3 × G-1 (US5, US6, US7); US8 (T066) — 0; у CH-1…CH-5 лимита нет. Временный детский профиль удаляет US7
// (T063); упал раньше — `afterAll` (очистка семьи прогона: ≤ 20 детских профилей при повторе CI).

const CHILDREN_API = '/api/family/children';

// Шаг 2 quickstart.md: U+202E внутри имени удаляется (AC-18, FR-006).
const childSuffix = uniqueSuffix();
const childInputName = `Ма\u202Eша-${childSuffix}`;
const childName = `Маша-${childSuffix}`;

// Временный детский профиль цепочки: переходит между тестами `serial` в памяти воркера.
let temporaryChild: { id: string; displayName: string } | undefined;

// Вишлист ребёнка из US4 (T043) с привязкой к событию ребёнка: остаётся для US5 (T048).
let childWishlist: { id: string; title: string; eventTitle: string } | undefined;

// Ссылка вишлиста ребёнка, выпущенная `parseMember2` в US5 (T048): активна для US6 (T055).
// Только в памяти воркера; в вывод и файлы не попадает (C14).
let childShareLink: SecretLink | undefined;

async function openFamilyPage(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: t('family.title') })).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 2, name: t('family.children.title') }),
  ).toBeVisible();
}

// US2: переключатель профиля в шапке (`<header>`, вне `<nav>`) и метка «Профиль: <имя>» в `main`
// (R-11, R-17; FR-008, FR-009).
function switcher(page: Page): Locator {
  return page
    .getByRole('banner')
    .getByRole('combobox', { name: t('profiles.switcher.label'), exact: true });
}

function ownOptionText(name: string): string {
  return t('profiles.switcher.own').replace('{{name}}', name);
}

function profileLabelText(name: string): string {
  return t('profiles.label').replace('{{name}}', name);
}

function profileLabel(page: Page, name: string): Locator {
  return page.getByRole('main').getByText(profileLabelText(name), { exact: true });
}

// Любая метка профиля: текст начинается с «Профиль: ».
function anyProfileLabel(page: Page): Locator {
  const prefix = t('profiles.label').split('{{name}}')[0] ?? '';
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return page.getByText(new RegExp(`^${escaped}`));
}

function navigation(page: Page): Locator {
  return page.getByRole('navigation', { name: t('nav.label') });
}

function urlPattern(path: string): RegExp {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^[^?#]*${escaped}$`);
}

const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

// Пул открыт и CH-1 получен: переключатель и метка уже отрисованы, если они есть.
async function openPoolWithChildren(page: Page, path: string) {
  const children = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && new URL(response.url()).pathname === CHILDREN_API,
  );
  await page.goto(path);
  expect((await children).status(), 'ответ CH-1').toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: t('wishes.pool.title') })).toBeVisible();
}

// Форма `…/wishes/new` открыта; сохраняет желание и возвращает ответ W-2 с заголовком запроса.
async function saveWish(page: Page, title: string) {
  const response = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === 'POST' &&
      new URL(candidate.url()).pathname === '/api/wishes',
  );
  await page.getByLabel(t('wishes.form.title'), { exact: true }).fill(title);
  await page.getByRole('button', { name: t('wishes.form.save') }).click();
  const answer = await response;
  expect(answer.status(), 'ответ W-2').toBe(201);
  const body = (await answer.json()) as { id: string };
  return { id: body.id, profileHeader: answer.request().headers()['x-profile-id'] };
}

// W-5 из контекста страницы; `profileId` — желание детского профиля (`X-Profile-Id`). Желания
// только что созданы шагом: ожидается `204`, `404` — ошибка области профиля.
async function deleteWishesInProfile(
  page: Page,
  wishes: readonly { id: string; profileId?: string }[],
) {
  const statuses = await page.evaluate(
    async (items) => {
      const result: number[] = [];
      for (const item of items) {
        const response = await fetch(`/api/wishes/${encodeURIComponent(item.id)}`, {
          method: 'DELETE',
          credentials: 'include',
          headers: item.profileId === undefined ? {} : { 'X-Profile-Id': item.profileId },
        });
        result.push(response.status);
      }
      return result;
    },
    [...wishes],
  );
  for (const status of statuses) {
    expect(status, 'ответ W-5 `DELETE /api/wishes/:wishId`').toBe(204);
  }
}

function poolLink(page: Page, title: string): Locator {
  return poolItems(page).getByRole('link', { name: title, exact: true });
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
    const form = childCreateForm(page);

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

  // T035 · US2 — шаги 1, 4, 6–8, 10 quickstart.md (R-13, R-14, P-15). Управляющий — `parseMember2`;
  // желания ребёнка остаются для US4. Желание в своём пуле `parseMember2` (US2 сценарий 8)
  // удаляется в `finally`. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1.
  test('US2 шаги 1, 4, 6–8, 10 (AC-4, FR-008…FR-010, FR-040, FR-041, SC-002, US2 сценарии 5, 7–9): у admin и участников без управления переключателя нет; parseMember2 выбирает ребёнка за ≤ 2 действия и ведёт его пул вручную; адрес хранит профиль; «Открытые мне», «Семья», «Настройки» — свои; чужой адрес пула ребёнка — свой пул и «Профиль недоступен»', async ({
    page,
    openContext,
  }) => {
    const child = temporaryChild;
    if (!child) throw new Error('временный детский профиль не создан блоком US1');
    const { accessOwner, accessOwnerChild, parseMember2, parseMember2Child } = readSharedFamily();
    const run = uniqueSuffix();
    const childPool = profilePath(child.id, 'wishes');
    const firstTitle = `Желание ребёнка 1 ${run}`;
    const firstRenamed = `Желание ребёнка 1 изменено ${run}`;
    const secondTitle = `Желание ребёнка 2 ${run}`;
    const ownTabTitle = `Желание вкладки своего профиля ${run}`;
    const childTabTitle = `Желание вкладки ребёнка ${run}`;

    await test.step('шаг 1 (US2 сценарий 5, FR-008, FR-009): admin, участники без управления — переключателя и метки нет', async () => {
      const sessions = [
        { name: 'admin', page },
        {
          name: 'parseMember1',
          page: await (await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })).newPage(),
        },
        {
          name: 'emptyPoolMember',
          page: await (await openContext({ storageState: SHARED_EMPTY_POOL_STATE })).newPage(),
        },
      ];
      for (const session of sessions) {
        await openPoolWithChildren(session.page, '/wishes');
        await expect(
          session.page.getByRole('banner').getByRole('combobox'),
          `переключатель у ${session.name}`,
        ).toHaveCount(0);
        await expect(anyProfileLabel(session.page), `метка у ${session.name}`).toHaveCount(0);
      }
    });

    const managerContext = await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE });
    const managerPage = await managerContext.newPage();
    await managerPage.goto('/');
    const ownProfileId = await familyProfileIdViaApi(managerPage, parseMember2.displayName);

    try {
      await test.step('шаг 4 (AC-1, FR-008, FR-009, SC-002): parseMember2 выбирает ребёнка — 1 действие; адрес `/profiles/<id>/wishes`, метка с именем ребёнка', async () => {
        await openPoolWithChildren(managerPage, '/wishes');
        const select = switcher(managerPage);
        await expect(select).toBeVisible();
        await expect(select).toHaveValue(ownProfileId);
        await expect(select.locator('option')).toHaveText([
          ownOptionText(parseMember2.displayName),
          parseMember2Child.displayName,
          child.displayName,
        ]);
        await expect(profileLabel(managerPage, parseMember2.displayName)).toBeVisible();

        // Действие 1 (SC-002: ≤ 2): выбор ребёнка в нативном `<select>`.
        await select.selectOption({ label: child.displayName });
        await expect(managerPage).toHaveURL(urlPattern(childPool));
        await expect(
          managerPage.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
        ).toBeVisible();
        await expect(select).toHaveValue(child.id);
        await expect(profileLabel(managerPage, child.displayName)).toBeVisible();
        await expect(profileLabel(managerPage, parseMember2.displayName)).toHaveCount(0);
      });

      let firstPath = '';
      await test.step('шаг 5 (AC-4, FR-012): два желания вручную в пуле ребёнка, первое изменено, второе удалено', async () => {
        for (const title of [firstTitle, secondTitle]) {
          await managerPage
            .getByRole('main')
            .getByRole('link', { name: t('wishes.pool.create') })
            .click();
          await expect(managerPage).toHaveURL(urlPattern(profilePath(child.id, 'wishes/new')));
          await expect(
            managerPage.getByRole('heading', { level: 1, name: t('wishes.new.title') }),
          ).toBeVisible();
          const saved = await saveWish(managerPage, title);
          expect(saved.profileHeader, 'X-Profile-Id запроса W-2').toBe(child.id);
          await expect(managerPage).toHaveURL(urlPattern(childPool));
          await expect(poolLink(managerPage, title)).toBeVisible();
          await expect(profileLabel(managerPage, child.displayName)).toBeVisible();
        }

        await poolLink(managerPage, firstTitle).click();
        await expect(managerPage).toHaveURL(
          new RegExp(`^[^?#]*/profiles/${child.id}/wishes/${UUID_SOURCE}$`),
        );
        await expect(
          managerPage.getByRole('heading', { level: 1, name: firstTitle }),
        ).toBeVisible();
        await expect(profileLabel(managerPage, child.displayName)).toBeVisible();
        await managerPage
          .getByRole('main')
          .getByRole('link', { name: t('wishes.view.edit'), exact: true })
          .click();
        await expect(managerPage).toHaveURL(
          new RegExp(`^[^?#]*/profiles/${child.id}/wishes/${UUID_SOURCE}/edit$`),
        );
        await managerPage.getByLabel(t('wishes.form.title'), { exact: true }).fill(firstRenamed);
        await managerPage.getByRole('button', { name: t('wishes.form.save') }).click();
        await expect(
          managerPage.getByRole('heading', { level: 1, name: firstRenamed }),
        ).toBeVisible();
        await expect(managerPage).toHaveURL(
          new RegExp(`^[^?#]*/profiles/${child.id}/wishes/${UUID_SOURCE}$`),
        );
        firstPath = new URL(managerPage.url()).pathname;

        await navigation(managerPage)
          .getByRole('link', { name: t('nav.wishes') })
          .click();
        await expect(managerPage).toHaveURL(urlPattern(childPool));
        await poolLink(managerPage, secondTitle).click();
        await expect(
          managerPage.getByRole('heading', { level: 1, name: secondTitle }),
        ).toBeVisible();
        await managerPage
          .getByRole('main')
          .getByRole('button', { name: t('wishes.view.delete'), exact: true })
          .first()
          .click();
        const dialog = managerPage.getByRole('alertdialog', {
          name: t('wishes.delete.confirmTitle'),
        });
        await dialog.getByRole('button', { name: t('wishes.delete.confirm'), exact: true }).click();
        await expect(managerPage).toHaveURL(urlPattern(childPool));
        await expect(poolLink(managerPage, firstRenamed)).toBeVisible();
        await expect(managerPage.getByRole('main')).not.toContainText(secondTitle);
        await expect(managerPage.getByRole('main')).not.toContainText(firstTitle);
      });

      await test.step('шаг 5 (AC-4): свой пул parseMember2 желаний ребёнка не содержит', async () => {
        await switcher(managerPage).selectOption({
          label: ownOptionText(parseMember2.displayName),
        });
        await expect(managerPage).toHaveURL(urlPattern('/wishes'));
        await expect(
          managerPage.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
        ).toBeVisible();
        await expect(profileLabel(managerPage, parseMember2.displayName)).toBeVisible();
        const main = managerPage.getByRole('main');
        await expect(main).not.toContainText(firstRenamed);
        await expect(main).not.toContainText(firstTitle);
        await expect(main).not.toContainText(secondTitle);
      });

      await test.step('шаг 6 (FR-041, US2 сценарий 7): обновление страницы и адрес желания в новой странице — профиль ребёнка, метка, желание открыто', async () => {
        await managerPage.goto(firstPath);
        await expect(
          managerPage.getByRole('heading', { level: 1, name: firstRenamed }),
        ).toBeVisible();
        await managerPage.reload();
        await expect(
          managerPage.getByRole('heading', { level: 1, name: firstRenamed }),
        ).toBeVisible();
        await expect(managerPage).toHaveURL(urlPattern(firstPath));
        await expect(switcher(managerPage)).toHaveValue(child.id);
        await expect(profileLabel(managerPage, child.displayName)).toBeVisible();

        const copied = managerPage.url();
        const secondPage = await managerContext.newPage();
        await secondPage.goto(copied);
        await expect(
          secondPage.getByRole('heading', { level: 1, name: firstRenamed }),
        ).toBeVisible();
        await expect(secondPage).toHaveURL(urlPattern(firstPath));
        await expect(switcher(secondPage)).toHaveValue(child.id);
        await expect(profileLabel(secondPage, child.displayName)).toBeVisible();
        await secondPage.close();
      });

      await test.step('шаг 7 (FR-041, US2 сценарий 8): две страницы `accessOwner` — свой пул и пул постоянного ребёнка; желание каждой — в пуле своей страницы', async () => {
        // От `accessOwner`, не `parseMember2`: первую строку пула `parseMember2` проверяет
        // `link-parsing.spec.ts` US2 (`expectFirstInPool`) в другом воркере. Позицию, первую строку
        // и пустоту пула `accessOwner` и его постоянного ребёнка сценарии не проверяют. Оба
        // желания удаляются сразу после проверки: постоянный ребёнок общий для прогона.
        const ownerContext = await openContext({ storageState: SHARED_ACCESS_OWNER_STATE });
        const ownPage = await ownerContext.newPage();
        const childPage = await ownerContext.newPage();
        const ownerChildPool = profilePath(accessOwnerChild.id, 'wishes');
        const created: { id: string; profileId?: string }[] = [];
        try {
          await ownPage.goto('/wishes/new');
          await expect(
            ownPage.getByRole('heading', { level: 1, name: t('wishes.new.title') }),
          ).toBeVisible();
          await childPage.goto(profilePath(accessOwnerChild.id, 'wishes/new'));
          await expect(
            childPage.getByRole('heading', { level: 1, name: t('wishes.new.title') }),
          ).toBeVisible();

          const own = await saveWish(ownPage, ownTabTitle);
          created.push({ id: own.id });
          expect(own.profileHeader, 'X-Profile-Id W-2 своей страницы').toBeUndefined();
          const childWish = await saveWish(childPage, childTabTitle);
          created.push({ id: childWish.id, profileId: accessOwnerChild.id });
          expect(childWish.profileHeader, 'X-Profile-Id W-2 страницы ребёнка').toBe(
            accessOwnerChild.id,
          );

          await ownPage.reload();
          await expect(ownPage).toHaveURL(urlPattern('/wishes'));
          await expect(poolLink(ownPage, ownTabTitle)).toBeVisible();
          await expect(ownPage.getByRole('main')).not.toContainText(childTabTitle);
          await expect(profileLabel(ownPage, accessOwner.displayName)).toBeVisible();

          await childPage.reload();
          await expect(childPage).toHaveURL(urlPattern(ownerChildPool));
          await expect(poolLink(childPage, childTabTitle)).toBeVisible();
          await expect(childPage.getByRole('main')).not.toContainText(ownTabTitle);
          await expect(profileLabel(childPage, accessOwnerChild.displayName)).toBeVisible();
        } finally {
          await deleteWishesInProfile(ownPage, created.splice(0));
        }
      });

      await test.step('шаг 8 (FR-009, FR-010, FR-040): из профиля ребёнка «Открытые мне», «Семья», «Настройки» — страницы parseMember2; затем свой пул с меткой parseMember2', async () => {
        const nav = navigation(managerPage);
        const pages = [
          {
            // Счётчик напоминаний F15 дополняет имя: у parseMember2 он бывает во время прогона.
            link: nav.getByRole('link', {
              name: new RegExp(`^${t('nav.shared').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
            }),
            url: '/shared',
            heading: t('shared.list.title'),
          },
          {
            // «Семья» — бренд, ссылка на `/` (contracts/api.md F1, «Страницы web»).
            link: nav.locator('a[href="/"]'),
            url: '/',
            heading: t('family.title'),
          },
          {
            link: nav.getByRole('link', { name: t('nav.settings'), exact: true }),
            url: '/settings',
            heading: t('settings.title'),
          },
        ];
        for (const target of pages) {
          await openPoolWithChildren(managerPage, childPool);
          await expect(profileLabel(managerPage, child.displayName)).toBeVisible();
          await target.link.click();
          await expect(managerPage).toHaveURL(urlPattern(target.url));
          await expect(
            managerPage.getByRole('heading', { level: 1, name: target.heading }),
          ).toBeVisible();
          await expect(switcher(managerPage)).toHaveValue(ownProfileId);
        }
        // Последней открыта «Настройки»: имя и язык — parseMember2.
        await expect(
          managerPage.getByLabel(t('settings.displayName'), { exact: true }),
        ).toHaveValue(parseMember2.displayName);
        await expect(managerPage.getByLabel(t('settings.language'), { exact: true })).toHaveValue(
          'ru',
        );
        await expect(managerPage.locator('html')).toHaveAttribute('lang', 'ru');

        await nav.getByRole('link', { name: t('nav.wishes'), exact: true }).click();
        await expect(managerPage).toHaveURL(urlPattern('/wishes'));
        await expect(profileLabel(managerPage, parseMember2.displayName)).toBeVisible();
        await expect(switcher(managerPage)).toHaveValue(ownProfileId);
        await expect(managerPage.getByRole('main')).not.toContainText(firstRenamed);
      });

      await test.step('шаг 10 (US2 сценарий 9, FR-033): parseMember1 открывает адрес пула ребёнка — свой пул и «Профиль недоступен»', async () => {
        const otherPage = await (
          await openContext({ storageState: SHARED_PARSE_MEMBER_1_STATE })
        ).newPage();
        await otherPage.goto(childPool);
        await expect(otherPage).toHaveURL(urlPattern('/wishes'));
        await expect(
          otherPage.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
        ).toBeVisible();
        await expect(
          otherPage.getByRole('status').filter({ hasText: t('profiles.unavailable') }),
        ).toBeVisible();
        const main = otherPage.getByRole('main');
        await expect(main).not.toContainText(firstRenamed);
        await expect(otherPage.locator('body')).not.toContainText(child.displayName);
        await expect(otherPage.getByRole('banner').getByRole('combobox')).toHaveCount(0);
      });
    } finally {
      await managerContext.close();
    }
  });

  // T043 · US4 — шаг 9 quickstart.md (R-14). Управляющий `parseMember2` в профиле временного
  // ребёнка: 3 желания ребёнка — W-2 с `X-Profile-Id`; событие, вишлист с привязкой к нему и
  // добавление желаний — в интерфейсе. Свои пул, вишлисты и события `parseMember2` не меняются:
  // первую строку его пула проверяет `link-parsing.spec.ts` (`expectFirstInPool`). Вишлист и событие
  // ребёнка остаются для US5; удаляются с ребёнком (CH-5, T063).
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1.
  test('US4 шаг 9 (AC-5, FR-013, FR-014): parseMember2 в профиле ребёнка создаёт событие «День рождения …», вишлист с привязкой к нему и добавляет 3 желания ребёнка; вишлист и событие — на страницах ребёнка, на своих страницах parseMember2 их нет', async ({
    openContext,
  }) => {
    const child = temporaryChild;
    if (!child) throw new Error('временный детский профиль не создан блоком US1');
    const { parseMember2 } = readSharedFamily();
    const run = uniqueSuffix();
    const eventTitle = `День рождения ${child.displayName} ${run}`;
    const wishlistTitle = `Вишлист ребёнка ${run}`;
    const eventDate = localDate({ years: 1 });
    const wishTitles = [1, 2, 3].map(
      (index) => `Желание для вишлиста ребёнка ${String(index)} ${run}`,
    );

    const managerContext = await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE });
    const page = await managerContext.newPage();
    try {
      await page.goto('/');
      const wishes = await createWishesViaApi(
        page,
        wishTitles.map((title) => ({ title })),
        { profileId: child.id },
      );
      expect(wishes.map((wish) => wish.title)).toEqual(wishTitles);

      await test.step('шаг 9 (AC-5, FR-013): 3 желания W-2 с `X-Profile-Id` — в пуле ребёнка, не в своём пуле parseMember2', async () => {
        await openPoolWithChildren(page, profilePath(child.id, 'wishes'));
        await expect(profileLabel(page, child.displayName)).toBeVisible();
        for (const title of wishTitles) {
          await expect(poolLink(page, title)).toBeVisible();
        }
        await openPoolWithChildren(page, '/wishes');
        await expect(profileLabel(page, parseMember2.displayName)).toBeVisible();
        for (const title of wishTitles) {
          await expect(page.getByRole('main')).not.toContainText(title);
        }
      });

      await test.step('шаг 9 (AC-5, FR-013): событие «День рождения …» в интерфейсе — в списке событий ребёнка', async () => {
        await page.goto(profilePath(child.id, 'events'));
        await expect(
          page.getByRole('heading', { level: 1, name: t('events.list.title') }),
        ).toBeVisible();
        await expect(profileLabel(page, child.displayName)).toBeVisible();
        const main = page.getByRole('main');
        await main.getByRole('link', { name: t('events.list.create') }).click();
        await expect(page).toHaveURL(urlPattern(profilePath(child.id, 'events/new')));
        await expect(profileLabel(page, child.displayName)).toBeVisible();

        await main
          .getByLabel(t('events.form.type'), { exact: true })
          .selectOption({ label: t('events.types.birthday') });
        await expect(main.getByLabel(t('events.form.yearly'), { exact: true })).toBeChecked();
        await main.getByLabel(t('events.form.title'), { exact: true }).fill(eventTitle);
        await main.getByLabel(t('events.form.date'), { exact: true }).fill(eventDate);
        const response = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === 'POST' &&
            new URL(candidate.url()).pathname === '/api/events',
        );
        await main.getByRole('button', { name: t('events.form.save') }).click();
        const answer = await response;
        expect(answer.status(), 'ответ EV-2').toBe(201);
        expect(answer.request().headers()['x-profile-id'], 'X-Profile-Id запроса EV-2').toBe(
          child.id,
        );

        await expect(page).toHaveURL(urlPattern(profilePath(child.id, 'events')));
        await expect(profileLabel(page, child.displayName)).toBeVisible();
        const item = listItems(page).filter({ hasText: eventTitle });
        await expect(item).toHaveCount(1);
        await expect(item).toContainText(t('events.types.birthday'));
        await expect(item).toContainText(eventDateText(eventDate, true));
      });

      let wishlistId = '';
      await test.step('шаг 9 (AC-5, FR-014): вишлист в интерфейсе с привязкой к событию ребёнка', async () => {
        await page.goto(profilePath(child.id, 'wishlists'));
        await expect(
          page.getByRole('heading', { level: 1, name: t('wishlists.list.title') }),
        ).toBeVisible();
        await expect(profileLabel(page, child.displayName)).toBeVisible();
        const main = page.getByRole('main');
        await main.getByRole('link', { name: t('wishlists.list.create') }).click();
        await expect(page).toHaveURL(urlPattern(profilePath(child.id, 'wishlists/new')));
        await expect(
          page.getByRole('heading', { level: 1, name: t('wishlists.new.title') }),
        ).toBeVisible();
        await expect(profileLabel(page, child.displayName)).toBeVisible();

        await main.getByLabel(t('wishlists.form.title'), { exact: true }).fill(wishlistTitle);
        const select = main.getByLabel(t('wishlists.form.event'), { exact: true });
        // Варианты — события ребёнка (EV-1 с `X-Profile-Id`, FR-014).
        const option = select.locator('option', { hasText: eventTitle });
        await expect(option).toHaveCount(1);
        await select.selectOption((await option.getAttribute('value')) ?? '');
        const response = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === 'POST' &&
            new URL(candidate.url()).pathname === '/api/wishlists',
        );
        await page.getByRole('button', { name: t('wishlists.form.save') }).click();
        const answer = await response;
        expect(answer.status(), 'ответ L-2').toBe(201);
        expect(answer.request().headers()['x-profile-id'], 'X-Profile-Id запроса L-2').toBe(
          child.id,
        );
        wishlistId = ((await answer.json()) as { id: string }).id;

        await expect(page).toHaveURL(urlPattern(profilePath(child.id, `wishlists/${wishlistId}`)));
        await expect(page.getByRole('heading', { level: 1, name: wishlistTitle })).toBeVisible();
        await expect(profileLabel(page, child.displayName)).toBeVisible();
        await expect(main).toContainText(eventTitle);
        await expect(main).toContainText(eventDateText(eventDate, true));
        childWishlist = { id: wishlistId, title: wishlistTitle, eventTitle };
      });

      await test.step('шаг 9 (AC-5, FR-013): 3 желания ребёнка добавлены в вишлист в интерфейсе', async () => {
        const main = page.getByRole('main');
        await main.getByRole('link', { name: t('wishlists.view.addWishes') }).click();
        await expect(page).toHaveURL(
          urlPattern(profilePath(child.id, `wishlists/${wishlistId}/add`)),
        );
        await expect(
          page.getByRole('heading', { level: 1, name: t('wishlists.add.title') }),
        ).toBeVisible();
        await expect(profileLabel(page, child.displayName)).toBeVisible();
        const submit = page.getByRole('button', { name: t('wishlists.add.submit') });
        await expect(submit).toBeDisabled();
        for (const title of wishTitles) {
          const box = main.getByRole('checkbox', { name: title, exact: true });
          // P-13: флажок — `click()` + `toBeChecked()`.
          await box.click();
          await expect(box).toBeChecked();
        }
        await submit.click();

        await expect(page).toHaveURL(urlPattern(profilePath(child.id, `wishlists/${wishlistId}`)));
        await expect(page.getByRole('heading', { level: 1, name: wishlistTitle })).toBeVisible();
        const items = wishlistWishItems(page);
        await expect(items).toHaveCount(3);
        for (const title of wishTitles) {
          await expect(items.getByRole('link', { name: title, exact: true })).toBeVisible();
        }
      });

      await test.step('шаг 9 (AC-5): вишлист с событием — в списке вишлистов ребёнка; событие — в событиях ребёнка', async () => {
        await page.goto(profilePath(child.id, 'wishlists'));
        await expect(profileLabel(page, child.displayName)).toBeVisible();
        const item = listItems(page).filter({
          has: page.getByRole('link', { name: wishlistTitle, exact: true }),
        });
        await expect(item).toHaveCount(1);
        await expect(item).toContainText(eventTitle);
        await page.reload();
        await expect(item).toHaveCount(1);
      });

      await test.step('шаг 9 (AC-5): на своих страницах parseMember2 вишлиста и события ребёнка нет', async () => {
        await page.goto('/wishlists');
        await expect(
          page.getByRole('heading', { level: 1, name: t('wishlists.list.title') }),
        ).toBeVisible();
        await expect(profileLabel(page, parseMember2.displayName)).toBeVisible();
        await expect(page.getByRole('main')).not.toContainText(wishlistTitle);
        await page.goto('/events');
        await expect(
          page.getByRole('heading', { level: 1, name: t('events.list.title') }),
        ).toBeVisible();
        await expect(profileLabel(page, parseMember2.displayName)).toBeVisible();
        await expect(page.getByRole('main')).not.toContainText(eventTitle);
        // L-1, EV-1 без заголовка — области своего профиля parseMember2 (ответ API, не только UI).
        expect((await listWishlistsViaApi(page)).map((item) => item.id)).not.toContain(wishlistId);
        expect((await listEventsViaApi(page)).map((item) => item.title)).not.toContain(eventTitle);
      });
    } finally {
      await managerContext.close();
    }

    expect(childWishlist?.id, 'вишлист ребёнка для US5').toEqual(expect.any(String));
  });

  // T048 · US5 — шаги 11, 12 quickstart.md (R-14). Управляющий `parseMember2` на вишлисте
  // временного ребёнка из US4: блок «Доступ» — без самого управляющего и детских профилей; открытие
  // admin общей семьи и `accessOwner` (L-12 в интерфейсе), ссылка (L-14). admin здесь — только
  // получатель, не управляющий (R-14); «Открытые мне» — по названию вишлиста. Гость — контекст без
  // `storageState`. Отзыв доступа admin и повторное открытие: admin остаётся получателем для US7,
  // ссылка — активной для US6, `accessOwner` — получателем, которого снимает CH-4 (US6, FR-024).
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 1 × L-14 (`parseMember2`), ≤ 1 × G-1.
  test('US5 шаги 11–12 (AC-6, AC-11, FR-020, FR-022, SC-008, US5 сценарии 1, 2, 5): в «Доступ» вишлиста ребёнка нет parseMember2 и детских профилей; parseMember2 открывает вишлист admin и accessOwner и выпускает ссылку; получатель и гость видят владельцем ребёнка, имени parseMember2 нет; после отзыва доступа admin — «Вишлист недоступен»; повторное открытие', async ({
    openContext,
  }) => {
    const child = temporaryChild;
    if (!child) throw new Error('временный детский профиль не создан блоком US1');
    const wishlist = childWishlist;
    if (!wishlist) throw new Error('вишлист временного ребёнка не создан блоком US4');
    const { admin, accessOwner, accessOwnerChild, parseMember2, parseMember2Child } =
      readSharedFamily();
    // Получатель — admin общей семьи: его «Открытые мне» другие сценарии не проверяют ни по порядку,
    // ни по пустоте; у `parseMember1` порядок проверяет `access.spec.ts` US4 шаг 14 (F5 R-20).
    const recipient = admin;
    const wishlistPath = profilePath(child.id, `wishlists/${wishlist.id}`);
    const ownerText = (name: string) => t('shared.owner').replace('{{name}}', name);

    const managerContext = await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE });
    const page = await managerContext.newPage();
    const recipientContext = await openContext({ storageState: SHARED_ADMIN_STATE });
    const recipientPage = await recipientContext.newPage();
    const guestPage = await (await openContext()).newPage();
    let publicRequests = 0;
    guestPage.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/public/wishlist') publicRequests += 1;
    });

    const access = page.getByRole('region', { name: t('wishlists.access.title') });
    const candidate = (name: string) => access.getByRole('checkbox', { name, exact: true });
    const recipientRow = (name: string) =>
      access.getByRole('listitem').filter({
        has: page.getByRole('button', { name: t('wishlists.access.revoke'), exact: true }),
        hasText: name,
      });
    const openButton = access.getByRole('button', {
      name: t('wishlists.access.open'),
      exact: true,
    });

    async function openSharedWishlist() {
      await recipientPage.goto('/shared');
      await expect(
        recipientPage.getByRole('heading', { level: 1, name: t('shared.list.title') }),
      ).toBeVisible();
      const row = listItems(recipientPage).filter({
        has: recipientPage.getByRole('link', { name: wishlist?.title ?? '', exact: true }),
      });
      await expect(row).toHaveCount(1);
      return row;
    }

    try {
      await test.step('шаг 11 (AC-11, FR-020, D-25, US5 сценарий 5): «Доступ» вишлиста ребёнка — admin и accessOwner среди кандидатов; parseMember2 и детских профилей нет', async () => {
        await page.goto(wishlistPath);
        await expect(page.getByRole('heading', { level: 1, name: wishlist.title })).toBeVisible();
        await expect(profileLabel(page, child.displayName)).toBeVisible();
        await expect(access).toBeVisible();
        await expect(candidate(recipient.displayName)).toBeVisible();
        await expect(candidate(accessOwner.displayName)).toBeVisible();
        await expect(access.getByRole('checkbox')).not.toHaveCount(0);
        for (const name of [
          parseMember2.displayName,
          child.displayName,
          parseMember2Child.displayName,
          accessOwnerChild.displayName,
        ]) {
          await expect(candidate(name), `кандидат «${name}»`).toHaveCount(0);
          await expect(access, `«${name}» в блоке «Доступ»`).not.toContainText(name);
        }
      });

      await test.step('шаг 12 (AC-6, FR-012): parseMember2 открывает вишлист admin и accessOwner — оба в «Кому открыт»', async () => {
        for (const name of [recipient.displayName, accessOwner.displayName]) {
          const box = candidate(name);
          // P-13: флажок с асинхронным состоянием — `click()` + `toBeChecked()`.
          await box.click();
          await expect(box).toBeChecked();
        }
        const response = page.waitForResponse(
          (shares) =>
            shares.request().method() === 'POST' &&
            new URL(shares.url()).pathname === `/api/wishlists/${wishlist.id}/shares`,
        );
        await openButton.click();
        const answer = await response;
        expect(answer.status(), 'ответ L-12').toBe(204);
        expect(answer.request().headers()['x-profile-id'], 'X-Profile-Id запроса L-12').toBe(
          child.id,
        );
        await expect(recipientRow(recipient.displayName)).toHaveCount(1);
        await expect(recipientRow(accessOwner.displayName)).toHaveCount(1);
        await expect(candidate(recipient.displayName)).toHaveCount(0);
        await expect(candidate(accessOwner.displayName)).toHaveCount(0);
      });

      let link: SecretLink = { url: '' };
      await test.step('шаг 12 (AC-6, FR-012): parseMember2 выпускает ссылку; после закрытия панели — «Ссылка активна»', async () => {
        await expect(
          access.getByText(t('wishlists.access.link.none'), { exact: true }),
        ).toBeVisible();
        await access
          .getByRole('button', { name: t('wishlists.access.link.issue'), exact: true })
          .click();
        link = await readSecretLink(page, t('wishlists.access.link.panelLink'));
        expect(new URL(link.url).pathname).toBe('/s');
        childShareLink = link;
        await access
          .getByRole('button', { name: t('wishlists.access.link.close'), exact: true })
          .click();
        await expect(
          access.getByText(t('wishlists.access.link.active'), { exact: true }),
        ).toBeVisible();
      });

      await test.step('шаг 12 (AC-6, FR-022, SC-008, US5 сценарий 1): admin на «Открытые мне» — вишлист по названию, владелец — ребёнок; имени parseMember2 нет', async () => {
        const row = await openSharedWishlist();
        await expect(row).toContainText(ownerText(child.displayName));
        await expect(row).toContainText(wishlist.eventTitle);
        await expect(row).not.toContainText(parseMember2.displayName);

        await row.getByRole('link', { name: wishlist.title, exact: true }).click();
        await expect(recipientPage).toHaveURL(urlPattern(`/shared/${wishlist.id}`));
        const main = recipientPage.getByRole('main');
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: wishlist.title }),
        ).toBeVisible();
        await expect(main).toContainText(ownerText(child.displayName));
        await expect(main).not.toContainText(parseMember2.displayName);
      });

      await test.step('шаг 12 (AC-6, FR-022, SC-008): гость по ссылке — владелец ребёнок, имени parseMember2 нет', async () => {
        await openSecretLink(guestPage, link);
        await expect(
          guestPage.getByRole('heading', { level: 1, name: wishlist.title }),
        ).toBeVisible();
        const main = guestPage.getByRole('main');
        await expect(main).toContainText(ownerText(child.displayName));
        await expect(main).toContainText(wishlist.eventTitle);
        await expect(main).not.toContainText(parseMember2.displayName);
        await expect(guestPage.getByRole('navigation')).toHaveCount(0);
      });

      await test.step('US5 сценарий 2 (FR-012): parseMember2 отзывает доступ admin — после обновления у admin «Вишлист недоступен»', async () => {
        await recipientRow(recipient.displayName)
          .getByRole('button', { name: t('wishlists.access.revoke'), exact: true })
          .click();
        await expect(recipientRow(recipient.displayName)).toHaveCount(0);
        await expect(candidate(recipient.displayName)).toBeVisible();
        await expect(recipientRow(accessOwner.displayName)).toHaveCount(1);

        await recipientPage.reload();
        await expect(recipientPage).toHaveURL(urlPattern(`/shared/${wishlist.id}`));
        const main = recipientPage.getByRole('main');
        await expect(main.getByRole('alert')).toHaveText(t('shared.view.unavailable'));
        await expect(main.getByRole('heading', { level: 1 })).toHaveCount(0);
        await expect(main).not.toContainText(wishlist.title);
        await expect(main).not.toContainText(child.displayName);
      });

      await test.step('для US7: parseMember2 снова открывает вишлист admin — вишлист на «Открытые мне»; ссылка активна', async () => {
        const box = candidate(recipient.displayName);
        await box.click();
        await expect(box).toBeChecked();
        await openButton.click();
        await expect(recipientRow(recipient.displayName)).toHaveCount(1);
        await page.reload();
        await expect(recipientRow(recipient.displayName)).toHaveCount(1);
        await expect(recipientRow(accessOwner.displayName)).toHaveCount(1);
        await expect(
          access.getByText(t('wishlists.access.link.active'), { exact: true }),
        ).toBeVisible();

        const row = await openSharedWishlist();
        await expect(row).toContainText(ownerText(child.displayName));
      });

      expect(publicRequests, 'R-14: запросов G-1 за сценарий T048').toBeLessThanOrEqual(1);
    } finally {
      await managerContext.close();
      await recipientContext.close();
    }
  });

  // T055 · US6 — шаги 15–17 quickstart.md (R-14). Смена управляющего временного ребёнка
  // `parseMember2` → `accessOwner` в интерфейсе admin (CH-4); дальше управляющий — `accessOwner`
  // (US7, T063). Получатели вишлиста ребёнка из US5 — admin и `accessOwner`; CH-4 снимает доступ
  // нового управляющего (D-25, FR-021), admin остаётся. Ссылка из US5 переживает смену (FR-042) и
  // отзывается новым управляющим. Желание по ссылке — страница `/full` сервера
  // `e2e/support/link-pages.ts` (AC-4 «по ссылке»): W-6 — счётчик `accessOwner`, другие сценарии
  // разбора под ним не идут (F3 — `parseMember1`, `parseMember2`). Постоянный `accessOwnerChild`
  // не меняется: выбор и проверки — по идентификатору и имени временного ребёнка.
  // Расход лимитов: 0 × E-1, 0 × E-10, 1 × W-6 (`accessOwner`), 0 × L-14, ≤ 1 × G-1.
  test('US6 шаги 15–17 (AC-4, AC-8, AC-11, FR-016, FR-021, FR-042, FR-043, SC-004): admin меняет управляющего на accessOwner — сообщение о действующих ссылках; parseMember2 после обновления — свой пул и «Профиль недоступен» без повторного входа; accessOwner — ребёнок в переключателе, в «Доступ» не среди получателей, ссылка активна с подсказкой; желание по ссылке в пуле ребёнка; отзыв ссылки — у гостя «Ссылка недействительна»', async ({
    page,
    openContext,
    linkPages,
  }) => {
    const child = temporaryChild;
    if (!child) throw new Error('временный детский профиль не создан блоком US1');
    const wishlist = childWishlist;
    if (!wishlist) throw new Error('вишлист временного ребёнка не создан блоком US4');
    const shareLink = childShareLink;
    if (!shareLink) throw new Error('ссылка вишлиста ребёнка не выпущена блоком US5');
    const { admin, accessOwner, accessOwnerChild, parseMember2, parseMember2Child } =
      readSharedFamily();
    const childPool = profilePath(child.id, 'wishes');
    const wishlistPath = profilePath(child.id, `wishlists/${wishlist.id}`);

    const formerContext = await openContext({ storageState: SHARED_PARSE_MEMBER_2_STATE });
    const formerPage = await formerContext.newPage();
    const ownerContext = await openContext({
      storageState: SHARED_ACCESS_OWNER_STATE,
      permissions: CLIPBOARD_PERMISSIONS,
    });
    const ownerPage = await ownerContext.newPage();
    const guestPage = await (await openContext()).newPage();
    let parseRequests = 0;
    ownerPage.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/wishes/parse') {
        parseRequests += 1;
      }
    });
    let publicRequests = 0;
    guestPage.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/public/wishlist') publicRequests += 1;
    });

    const access = ownerPage.getByRole('region', { name: t('wishlists.access.title') });
    const candidate = (name: string) => access.getByRole('checkbox', { name, exact: true });
    const recipientRow = (name: string) =>
      access.getByRole('listitem').filter({
        has: ownerPage.getByRole('button', { name: t('wishlists.access.revoke'), exact: true }),
        hasText: name,
      });

    try {
      await test.step('шаг 15: parseMember2 открыт на пуле временного ребёнка', async () => {
        await openPoolWithChildren(formerPage, childPool);
        await expect(formerPage).toHaveURL(urlPattern(childPool));
        await expect(switcher(formerPage)).toHaveValue(child.id);
        await expect(profileLabel(formerPage, child.displayName)).toBeVisible();
      });

      await test.step('шаг 15 (FR-023, FR-043): admin «Сменить управляющего» → accessOwner — сообщение, что ссылки на вишлисты ребёнка продолжают действовать', async () => {
        await openFamilyPage(page);
        await expect(
          childRow(page, child.displayName).getByText(managerLabel(parseMember2.displayName), {
            exact: true,
          }),
        ).toBeVisible();
        await changeChildManagerInUi(page, child.displayName, accessOwner.displayName);
        // После обновления — тот же управляющий: CH-4 сохранён, CH-1 его отдаёт.
        await openFamilyPage(page);
        await expect(
          childRow(page, child.displayName).getByText(managerLabel(accessOwner.displayName), {
            exact: true,
          }),
        ).toBeVisible();
        // Постоянные детские профили не тронуты.
        await expect(
          childRow(page, accessOwnerChild.displayName).getByText(
            managerLabel(accessOwner.displayName),
            { exact: true },
          ),
        ).toBeVisible();
        await expect(
          childRow(page, parseMember2Child.displayName).getByText(
            managerLabel(parseMember2.displayName),
            { exact: true },
          ),
        ).toBeVisible();
      });

      await test.step('шаг 15 (AC-8, FR-016, SC-004): parseMember2 обновляет — свой пул, «Профиль недоступен», ребёнка нет в переключателе; без повторного входа', async () => {
        const children = formerPage.waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname === CHILDREN_API,
        );
        await formerPage.reload();
        expect((await children).status(), 'ответ CH-1').toBe(200);
        await expect(formerPage).toHaveURL(urlPattern('/wishes'));
        await expect(
          formerPage.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
        ).toBeVisible();
        await expect(
          formerPage.getByRole('status').filter({ hasText: t('profiles.unavailable') }),
        ).toBeVisible();
        const select = switcher(formerPage);
        await expect(select.locator('option')).toHaveText([
          ownOptionText(parseMember2.displayName),
          parseMember2Child.displayName,
        ]);
        await expect(profileLabel(formerPage, parseMember2.displayName)).toBeVisible();
        await expect(formerPage.locator('body')).not.toContainText(child.displayName);
      });

      await test.step('шаг 16 (FR-016): accessOwner — временный ребёнок в переключателе, выбор открывает его пул', async () => {
        await openPoolWithChildren(ownerPage, '/wishes');
        const select = switcher(ownerPage);
        await expect(select.locator('option')).toHaveText([
          ownOptionText(accessOwner.displayName),
          accessOwnerChild.displayName,
          child.displayName,
        ]);
        await select.selectOption({ label: child.displayName });
        await expect(ownerPage).toHaveURL(urlPattern(childPool));
        await expect(select).toHaveValue(child.id);
        await expect(profileLabel(ownerPage, child.displayName)).toBeVisible();
      });

      await test.step('шаг 16 (AC-11, FR-021, FR-042, FR-043): «Доступ» вишлиста ребёнка — accessOwner не среди получателей и кандидатов, admin среди получателей, parseMember2 — кандидат; ссылка активна, рядом подсказка', async () => {
        await ownerPage.goto(wishlistPath);
        await expect(
          ownerPage.getByRole('heading', { level: 1, name: wishlist.title }),
        ).toBeVisible();
        await expect(profileLabel(ownerPage, child.displayName)).toBeVisible();
        await expect(access).toBeVisible();
        await expect(recipientRow(admin.displayName)).toHaveCount(1);
        await expect(recipientRow(accessOwner.displayName)).toHaveCount(0);
        await expect(candidate(accessOwner.displayName)).toHaveCount(0);
        await expect(access).not.toContainText(accessOwner.displayName);
        await expect(candidate(parseMember2.displayName)).toBeVisible();
        const active = access.getByText(t('wishlists.access.link.active'), { exact: true });
        await expect(active).toBeVisible();
        // Подсказка — следующий абзац после статуса ссылки (WishlistAccess, FR-043).
        await expect(active.locator('xpath=following-sibling::*[1]')).toHaveText(
          t('wishlists.access.link.childKeptHint'),
        );
      });

      await test.step('AC-4 «по ссылке» (FR-012, FR-013): accessOwner создаёт желание в пуле ребёнка по ссылке на `/full` — 1 × W-6', async () => {
        await routeLinkImages(ownerContext);
        const url = linkPages.url(`/full?run=${uniqueSuffix()}`);
        await ownerPage.goto(profilePath(child.id, 'wishes/new'));
        await expect(
          ownerPage.getByRole('heading', { level: 1, name: t('wishes.new.title') }),
        ).toBeVisible();
        await expect(profileLabel(ownerPage, child.displayName)).toBeVisible();
        const parse = waitForParse(ownerPage);
        await pasteUrl(ownerPage, url);
        expect((await parse).status(), 'ответ W-6').toBe(200);
        await expect(ownerPage.getByLabel(t('wishes.form.title'), { exact: true })).toHaveValue(
          FULL_PAGE.title,
        );
        await expect(urlField(ownerPage)).toHaveValue(url);

        const response = ownerPage.waitForResponse(
          (candidateResponse) =>
            candidateResponse.request().method() === 'POST' &&
            new URL(candidateResponse.url()).pathname === '/api/wishes',
        );
        await ownerPage.getByRole('button', { name: t('wishes.form.save') }).click();
        const answer = await response;
        expect(answer.status(), 'ответ W-2').toBe(201);
        expect(answer.request().headers()['x-profile-id'], 'X-Profile-Id запроса W-2').toBe(
          child.id,
        );
        await expect(ownerPage).toHaveURL(urlPattern(childPool));
        const row = poolItems(ownerPage).filter({
          has: ownerPage.getByRole('link', { name: url, exact: true }),
        });
        await expect(row).toHaveCount(1);
        await expect(row.getByRole('link', { name: FULL_PAGE.title, exact: true })).toBeVisible();
        await expect(profileLabel(ownerPage, child.displayName)).toBeVisible();
        expect(parseRequests, 'запросов W-6 за сценарий T055').toBe(1);
      });

      await test.step('шаг 17 (FR-042, R-LST-05): accessOwner «Отозвать ссылку» → подтвердить; гость по ссылке US5 — «Ссылка недействительна»', async () => {
        await ownerPage.goto(wishlistPath);
        await expect(
          ownerPage.getByRole('heading', { level: 1, name: wishlist.title }),
        ).toBeVisible();
        await access
          .getByRole('button', { name: t('wishlists.access.link.revoke'), exact: true })
          .click();
        const dialog = ownerPage.getByRole('alertdialog', {
          name: t('wishlists.access.link.revokeConfirmTitle'),
        });
        await expect(dialog).toBeVisible();
        const revoked = ownerPage.waitForResponse(
          (response) =>
            response.request().method() === 'DELETE' &&
            new URL(response.url()).pathname === `/api/wishlists/${wishlist.id}/link`,
        );
        await dialog
          .getByRole('button', { name: t('wishlists.access.link.revokeConfirm'), exact: true })
          .click();
        const answer = await revoked;
        expect(answer.status(), 'ответ L-15').toBe(204);
        expect(answer.request().headers()['x-profile-id'], 'X-Profile-Id запроса L-15').toBe(
          child.id,
        );
        await expect(dialog).toHaveCount(0);
        await expect(
          access.getByText(t('wishlists.access.link.none'), { exact: true }),
        ).toBeVisible();
        await expect(
          access.getByText(t('wishlists.access.link.childKeptHint'), { exact: true }),
        ).toHaveCount(0);

        await openSecretLink(guestPage, shareLink);
        await expect(
          guestPage.getByRole('heading', { level: 1, name: t('guest.invalid.title') }),
        ).toBeVisible();
        const main = guestPage.getByRole('main');
        await expect(main).toContainText(t('guest.invalid.text'));
        await expect(main).not.toContainText(wishlist.title);
        await expect(main).not.toContainText(child.displayName);
        await expect(guestPage.getByRole('navigation')).toHaveCount(0);
      });

      expect(publicRequests, 'R-14: запросов G-1 за сценарий T055').toBeLessThanOrEqual(1);
    } finally {
      await formerContext.close();
      await ownerContext.close();
    }
  });

  // T063 · US7 — шаги 18, 13, 22 quickstart.md (R-14). Управляющий временного ребёнка после US6 —
  // `accessOwner`; получатель вишлиста ребёнка — admin общей семьи (доступ `accessOwner` снял CH-4,
  // US6). `accessOwner` переименовывает через API CH-3 (действия member в интерфейсе — US8), admin —
  // в интерфейсе; затем admin удаляет ребёнка (CH-5) — и очистка семьи прогона. Ссылка из US5
  // отозвана в US6: гость по ней — «ссылка недействительна» и после удаления (D-24).
  // Имя `accessOwner` сценарий не проверяет: `access.spec.ts` US6 временно меняет его в другом
  // воркере (`shared-family.ts`, `SHARED_ACCESS_OWNER_STATE`). `accessOwner` — по `profileId`.
  // Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, ≤ 1 × G-1.
  test('US7 шаги 18, 13, 22 (AC-13, FR-029…FR-031, D-24, SC-005): accessOwner переименовывает ребёнка через CH-3, admin — в интерфейсе; admin на «Открытые мне» видит новое имя владельца; «Удалить» → «Отмена» — диалог называет ребёнка, всё на месте; подтверждение — admin «Вишлист недоступен», accessOwner — «Профиль недоступен», ребёнка нет в блоке и переключателе; гость по ссылке — «ссылка недействительна»', async ({
    page,
    openContext,
  }) => {
    const child = temporaryChild;
    if (!child) throw new Error('временный детский профиль не создан блоком US1');
    const wishlist = childWishlist;
    if (!wishlist) throw new Error('вишлист временного ребёнка не создан блоком US4');
    const shareLink = childShareLink;
    if (!shareLink) throw new Error('ссылка вишлиста ребёнка не выпущена блоком US5');
    const { accessOwnerChild } = readSharedFamily();
    const renamedByManager = `Мария-${childSuffix}`;
    const childPool = profilePath(child.id, 'wishes');
    const sharedPath = `/shared/${wishlist.id}`;
    const ownerText = (name: string) => t('shared.owner').replace('{{name}}', name);
    const childApiPath = `/api/family/children/${child.id}`;

    let deleteRequests = 0;
    page.on('request', (request) => {
      if (request.method() === 'DELETE' && new URL(request.url()).pathname === childApiPath) {
        deleteRequests += 1;
      }
    });
    const recipientPage = await page.context().newPage();
    const ownerContext = await openContext({ storageState: SHARED_ACCESS_OWNER_STATE });
    const ownerPage = await ownerContext.newPage();
    const guestPage = await (await openContext()).newPage();
    let publicRequests = 0;
    guestPage.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/public/wishlist') publicRequests += 1;
    });

    // admin на «Открытые мне»: строка вишлиста ребёнка по названию (F5 R-20), владелец — `name`.
    async function expectSharedOwner(name: string, former: string) {
      await recipientPage.goto('/shared');
      await expect(
        recipientPage.getByRole('heading', { level: 1, name: t('shared.list.title') }),
      ).toBeVisible();
      const row = listItems(recipientPage).filter({
        has: recipientPage.getByRole('link', { name: wishlist?.title ?? '', exact: true }),
      });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(ownerText(name));
      // Название события ребёнка содержит прежнее имя (US4): сравнивается только подпись владельца.
      await expect(row).not.toContainText(ownerText(former));
    }

    // `profileId` `accessOwner` — управляющий постоянного ребёнка в CH-1 (R-14), не по имени.
    async function accessOwnerProfileId(): Promise<string> {
      const children = await ownerPage.evaluate(async (api) => {
        const response = await fetch(api, { credentials: 'include' });
        return {
          status: response.status,
          body: (await response.json()) as {
            children: { id: string; manager: { profileId: string } }[];
          },
        };
      }, CHILDREN_API);
      expect(children.status, 'ответ CH-1').toBe(200);
      const id = children.body.children.find((item) => item.id === accessOwnerChild.id)?.manager
        .profileId;
      if (!id) throw new Error('постоянный ребёнок accessOwner не найден в CH-1');
      return id;
    }

    // Варианты переключателя `accessOwner`: свой профиль — первым, по `value`; дальше дети.
    async function expectSwitcherOptions(children: readonly { id: string; name: string }[]) {
      await openPoolWithChildren(ownerPage, '/wishes');
      const options = switcher(ownerPage).locator('option');
      await expect(options).toHaveCount(1 + children.length);
      await expect(options.first()).toHaveAttribute('value', ownerId);
      for (const [index, item] of children.entries()) {
        const option = options.nth(index + 1);
        await expect(option).toHaveAttribute('value', item.id);
        await expect(option).toHaveText(item.name);
      }
    }

    await ownerPage.goto('/');
    const ownerId = await accessOwnerProfileId();

    try {
      await test.step('шаг 18 (FR-029, AC-13): accessOwner переименовывает ребёнка через CH-3 — новое имя у admin в блоке, у accessOwner в переключателе', async () => {
        const renamed = await renameChildViaApi(ownerPage, child.id, renamedByManager);
        expect(renamed.displayName).toBe(renamedByManager);
        expect(renamed.manager.profileId, 'управляющий не изменён').toBe(ownerId);

        await openFamilyPage(page);
        await expect(childRow(page, renamedByManager)).toHaveCount(1);
        await expect(childRow(page, child.displayName)).toHaveCount(0);
        await expectSwitcherOptions([
          { id: accessOwnerChild.id, name: accessOwnerChild.displayName },
          { id: child.id, name: renamedByManager },
        ]);
      });

      await test.step('шаг 18 (AC-13): admin на «Открытые мне» — владелец вишлиста с новым именем', async () => {
        await expectSharedOwner(renamedByManager, child.displayName);
      });

      await test.step('шаг 18 (FR-029): admin «Изменить имя» в интерфейсе → прежнее имя; имя меняется у admin и accessOwner, на «Открытые мне» — новое', async () => {
        const row = childRow(page, renamedByManager);
        await row
          .getByRole('button', { name: t('family.children.rename.action'), exact: true })
          .click();
        const input = row.getByLabel(t('family.children.rename.name'), { exact: true });
        await expect(input).toBeFocused();
        await expect(input).toHaveValue(renamedByManager);
        await input.fill(child.displayName);
        const response = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === 'PATCH' &&
            new URL(candidate.url()).pathname === childApiPath,
        );
        await row
          .getByRole('button', { name: t('family.children.rename.save'), exact: true })
          .click();
        const answer = await response;
        expect(answer.status(), 'ответ CH-3').toBe(200);
        await expect(input).toHaveCount(0);
        await expect(childRow(page, child.displayName)).toHaveCount(1);
        await expect(childRow(page, renamedByManager)).toHaveCount(0);

        await openFamilyPage(page);
        await expect(childRow(page, child.displayName)).toHaveCount(1);
        await expectSwitcherOptions([
          { id: accessOwnerChild.id, name: accessOwnerChild.displayName },
          { id: child.id, name: child.displayName },
        ]);
        await expectSharedOwner(child.displayName, renamedByManager);
      });

      await test.step('шаг 13 (FR-030): admin «Удалить» → «Отмена» — диалог называет ребёнка и предупреждает о невосстановимом удалении; CH-5 нет, всё на месте', async () => {
        await openFamilyPage(page);
        const row = childRow(page, child.displayName);
        await row
          .getByRole('button', { name: t('family.children.delete.action'), exact: true })
          .click();
        const dialog = page.getByRole('alertdialog', {
          name: t('family.children.delete.confirmTitle').replace('{{name}}', child.displayName),
        });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(t('family.children.delete.confirmText'));
        await dialog
          .getByRole('button', { name: t('family.children.delete.cancel'), exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        expect(deleteRequests, 'запросы CH-5 после «Отмена»').toBe(0);

        await openFamilyPage(page);
        await expect(childRow(page, child.displayName)).toHaveCount(1);
        await recipientPage.goto(sharedPath);
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: wishlist.title }),
        ).toBeVisible();
        await expect(recipientPage.getByRole('main')).toContainText(ownerText(child.displayName));
        await openPoolWithChildren(ownerPage, childPool);
        await expect(ownerPage).toHaveURL(urlPattern(childPool));
        await expect(switcher(ownerPage)).toHaveValue(child.id);
        await expect(profileLabel(ownerPage, child.displayName)).toBeVisible();
        expect(deleteRequests, 'запросы CH-5 после «Отмена»').toBe(0);
      });

      await test.step('шаг 22 (FR-030, FR-031): admin «Удалить» → подтвердить — CH-5 `204`, ребёнка нет в блоке, постоянные детские профили на месте', async () => {
        const row = childRow(page, child.displayName);
        await row
          .getByRole('button', { name: t('family.children.delete.action'), exact: true })
          .click();
        const dialog = page.getByRole('alertdialog', {
          name: t('family.children.delete.confirmTitle').replace('{{name}}', child.displayName),
        });
        const response = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === 'DELETE' &&
            new URL(candidate.url()).pathname === childApiPath,
        );
        await dialog
          .getByRole('button', { name: t('family.children.delete.confirm'), exact: true })
          .click();
        const answer = await response;
        expect(answer.status(), 'ответ CH-5').toBe(204);
        temporaryChild = undefined;
        await expect(dialog).toHaveCount(0);
        await expect(childRow(page, child.displayName)).toHaveCount(0);
        await expect(childRow(page, accessOwnerChild.displayName)).toHaveCount(1);

        await openFamilyPage(page);
        await expect(childRow(page, child.displayName)).toHaveCount(0);
        await expect(childrenList(page)).not.toContainText(child.displayName);
        expect(deleteRequests, 'запросы CH-5').toBe(1);
      });

      await test.step('шаг 22 (AC-13, SC-005): admin обновляет вишлист ребёнка в «Открытые мне» — «Вишлист недоступен»; в списке вишлиста нет', async () => {
        await recipientPage.reload();
        await expect(recipientPage).toHaveURL(urlPattern(sharedPath));
        const main = recipientPage.getByRole('main');
        await expect(main.getByRole('alert')).toHaveText(t('shared.view.unavailable'));
        await expect(main.getByRole('heading', { level: 1 })).toHaveCount(0);
        await expect(main).not.toContainText(wishlist.title);
        await expect(main).not.toContainText(child.displayName);

        await recipientPage.goto('/shared');
        await expect(
          recipientPage.getByRole('heading', { level: 1, name: t('shared.list.title') }),
        ).toBeVisible();
        await expect(recipientPage.getByRole('main')).not.toContainText(wishlist.title);
      });

      await test.step('шаг 22 (D-24, FR-031): accessOwner обновляет пул ребёнка — свой пул, «Профиль недоступен»; ребёнка нет в переключателе и в блоке', async () => {
        const children = ownerPage.waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname === CHILDREN_API,
        );
        await ownerPage.reload();
        expect((await children).status(), 'ответ CH-1').toBe(200);
        await expect(ownerPage).toHaveURL(urlPattern('/wishes'));
        await expect(
          ownerPage.getByRole('heading', { level: 1, name: t('wishes.pool.title') }),
        ).toBeVisible();
        await expect(
          ownerPage.getByRole('status').filter({ hasText: t('profiles.unavailable') }),
        ).toBeVisible();
        const options = switcher(ownerPage).locator('option');
        await expect(options).toHaveCount(2);
        await expect(options.first()).toHaveAttribute('value', ownerId);
        await expect(options.nth(1)).toHaveAttribute('value', accessOwnerChild.id);
        await expect(switcher(ownerPage)).toHaveValue(ownerId);
        await expect(ownerPage.locator('body')).not.toContainText(child.displayName);

        await openFamilyPage(ownerPage);
        await expect(childRow(ownerPage, child.displayName)).toHaveCount(0);
        await expect(childRow(ownerPage, accessOwnerChild.displayName)).toHaveCount(1);
      });

      await test.step('шаг 22 (AC-13, SC-005): гость по ссылке US5 — «Ссылка недействительна»', async () => {
        await openSecretLink(guestPage, shareLink);
        await expect(
          guestPage.getByRole('heading', { level: 1, name: t('guest.invalid.title') }),
        ).toBeVisible();
        const main = guestPage.getByRole('main');
        await expect(main).toContainText(t('guest.invalid.text'));
        await expect(main).not.toContainText(wishlist.title);
        await expect(main).not.toContainText(child.displayName);
        await expect(guestPage.getByRole('navigation')).toHaveCount(0);
      });

      expect(publicRequests, 'R-14: запросов G-1 за сценарий T063').toBeLessThanOrEqual(1);
    } finally {
      await recipientPage.close();
      await ownerContext.close();
    }
  });

  // Очистка семьи прогона (R-14): временный детский профиль остался, если цепочка упала до
  // удаления в US7. В семье ≤ 20 детских профилей (FR-005) — повтор CI не должен упереться в предел.
  test.afterAll(async ({ browser }, testInfo) => {
    const child = temporaryChild;
    if (!child) return;
    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      storageState: SHARED_ADMIN_STATE,
    });
    try {
      const page = await context.newPage();
      await page.goto('/');
      await deleteChildIfPresentViaApi(page, child.id);
      temporaryChild = undefined;
    } finally {
      await context.close();
    }
  });
});

// T066 · US8 — шаг 19 quickstart.md (R-14). Вне `describe.serial`: проверяет постоянные детские
// профили T028, их не меняет. Временный детский профиль цепочки может существовать одновременно —
// проверки по имени постоянных детей, без счёта строк и без утверждения «только» (I3). Кнопки
// ищутся внутри строки по точному имени; ничего не нажимается. Расход лимитов: 0 × E-1, 0 × E-10,
// 0 × W-6, 0 × L-14, 0 × G-1.
test('US8 шаг 19 (AC-15, FR-028, US8 сценарии 1, 3): parseMember1 видит постоянных детей с именами управляющих без «Изменить имя»; parseMember2 — «Изменить имя» только у своего ребёнка, без смены управляющего и удаления; admin — все действия у строк постоянных детей; в списке участников детей нет', async ({
  openContext,
}) => {
  const { admin, accessOwner, accessOwnerChild, parseMember2, parseMember2Child } =
    readSharedFamily();
  const permanent = [
    { child: accessOwnerChild, managerName: accessOwner.displayName },
    { child: parseMember2Child, managerName: parseMember2.displayName },
  ];
  const actionNames = {
    rename: t('family.children.rename.action'),
    manager: t('family.children.manager.action'),
    remove: t('family.children.delete.action'),
  };

  async function openAs(storageState: string, ownName: string): Promise<Page> {
    const page = await (await openContext({ storageState })).newPage();
    await openFamilyPage(page);
    await expect(childrenList(page)).toBeVisible();
    for (const { child, managerName } of permanent) {
      const row = childRow(page, child.displayName);
      await expect(row, `строка ${child.displayName}`).toHaveCount(1);
      await expect(row.getByText(managerLabel(managerName), { exact: true })).toBeVisible();
    }
    // AC-15: список участников загружен (строка самой сессии), детей в нём нет.
    const members = membersList(page);
    await expect(members.filter({ has: page.getByText(ownName, { exact: true }) })).toHaveCount(1);
    for (const { child } of permanent) {
      await expect(
        members.filter({ has: page.getByText(child.displayName, { exact: true }) }),
        `${child.displayName} в списке участников`,
      ).toHaveCount(0);
    }
    return page;
  }

  function action(page: Page, childName: string, name: string): Locator {
    return childRow(page, childName).getByRole('button', { name, exact: true });
  }

  await test.step('parseMember1 (US8 сценарий 1, 3): постоянные дети с управляющими; действий изменения нет, формы создания нет', async () => {
    const { parseMember1 } = readSharedFamily();
    const page = await openAs(SHARED_PARSE_MEMBER_1_STATE, parseMember1.displayName);
    for (const { child } of permanent) {
      for (const name of Object.values(actionNames)) {
        await expect(
          action(page, child.displayName, name),
          `«${name}» у ${child.displayName}`,
        ).toHaveCount(0);
      }
    }
    await expect(childCreateForm(page).submit).toHaveCount(0);
  });

  await test.step('parseMember2 (US8 сценарий 3): «Изменить имя» у своего постоянного ребёнка, у ребёнка accessOwner — нет; смены управляющего и удаления нет', async () => {
    const page = await openAs(SHARED_PARSE_MEMBER_2_STATE, parseMember2.displayName);
    await expect(action(page, parseMember2Child.displayName, actionNames.rename)).toBeVisible();
    await expect(action(page, accessOwnerChild.displayName, actionNames.rename)).toHaveCount(0);
    for (const { child } of permanent) {
      for (const name of [actionNames.manager, actionNames.remove]) {
        await expect(
          action(page, child.displayName, name),
          `«${name}» у ${child.displayName}`,
        ).toHaveCount(0);
      }
    }
    await expect(childCreateForm(page).submit).toHaveCount(0);
  });

  await test.step('admin (US8 сценарий 1, permissions.md «Семья»): у строк постоянных детей — «Изменить имя», «Сменить управляющего», «Удалить»; форма создания есть', async () => {
    const page = await openAs(SHARED_ADMIN_STATE, admin.displayName);
    for (const { child } of permanent) {
      for (const name of Object.values(actionNames)) {
        await expect(
          action(page, child.displayName, name),
          `«${name}» у ${child.displayName}`,
        ).toBeVisible();
      }
    }
    await expect(childCreateForm(page).submit).toBeVisible();
  });
});
