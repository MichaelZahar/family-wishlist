import {
  childProfileCreateInputSchema,
  childProfilesResponseSchema,
  membersResponseSchema,
  type ChildProfile,
  type Me,
  type MembersResponse,
} from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { fieldErrorKey } from '../i18n/error-message';
import {
  allRequests,
  expectBidiIsolated,
  expectNoBody,
  fieldErrorText,
  findAlert,
  findButton,
  findDialog,
  findInput,
  jsonBody,
  queryDialog,
  requestsTo,
  text,
  visibleText,
  writeRequests,
  type Language,
} from '../test/page';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import { settle } from '../test/reminders';
import { FamilyChildren } from './FamilyChildren';

// F8 T024 · блок «Детские профили» на странице семьи, US1: CH-1 `GET /api/family/children`, CH-2
// `POST /api/family/children`, E-4 `GET /api/family/members` — выбор управляющего (specs/007-child-
// profiles/contracts/api.md, «Страницы web», «Ключи i18n»; research.md R-11; FR-001, FR-002,
// FR-028). Компонент: `<FamilyChildren />`; роль — из E-2 `GET /api/me`. Изменение имени, смена
// управляющего и удаление — US6…US8. Данные вымышленные (C14).

const CHILDREN_PATH = '/api/family/children';
const MEMBERS_PATH = '/api/family/members';

const ME: Me = makeMe({ role: 'admin' });
const BORIS = '00000000-0000-4000-8000-000000000712';
const VERA = '00000000-0000-4000-8000-000000000713';

const MEMBERS: MembersResponse = membersResponseSchema.parse({
  members: [
    { profileId: ME.profile.id, displayName: ME.profile.displayName, role: 'admin' },
    { profileId: BORIS, displayName: 'Борис', role: 'member' },
    { profileId: VERA, displayName: 'Вера', role: 'member' },
  ],
});

const MEMBER_ME: Me = makeMe({
  user: { id: '00000000-0000-4000-8000-000000000711', email: 'boris@example.test' },
  profile: { id: BORIS, displayName: 'Борис', language: 'ru' },
  family: ME.family,
  role: 'member',
});

function child(id: string, displayName: string, managerId: string): ChildProfile {
  const manager = MEMBERS.members.find((row) => row.profileId === managerId);
  if (!manager) throw new Error(`Нет участника ${managerId}`);
  return { id, displayName, manager: { profileId: managerId, displayName: manager.displayName } };
}

const VASYA = child('00000000-0000-4000-8000-000000000721', 'Вася', BORIS);
const ANYA = child('00000000-0000-4000-8000-000000000722', 'Аня', ME.profile.id);

const KEYS = [
  'family.children.title',
  'family.children.empty',
  'family.children.managerName',
  'family.children.create.title',
  'family.children.create.name',
  'family.children.create.manager',
  'family.children.create.submit',
  'family.children.errors.nameRequired',
] as const;

// Ключ с подстановкой `{{name}}` без типов i18next: тест пишется раньше ключа.
function withName(key: string, name: string, language: Language = 'ru'): string {
  return text(language, key).replace('{{name}}', name);
}

interface ServerState {
  me: Me;
  children: ChildProfile[];
}

let createdSequence = 0;

// CH-2 по умолчанию: тело проходит схему контракта, детский профиль добавлен в конец CH-1.
const createOnServer = (state: ServerState, init?: RequestInit): Response => {
  const input = childProfileCreateInputSchema.parse(JSON.parse(init?.body as string));
  createdSequence += 1;
  const created = child(
    `00000000-0000-4000-8000-${String(800 + createdSequence).padStart(12, '0')}`,
    input.displayName,
    input.managerProfileId,
  );
  state.children = [...state.children, created];
  return jsonResponse(201, created);
};

function renderChildren({
  me = ME,
  children = [],
  create,
}: {
  me?: Me;
  children?: ChildProfile[];
  create?: (state: ServerState, init?: RequestInit) => Response;
} = {}) {
  const state: ServerState = { me, children: [...children] };
  const handlers: Record<string, FetchHandler> = {
    'GET /api/me': () => jsonResponse(200, state.me),
    [`GET ${MEMBERS_PATH}`]: () => jsonResponse(200, MEMBERS),
    [`GET ${CHILDREN_PATH}`]: () =>
      jsonResponse(200, childProfilesResponseSchema.parse({ children: state.children })),
    [`POST ${CHILDREN_PATH}`]: (init) => (create ?? createOnServer)(state, init),
  };
  return { ...renderWithProviders(<FamilyChildren />, { route: '/', handlers }), state };
}

async function findChildrenList(language: Language = 'ru'): Promise<HTMLElement> {
  return screen.findByRole('list', { name: text(language, 'family.children.title') });
}

async function findRows(count: number, language: Language = 'ru'): Promise<HTMLElement[]> {
  const list = await findChildrenList(language);
  return waitFor(() => {
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(count);
    return rows;
  });
}

async function findManagerSelect(language: Language = 'ru'): Promise<HTMLSelectElement> {
  const select = await screen.findByRole('combobox', {
    name: text(language, 'family.children.create.manager'),
  });
  expect(select).toBeInstanceOf(HTMLSelectElement);
  return select as HTMLSelectElement;
}

async function fillForm(name: string, managerProfileId: string) {
  const input = await findInput(text('ru', 'family.children.create.name'));
  const select = await findManagerSelect();
  await waitFor(() => {
    expect(Array.from(select.options).some((option) => option.value === managerProfileId)).toBe(
      true,
    );
  });
  fireEvent.change(input, { target: { value: name } });
  fireEvent.change(select, { target: { value: managerProfileId } });
  return { input, select };
}

async function submitForm(name: string, managerProfileId: string) {
  const fields = await fillForm(name, managerProfileId);
  fireEvent.click(await findButton(text('ru', 'family.children.create.submit')));
  return fields;
}

function childrenCalls(fetchMock: Parameters<typeof requestsTo>[0]): number {
  return requestsTo(fetchMock, 'GET', CHILDREN_PATH).length;
}

describe('FamilyChildren: список детских профилей (F8 T024, FR-028)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T024 C15, FR-039, N-UX-04: ключи family.children.* US1 есть в ru и en и различаются', () => {
    for (const key of KEYS) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
    expect(text('ru', 'family.children.managerName')).toContain('{{name}}');
    expect(text('en', 'family.children.managerName')).toContain('{{name}}');
  });

  it.each(['ru', 'en'] as const)(
    'T024 FR-028, R-11: заголовок family.children.title, список <ul aria-labelledby> с этим именем; строка — имя ребёнка и family.children.managerName с именем управляющего (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderChildren({ children: [VASYA] });

      const heading = await screen.findByRole('heading', {
        name: text(language, 'family.children.title'),
      });
      const list = await findChildrenList(language);
      expect(list.tagName).toBe('UL');
      expect(list.getAttribute('aria-labelledby')).toBe(heading.id);
      const [row] = within(list).getAllByRole('listitem');
      expect(row).toBeDefined();
      if (!row) return;
      expect(within(row).getByText('Вася')).toBeDefined();
      expect(visibleText(row.textContent)).toContain(
        withName('family.children.managerName', 'Борис', language),
      );
      expect(childrenCalls(fetchMock)).toBe(1);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('T024 F5 R-17, FR-006: имя ребёнка — после stripInvisible и в <bdi>', async () => {
    renderChildren({ children: [{ ...VASYA, displayName: 'Ма\u202Eша' }] });

    const [row] = await findRows(1);
    if (!row) return;
    expect(row.textContent).not.toContain('\u202E');
    expectBidiIsolated('Маша', row);
  });

  it('T024 FR-028, US8 сценарий 2: детских профилей нет — family.children.empty, строк нет; у admin — форма создания', async () => {
    renderChildren({ children: [] });

    expect(await screen.findByText(text('ru', 'family.children.empty'))).toBeDefined();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(await findInput(text('ru', 'family.children.create.name'))).toBeDefined();
  });

  it('T024 «Типы», порядок CH-1: два детских профиля — две строки в порядке ответа, без пересортировки', async () => {
    renderChildren({ children: [VASYA, ANYA] });

    const rows = await findRows(2);
    expect(rows.map((row) => within(row).queryByText('Вася') !== null)).toEqual([true, false]);
    expect(within(rows[1] as HTMLElement).getByText('Аня')).toBeDefined();
    expect(visibleText(rows[1]?.textContent)).toContain(
      withName('family.children.managerName', ME.profile.displayName),
    );
  });

  it('T024 Edge Cases (E2): два детских профиля с одинаковым именем — две строки, у каждой свой управляющий', async () => {
    const first = child('00000000-0000-4000-8000-000000000731', 'Маша', BORIS);
    const second = child('00000000-0000-4000-8000-000000000732', 'Маша', VERA);
    renderChildren({ children: [first, second] });

    const rows = await findRows(2);
    expect(visibleText(rows[0]?.textContent)).toContain(
      withName('family.children.managerName', 'Борис'),
    );
    expect(visibleText(rows[1]?.textContent)).toContain(
      withName('family.children.managerName', 'Вера'),
    );
    expect(screen.getAllByText('Маша')).toHaveLength(2);
  });

  it.each(['ru', 'en'] as const)(
    'T024 FR-003, US8 сценарий 3: member формы создания не видит, список видит (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderChildren({ me: MEMBER_ME, children: [VASYA] });

      await findRows(1, language);
      expect(screen.queryByLabelText(text(language, 'family.children.create.name'))).toBeNull();
      expect(
        screen.queryByRole('combobox', { name: text(language, 'family.children.create.manager') }),
      ).toBeNull();
      expect(
        screen.queryByRole('button', { name: text(language, 'family.children.create.submit') }),
      ).toBeNull();
      expect(screen.queryByText(text(language, 'family.children.create.title'))).toBeNull();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );
});

describe('FamilyChildren: создание детского профиля (F8 T024, FR-001, FR-002)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T024 FR-001: admin — форма family.children.create.title: поле family.children.create.name, выбор family.children.create.manager из участников E-4, в том числе себя', async () => {
    renderChildren();

    expect(await screen.findByText(text('ru', 'family.children.create.title'))).toBeDefined();
    expect(await findInput(text('ru', 'family.children.create.name'))).toBeDefined();
    const select = await findManagerSelect();
    await waitFor(() => {
      for (const member of MEMBERS.members) {
        const option = Array.from(select.options).find((row) => row.value === member.profileId);
        expect(option, member.displayName).toBeDefined();
        expect(option?.textContent).toContain(member.displayName);
      }
    });
    expect(await findButton(text('ru', 'family.children.create.submit'))).toBeDefined();
  });

  it.each([
    ['member Борис', BORIS],
    ['сам admin', ME.profile.id],
  ])(
    'T024 FR-001, FR-002, AC-1: управляющий — %s → один POST /api/family/children с { displayName, managerProfileId }, затем перезапрос CH-1 и новая строка',
    async (_name, managerProfileId) => {
      const { fetchMock } = renderChildren({ children: [VASYA] });
      await findRows(1);
      const before = childrenCalls(fetchMock);

      await submitForm('Маша', managerProfileId);

      const rows = await findRows(2);
      const sent = requestsTo(fetchMock, 'POST', CHILDREN_PATH);
      expect(sent).toHaveLength(1);
      expect(jsonBody(sent[0])).toEqual({ displayName: 'Маша', managerProfileId });
      expect(writeRequests(fetchMock)).toEqual([`POST ${CHILDREN_PATH}`]);
      expect(childrenCalls(fetchMock)).toBeGreaterThan(before);
      expect(within(rows[1] as HTMLElement).getByText('Маша')).toBeDefined();
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it.each([
    ['пустое', ''],
    ['только пробелы', '   '],
  ])(
    'T024 FR-006: имя %s → family.children.errors.nameRequired под полем, запроса нет',
    async (_name, value) => {
      const { fetchMock } = renderChildren();

      const { input } = await submitForm(value, BORIS);

      await waitFor(() => {
        expect(fieldErrorText(input)).toBe(text('ru', 'family.children.errors.nameRequired'));
      });
      expect(requestsTo(fetchMock, 'POST', CHILDREN_PATH)).toHaveLength(0);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it.each([
    ['displayName', 'too_big', 'input'],
    ['managerProfileId', 'invalid_format', 'select'],
  ] as const)(
    'T024 «Страницы web», ответы форм: 400 с fields [{ %s, %s }] → ошибка под полем (fieldErrorKey)',
    async (path, code, field) => {
      const { fetchMock } = renderChildren({
        create: () => errorResponse(400, 'VALIDATION_ERROR', [{ path, code }]),
      });

      const { input, select } = await submitForm('Маша', BORIS);

      await waitFor(() => {
        expect(fieldErrorText(field === 'input' ? input : select)).toBe(
          text('ru', fieldErrorKey(code)),
        );
      });
      expect(requestsTo(fetchMock, 'POST', CHILDREN_PATH)).toHaveLength(1);
    },
  );

  it('T024 FR-005, AC-20: 409 CHILD_PROFILE_LIMIT_REACHED → errors.childProfileLimitReached над формой', async () => {
    renderChildren({
      create: () => errorResponse(409, 'CHILD_PROFILE_LIMIT_REACHED'),
    });

    const { input } = await submitForm('Маша', BORIS);

    const alert = await findAlert(text('ru', 'errors.childProfileLimitReached'));
    expect(alert.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(fieldErrorText(input)).toBeUndefined();
  });

  it('T024 FR-004, AC-3: 404 → errors.notFound и перезапрос CH-1', async () => {
    const { fetchMock } = renderChildren({
      children: [VASYA],
      create: () => errorResponse(404, 'NOT_FOUND'),
    });
    await findRows(1);
    const before = childrenCalls(fetchMock);

    await submitForm('Маша', BORIS);

    await findAlert(text('ru', 'errors.notFound'));
    await waitFor(() => {
      expect(childrenCalls(fetchMock)).toBeGreaterThan(before);
    });
  });

  it('T024 FR-003, AC-2: 403 → errors.forbidden, перезапрос E-2 и CH-1', async () => {
    const { fetchMock } = renderChildren({
      children: [VASYA],
      create: () => errorResponse(403, 'FORBIDDEN'),
    });
    await findRows(1);
    const childrenBefore = childrenCalls(fetchMock);
    const meBefore = requestsTo(fetchMock, 'GET', '/api/me').length;

    await submitForm('Маша', BORIS);

    await findAlert(text('ru', 'errors.forbidden'));
    await waitFor(() => {
      expect(childrenCalls(fetchMock)).toBeGreaterThan(childrenBefore);
      expect(requestsTo(fetchMock, 'GET', '/api/me').length).toBeGreaterThan(meBefore);
    });
  });
});

// F8 T052 · US6, смена управляющего: CH-4 `PUT /api/family/children/:profileId/manager` (specs/007-
// child-profiles/contracts/api.md, «Страницы web», «Ключи i18n»; research.md R-11; FR-023, FR-043;
// US6 сценарии 1, 10). admin в строке ребёнка — «Сменить управляющего»: выбор из участников E-4, в
// том числе себя; «Сохранить» — один CH-4 с `{ managerProfileId }`; «Отмена» — без запроса. После
// `200` — перезапрос CH-1, сброс кэша профиля ребёнка (`['profile', <id>]`), сообщение
// `family.children.manager.linksKept` в блоке (FR-043). Данные вымышленные (C14).
describe('FamilyChildren: смена управляющего (F8 T052, FR-023, FR-043)', () => {
  const MANAGER_KEYS = [
    'family.children.manager.action',
    'family.children.manager.select',
    'family.children.manager.save',
    'family.children.manager.cancel',
    'family.children.manager.linksKept',
  ] as const;

  function managerPath(childId: string): string {
    return `${CHILDREN_PATH}/${childId}/manager`;
  }

  type ChangeHandler = (child: ChildProfile, state: ServerState, init?: RequestInit) => Response;

  // CH-4 по умолчанию: управляющий из тела записан в состояние CH-1.
  const changeOnServer: ChangeHandler = (current, state, init) => {
    const { managerProfileId } = JSON.parse(init?.body as string) as { managerProfileId: string };
    const updated = child(current.id, current.displayName, managerProfileId);
    state.children = state.children.map((row) => (row.id === current.id ? updated : row));
    return jsonResponse(200, updated);
  };

  function renderManager({
    me = ME,
    children = [VASYA, ANYA],
    change = changeOnServer,
  }: { me?: Me; children?: ChildProfile[]; change?: ChangeHandler } = {}) {
    const state: ServerState = { me, children: [...children] };
    const handlers: Record<string, FetchHandler> = {
      'GET /api/me': () => jsonResponse(200, state.me),
      [`GET ${MEMBERS_PATH}`]: () => jsonResponse(200, MEMBERS),
      [`GET ${CHILDREN_PATH}`]: () =>
        jsonResponse(200, childProfilesResponseSchema.parse({ children: state.children })),
      [`POST ${CHILDREN_PATH}`]: (init) => createOnServer(state, init),
    };
    for (const row of children) {
      handlers[`PUT ${managerPath(row.id)}`] = (init) => change(row, state, init);
    }
    return { ...renderWithProviders(<FamilyChildren />, { route: '/', handlers }), state };
  }

  async function findRow(name: string): Promise<HTMLElement> {
    const list = await findChildrenList();
    return waitFor(() => {
      const row = within(list)
        .getAllByRole('listitem')
        .find((item) => within(item).queryByText(name) !== null);
      if (!row) throw new Error(`Нет строки ребёнка ${name}`);
      return row;
    });
  }

  function queryManagerAction(row: HTMLElement): HTMLButtonElement | null {
    return within(row).queryByRole<HTMLButtonElement>('button', {
      name: text('ru', 'family.children.manager.action'),
    });
  }

  async function openManagerForm(name: string): Promise<HTMLSelectElement> {
    const row = await findRow(name);
    const action = await waitFor(() => {
      const button = queryManagerAction(row);
      if (!button) throw new Error(`Нет действия «Сменить управляющего» у ${name}`);
      return button;
    });
    fireEvent.click(action);
    const select = await screen.findByRole('combobox', {
      name: text('ru', 'family.children.manager.select'),
    });
    expect(select).toBeInstanceOf(HTMLSelectElement);
    return select as HTMLSelectElement;
  }

  async function chooseManager(select: HTMLSelectElement, managerProfileId: string) {
    await waitFor(() => {
      expect(Array.from(select.options).some((option) => option.value === managerProfileId)).toBe(
        true,
      );
    });
    fireEvent.change(select, { target: { value: managerProfileId } });
  }

  function save(): void {
    fireEvent.click(
      screen.getByRole('button', { name: text('ru', 'family.children.manager.save') }),
    );
  }

  function childrenSection(): HTMLElement {
    const heading = screen.getByRole('heading', { name: text('ru', 'family.children.title') });
    const section = heading.closest('section');
    expect(section, 'блок «Детские профили» — <section>').not.toBeNull();
    return section as HTMLElement;
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T052 C15, FR-039: ключи family.children.manager.* есть в ru и en и различаются', () => {
    for (const key of MANAGER_KEYS) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  it('T052 FR-023, «Страницы web»: admin — «Сменить управляющего» в каждой строке; выбор family.children.manager.select — все участники E-4, в том числе сам admin', async () => {
    renderManager();

    for (const row of await findRows(2)) {
      await waitFor(() => {
        expect(queryManagerAction(row)).not.toBeNull();
      });
    }
    const select = await openManagerForm('Вася');
    await waitFor(() => {
      for (const member of MEMBERS.members) {
        const option = Array.from(select.options).find((row) => row.value === member.profileId);
        expect(option, member.displayName).toBeDefined();
        expect(option?.textContent).toContain(member.displayName);
      }
    });
    expect(select.options).toHaveLength(MEMBERS.members.length);
  });

  it.each([
    ['member Вера', 'Аня', () => ANYA, VERA, 'Вера'],
    ['сам admin', 'Вася', () => VASYA, ME.profile.id, ME.profile.displayName],
  ])(
    'T052 FR-023, US6 сценарий 1: новый управляющий — %s → один PUT /api/family/children/:id/manager с { managerProfileId }; перезапрос CH-1, в строке новый управляющий',
    async (_title, name, childOf, managerProfileId, managerName) => {
      const target = childOf();
      const { fetchMock } = renderManager();
      await findRows(2);
      const before = childrenCalls(fetchMock);

      await chooseManager(await openManagerForm(name), managerProfileId);
      save();

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'PUT', managerPath(target.id))).toHaveLength(1);
      });
      const sent = requestsTo(fetchMock, 'PUT', managerPath(target.id));
      expect(jsonBody(sent[0])).toEqual({ managerProfileId });
      expect(writeRequests(fetchMock)).toEqual([`PUT ${managerPath(target.id)}`]);
      await waitFor(() => {
        expect(childrenCalls(fetchMock)).toBeGreaterThan(before);
      });
      await waitFor(async () => {
        expect(visibleText((await findRow(name)).textContent)).toContain(
          withName('family.children.managerName', managerName),
        );
      });
    },
  );

  it('T052 FR-023: «Отмена» — запроса нет, выбор управляющего закрыт, управляющий прежний', async () => {
    const { fetchMock } = renderManager();

    const select = await openManagerForm('Вася');
    await chooseManager(select, VERA);
    fireEvent.click(
      screen.getByRole('button', { name: text('ru', 'family.children.manager.cancel') }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole('combobox', { name: text('ru', 'family.children.manager.select') }),
      ).toBeNull();
    });
    expect(writeRequests(fetchMock)).toEqual([]);
    expect(visibleText((await findRow('Вася')).textContent)).toContain(
      withName('family.children.managerName', 'Борис'),
    );
  });

  it('T052 FR-043, RK-4, US6 сценарий 10: после 200 CH-4 — family.children.manager.linksKept в блоке «Детские профили»; до смены сообщения нет', async () => {
    renderManager();
    await findRows(2);
    expect(screen.queryByText(text('ru', 'family.children.manager.linksKept'))).toBeNull();

    await chooseManager(await openManagerForm('Вася'), VERA);
    save();

    const message = await screen.findByText(text('ru', 'family.children.manager.linksKept'));
    expect(childrenSection().contains(message)).toBe(true);
  });

  it('T052 R-11, S-5, FR-016: после 200 CH-4 кэш данных профиля ребёнка (ключи [profile, <id>]) сброшен — удалён или помечен устаревшим', async () => {
    const { queryClient } = renderManager();
    const key = ['profile', VASYA.id, 'wishes'];
    queryClient.setQueryData(key, { wishes: [], nextCursor: null });
    await findRows(2);

    await chooseManager(await openManagerForm('Вася'), VERA);
    save();

    await screen.findByText(text('ru', 'family.children.manager.linksKept'));
    await waitFor(() => {
      const query = queryClient.getQueryCache().find({ queryKey: key, exact: true });
      expect(query === undefined || query.state.isInvalidated, 'кэш профиля ребёнка').toBe(true);
    });
  });

  it('T052 «Страницы web», ответы форм: 404 → errors.notFound и перезапрос CH-1; сообщения linksKept нет', async () => {
    const { fetchMock } = renderManager({ change: () => errorResponse(404, 'NOT_FOUND') });
    await findRows(2);
    const before = childrenCalls(fetchMock);

    await chooseManager(await openManagerForm('Вася'), VERA);
    save();

    await findAlert(text('ru', 'errors.notFound'));
    await waitFor(() => {
      expect(childrenCalls(fetchMock)).toBeGreaterThan(before);
    });
    expect(screen.queryByText(text('ru', 'family.children.manager.linksKept'))).toBeNull();
  });

  it.each(['ru', 'en'] as const)(
    'T052 FR-003, US6 сценарий 8: member, в том числе управляющий, действия «Сменить управляющего» не видит (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderManager({ me: MEMBER_ME });

      const rows = await findRows(2, language);
      // Действия появляются после E-2; ждём ответ E-2 и CH-1.
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', '/api/me').length).toBeGreaterThan(0);
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      for (const row of rows) {
        expect(
          within(row).queryByRole('button', {
            name: text(language, 'family.children.manager.action'),
          }),
        ).toBeNull();
      }
      expect(
        screen.queryByRole('combobox', { name: text(language, 'family.children.manager.select') }),
      ).toBeNull();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );
});

// F8 T060 · US7, изменение имени и удаление: CH-3 `PATCH /api/family/children/:profileId`, CH-5
// `DELETE /api/family/children/:profileId` (specs/007-child-profiles/contracts/api.md, «Страницы web»,
// «Ключи i18n»; research.md R-11; FR-029, FR-030; US7 сценарий 4). admin в строке ребёнка —
// «Изменить имя»: поле `family.children.rename.name`, «Сохранить» — один CH-3 с `{ displayName }`,
// «Отмена» — без запроса; пустое имя — `family.children.errors.nameRequired` до запроса. «Удалить» —
// `ConfirmDialog` с именем ребёнка и текстом об удалении без восстановления; отмена — без запроса,
// фокус на «Удалить»; подтверждение — один CH-5 без тела, после `204` перезапрос CH-1 и сброс кэша
// профиля ребёнка (`['profile', <id>]`). `404` — `errors.notFound` и перезапрос CH-1. Поле и кнопки
// изменения имени ищутся в строке ребёнка: подписи совпадают с формой создания и сменой управляющего.
// Изменение имени у member-управляющего — US8. Данные вымышленные (C14).
describe('FamilyChildren: изменение имени и удаление (F8 T060, FR-029, FR-030)', () => {
  const RENAME_KEYS = [
    'family.children.rename.action',
    'family.children.rename.name',
    'family.children.rename.save',
    'family.children.rename.cancel',
  ] as const;
  const DELETE_KEYS = [
    'family.children.delete.action',
    'family.children.delete.confirmTitle',
    'family.children.delete.confirmText',
    'family.children.delete.confirm',
    'family.children.delete.cancel',
  ] as const;

  function childPath(childId: string): string {
    return `${CHILDREN_PATH}/${childId}`;
  }

  type ChildHandler = (child: ChildProfile, state: ServerState, init?: RequestInit) => Response;

  // CH-3 по умолчанию: имя из тела записано в состояние CH-1.
  const renameOnServer: ChildHandler = (current, state, init) => {
    const { displayName } = JSON.parse(init?.body as string) as { displayName: string };
    const updated = { ...current, displayName };
    state.children = state.children.map((row) => (row.id === current.id ? updated : row));
    return jsonResponse(200, updated);
  };

  // CH-5 по умолчанию: детский профиль удалён из состояния CH-1.
  const deleteOnServer: ChildHandler = (current, state) => {
    state.children = state.children.filter((row) => row.id !== current.id);
    return new Response(null, { status: 204 });
  };

  function renderEdit({
    me = ME,
    children = [VASYA, ANYA],
    rename = renameOnServer,
    remove = deleteOnServer,
  }: { me?: Me; children?: ChildProfile[]; rename?: ChildHandler; remove?: ChildHandler } = {}) {
    const state: ServerState = { me, children: [...children] };
    const handlers: Record<string, FetchHandler> = {
      'GET /api/me': () => jsonResponse(200, state.me),
      [`GET ${MEMBERS_PATH}`]: () => jsonResponse(200, MEMBERS),
      [`GET ${CHILDREN_PATH}`]: () =>
        jsonResponse(200, childProfilesResponseSchema.parse({ children: state.children })),
    };
    for (const row of children) {
      handlers[`PATCH ${childPath(row.id)}`] = (init) => rename(row, state, init);
      handlers[`DELETE ${childPath(row.id)}`] = (init) => remove(row, state, init);
    }
    return { ...renderWithProviders(<FamilyChildren />, { route: '/', handlers }), state };
  }

  async function findRow(name: string): Promise<HTMLElement> {
    const list = await findChildrenList();
    return waitFor(() => {
      const row = within(list)
        .getAllByRole('listitem')
        .find((item) => within(item).queryByText(name) !== null);
      if (!row) throw new Error(`Нет строки ребёнка ${name}`);
      return row;
    });
  }

  async function findAction(row: HTMLElement, key: string): Promise<HTMLButtonElement> {
    return waitFor(() => {
      const button = within(row).queryByRole<HTMLButtonElement>('button', {
        name: text('ru', key),
      });
      if (!button) throw new Error(`Нет действия ${key} в строке`);
      return button;
    });
  }

  async function openRename(name: string): Promise<{ row: HTMLElement; input: HTMLInputElement }> {
    const row = await findRow(name);
    fireEvent.click(await findAction(row, 'family.children.rename.action'));
    const input = await waitFor(() => {
      const field = within(row).getByLabelText(text('ru', 'family.children.rename.name'));
      expect(field).toBeInstanceOf(HTMLInputElement);
      return field as HTMLInputElement;
    });
    return { row, input };
  }

  function clickIn(row: HTMLElement, key: string): void {
    fireEvent.click(within(row).getByRole('button', { name: text('ru', key) }));
  }

  async function openDelete(
    name: string,
  ): Promise<{ action: HTMLButtonElement; dialog: HTMLElement }> {
    const row = await findRow(name);
    const action = await findAction(row, 'family.children.delete.action');
    fireEvent.click(action);
    const dialog = await findDialog(withName('family.children.delete.confirmTitle', name));
    return { action, dialog };
  }

  function childrenSection(): HTMLElement {
    const heading = screen.getByRole('heading', { name: text('ru', 'family.children.title') });
    const section = heading.closest('section');
    expect(section, 'блок «Детские профили» — <section>').not.toBeNull();
    return section as HTMLElement;
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T060 C15, FR-039: ключи family.children.rename.* и family.children.delete.* есть в ru и en и различаются; confirmTitle содержит {{name}}', () => {
    for (const key of [...RENAME_KEYS, ...DELETE_KEYS]) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
    expect(text('ru', 'family.children.delete.confirmTitle')).toContain('{{name}}');
    expect(text('en', 'family.children.delete.confirmTitle')).toContain('{{name}}');
  });

  describe('изменение имени (FR-029)', () => {
    it('T060 FR-029, «Страницы web»: admin — «Изменить имя» и «Удалить» в каждой строке', async () => {
      renderEdit();

      for (const row of await findRows(2)) {
        expect(await findAction(row, 'family.children.rename.action')).toBeDefined();
        expect(await findAction(row, 'family.children.delete.action')).toBeDefined();
      }
    });

    it('T060 FR-029, AC-13, US7 сценарий 1: «Сохранить» → один PATCH /api/family/children/:id с { displayName }; перезапрос CH-1, в строке новое имя', async () => {
      const { fetchMock } = renderEdit();
      await findRows(2);
      const before = childrenCalls(fetchMock);

      const { row, input } = await openRename('Вася');
      fireEvent.change(input, { target: { value: 'Василий' } });
      clickIn(row, 'family.children.rename.save');

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'PATCH', childPath(VASYA.id))).toHaveLength(1);
      });
      expect(jsonBody(requestsTo(fetchMock, 'PATCH', childPath(VASYA.id))[0])).toEqual({
        displayName: 'Василий',
      });
      expect(writeRequests(fetchMock)).toEqual([`PATCH ${childPath(VASYA.id)}`]);
      await waitFor(() => {
        expect(childrenCalls(fetchMock)).toBeGreaterThan(before);
      });
      expect(await findRow('Василий')).toBeDefined();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('T060 FR-029: «Отмена» — запроса нет, поле имени закрыто, имя прежнее', async () => {
      const { fetchMock } = renderEdit();

      const { row, input } = await openRename('Вася');
      fireEvent.change(input, { target: { value: 'Василий' } });
      clickIn(row, 'family.children.rename.cancel');

      await waitFor(() => {
        expect(within(row).queryByLabelText(text('ru', 'family.children.rename.name'))).toBeNull();
      });
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(within(await findRow('Вася')).getByText('Вася')).toBeDefined();
    });

    it.each([
      ['пустое', ''],
      ['только пробелы', '   '],
    ])(
      'T060 FR-006: имя %s → family.children.errors.nameRequired под полем, запроса нет',
      async (_name, value) => {
        const { fetchMock } = renderEdit();

        const { row, input } = await openRename('Вася');
        fireEvent.change(input, { target: { value } });
        clickIn(row, 'family.children.rename.save');

        await waitFor(() => {
          expect(fieldErrorText(input)).toBe(text('ru', 'family.children.errors.nameRequired'));
        });
        expect(requestsTo(fetchMock, 'PATCH', childPath(VASYA.id))).toHaveLength(0);
        expect(writeRequests(fetchMock)).toEqual([]);
      },
    );

    it('T060 «Страницы web», ответы форм: 400 с fields [{ displayName, too_big }] → ошибка под полем (fieldErrorKey)', async () => {
      const { fetchMock } = renderEdit({
        rename: () =>
          errorResponse(400, 'VALIDATION_ERROR', [{ path: 'displayName', code: 'too_big' }]),
      });

      const { row, input } = await openRename('Вася');
      fireEvent.change(input, { target: { value: 'Василий' } });
      clickIn(row, 'family.children.rename.save');

      await waitFor(() => {
        expect(fieldErrorText(input)).toBe(text('ru', fieldErrorKey('too_big')));
      });
      expect(requestsTo(fetchMock, 'PATCH', childPath(VASYA.id))).toHaveLength(1);
    });

    it('T060 FR-034, «Страницы web», ответы форм: 404 CH-3 → errors.notFound и перезапрос CH-1', async () => {
      const { fetchMock } = renderEdit({ rename: () => errorResponse(404, 'NOT_FOUND') });
      await findRows(2);
      const before = childrenCalls(fetchMock);

      const { row, input } = await openRename('Вася');
      fireEvent.change(input, { target: { value: 'Василий' } });
      clickIn(row, 'family.children.rename.save');

      await findAlert(text('ru', 'errors.notFound'));
      await waitFor(() => {
        expect(childrenCalls(fetchMock)).toBeGreaterThan(before);
      });
    });
  });

  describe('удаление (FR-030, FR-031)', () => {
    it('T060 FR-030, US7 сценарий 4: «Удалить» → ConfirmDialog: заголовок family.children.delete.confirmTitle с именем ребёнка, текст family.children.delete.confirmText; запроса нет', async () => {
      const { fetchMock } = renderEdit();

      const { dialog } = await openDelete('Вася');

      expect(dialog.getAttribute('role')).toBe('alertdialog');
      expect(within(dialog).getByRole('heading').textContent).toBe(
        withName('family.children.delete.confirmTitle', 'Вася'),
      );
      expect(visibleText(dialog.textContent)).toContain(
        withName('family.children.delete.confirmText', 'Вася'),
      );
      expect(
        within(dialog).getByRole('button', { name: text('ru', 'family.children.delete.confirm') }),
      ).toBeDefined();
      expect(writeRequests(fetchMock)).toEqual([]);
    });

    it('T060 FR-030, N-UX-02, US7 сценарий 4: «Отмена» — запроса нет, диалог закрыт, фокус на кнопке «Удалить» той же строки, ребёнок в списке', async () => {
      const { fetchMock } = renderEdit();

      const { action, dialog } = await openDelete('Вася');
      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'family.children.delete.cancel') }),
      );

      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
      expect(document.activeElement).toBe(action);
      expect(writeRequests(fetchMock)).toEqual([]);
      await findRows(2);
    });

    it('T060 FR-031, R-11: подтверждение → один DELETE /api/family/children/:id без тела; после 204 перезапрос CH-1, строки нет, диалог закрыт', async () => {
      const { fetchMock } = renderEdit();
      await findRows(2);
      const before = childrenCalls(fetchMock);

      const { dialog } = await openDelete('Вася');
      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'family.children.delete.confirm') }),
      );

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'DELETE', childPath(VASYA.id))).toHaveLength(1);
      });
      expectNoBody(requestsTo(fetchMock, 'DELETE', childPath(VASYA.id))[0]);
      expect(writeRequests(fetchMock)).toEqual([`DELETE ${childPath(VASYA.id)}`]);
      await waitFor(() => {
        expect(childrenCalls(fetchMock)).toBeGreaterThan(before);
      });
      const [row] = await findRows(1);
      expect(within(row as HTMLElement).getByText('Аня')).toBeDefined();
      expect(within(childrenSection()).queryByText('Вася')).toBeNull();
      expect(queryDialog()).toBeNull();
    });

    it('T060 R-11, S-5, FR-016: после 204 CH-5 кэш данных профиля ребёнка (ключи [profile, <id>]) сброшен — удалён или помечен устаревшим', async () => {
      const { queryClient } = renderEdit();
      const key = ['profile', VASYA.id, 'wishes'];
      queryClient.setQueryData(key, { wishes: [], nextCursor: null });
      await findRows(2);

      const { dialog } = await openDelete('Вася');
      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'family.children.delete.confirm') }),
      );

      await findRows(1);
      await waitFor(() => {
        const query = queryClient.getQueryCache().find({ queryKey: key, exact: true });
        expect(query === undefined || query.state.isInvalidated, 'кэш профиля ребёнка').toBe(true);
      });
    });

    it('T060 «Страницы web», ответы форм: 404 CH-5 → errors.notFound и перезапрос CH-1', async () => {
      const { fetchMock } = renderEdit({ remove: () => errorResponse(404, 'NOT_FOUND') });
      await findRows(2);
      const before = childrenCalls(fetchMock);

      const { dialog } = await openDelete('Вася');
      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'family.children.delete.confirm') }),
      );

      await findAlert(text('ru', 'errors.notFound'));
      await waitFor(() => {
        expect(childrenCalls(fetchMock)).toBeGreaterThan(before);
      });
      expect(requestsTo(fetchMock, 'DELETE', childPath(VASYA.id))).toHaveLength(1);
    });

    // F6 T084 · specs/010-reservations/spec.md US7.3, FR-047, AC-13. Реализация — F8: падение
    // подтверждает T086.
    it.each(['ru', 'en'] as const)(
      'F6 T084 US7.3, FR-047, AC-13: диалог — только имя и прежний текст; запросов кроме E-2, E-4, CH-1 и CH-5 нет; итог — как у семьи без этого ребёнка (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const requestKeys = (fetchMock: Parameters<typeof allRequests>[0]) => [
          ...new Set(allRequests(fetchMock).map(({ method, url }) => `${method} ${url.pathname}`)),
        ];
        const allowed = ['GET /api/me', `GET ${MEMBERS_PATH}`, `GET ${CHILDREN_PATH}`];
        const reference = renderEdit({ children: [ANYA] });
        await findRows(1, language);
        await settle();
        const expected = document.body.textContent;
        reference.unmount();

        const { fetchMock } = renderEdit();
        const [vasya] = await findRows(2, language);
        const action = await within(vasya as HTMLElement).findByRole('button', {
          name: text(language, 'family.children.delete.action'),
        });
        fireEvent.click(action);
        const title = withName('family.children.delete.confirmTitle', 'Вася', language);
        const dialog = await findDialog(title);
        await settle();

        expect(dialog.textContent).toBe(
          [
            title,
            text(language, 'family.children.delete.confirmText'),
            text(language, 'family.children.delete.cancel'),
            text(language, 'family.children.delete.confirm'),
          ].join(''),
        );
        expect(requestKeys(fetchMock).sort()).toEqual([...allowed].sort());

        fireEvent.click(
          within(dialog).getByRole('button', {
            name: text(language, 'family.children.delete.confirm'),
          }),
        );
        await findRows(1, language);
        await settle();

        expect(queryDialog()).toBeNull();
        expect(document.body.textContent).toBe(expected);
        expect(requestKeys(fetchMock).sort()).toEqual(
          [...allowed, `DELETE ${childPath(VASYA.id)}`].sort(),
        );
      },
    );

    // Литералы: ключ нельзя дополнить сообщением о бронях незаметно.
    it('F6 T084 FR-047: family.children.delete.confirmText в ru и en — прежний', () => {
      expect(text('ru', 'family.children.delete.confirmText')).toBe(
        'Будут удалены желания, вишлисты и события детского профиля, ссылки на его вишлисты перестанут работать. Восстановить их нельзя.',
      );
      expect(text('en', 'family.children.delete.confirmText')).toBe(
        'The child profile’s wishes, wishlists and events will be deleted, and links to its wishlists will stop working. They cannot be restored.',
      );
    });
  });
});

// F8 T064 · US8, действия по ролям (FR-028; US8 сценарии 1…3; docs/permissions.md, «Семья»; Edge
// Cases — управляющий снят с роли admin). member видит все детские профили с управляющими;
// создания, смены управляющего и удаления у member нет ни в одной строке; «Изменить имя» — только в
// строках детей с `manager.profileId` = `Me.profile.id`. admin — все три действия в каждой строке,
// в том числе у ребёнка, которым управляет сам. Пустой список — `family.children.empty`; форма
// создания только у admin. Данные вымышленные (C14).
describe('FamilyChildren: действия по ролям (F8 T064, FR-028, US8)', () => {
  const ACTION_KEYS = [
    'family.children.rename.action',
    'family.children.manager.action',
    'family.children.delete.action',
  ] as const;

  // Ребёнок под управлением Веры: для member Бориса — чужой.
  const LIZA = child('00000000-0000-4000-8000-000000000723', 'Лиза', VERA);

  function childPath(childId: string): string {
    return `${CHILDREN_PATH}/${childId}`;
  }

  function renderRoles({
    me = MEMBER_ME,
    children = [VASYA, ANYA, LIZA],
  }: { me?: Me; children?: ChildProfile[] } = {}) {
    const state: ServerState = { me, children: [...children] };
    const handlers: Record<string, FetchHandler> = {
      'GET /api/me': () => jsonResponse(200, state.me),
      [`GET ${MEMBERS_PATH}`]: () => jsonResponse(200, MEMBERS),
      [`GET ${CHILDREN_PATH}`]: () =>
        jsonResponse(200, childProfilesResponseSchema.parse({ children: state.children })),
    };
    for (const row of children) {
      handlers[`PATCH ${childPath(row.id)}`] = (init) => {
        const { displayName } = JSON.parse(init?.body as string) as { displayName: string };
        const updated = { ...row, displayName };
        state.children = state.children.map((item) => (item.id === row.id ? updated : item));
        return jsonResponse(200, updated);
      };
    }
    return { ...renderWithProviders(<FamilyChildren />, { route: '/', handlers }), state };
  }

  function rowOf(rows: HTMLElement[], name: string): HTMLElement {
    const row = rows.find((item) => within(item).queryByText(name) !== null);
    if (!row) throw new Error(`Нет строки ребёнка ${name}`);
    return row;
  }

  function queryAction(row: HTMLElement, key: string, language: Language = 'ru') {
    return within(row).queryByRole<HTMLButtonElement>('button', { name: text(language, key) });
  }

  async function findAction(
    row: HTMLElement,
    key: string,
    language: Language = 'ru',
  ): Promise<HTMLButtonElement> {
    return waitFor(() => {
      const button = queryAction(row, key, language);
      if (!button) throw new Error(`Нет действия ${key} в строке`);
      return button;
    });
  }

  // Действия зависят от E-2: ждём ответ E-2 и перерисовку, затем проверяем отсутствие.
  async function settleMe(fetchMock: Parameters<typeof requestsTo>[0]): Promise<void> {
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/me').length).toBeGreaterThan(0);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T064 FR-028, AC-15, US8 сценарий 1: member видит все детские профили с управляющими, в том числе чужих (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRoles();

      const rows = await findRows(3, language);
      for (const [name, manager] of [
        ['Вася', 'Борис'],
        ['Аня', ME.profile.displayName],
        ['Лиза', 'Вера'],
      ] as const) {
        expect(visibleText(rowOf(rows, name).textContent)).toContain(
          withName('family.children.managerName', manager, language),
        );
      }
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it.each(['ru', 'en'] as const)(
    'T064 FR-003, FR-029, permissions.md «Семья», US8 сценарий 3: member — «Сменить управляющего» и «Удалить» нет ни в одной строке, в том числе у своего ребёнка; «Изменить имя» у чужих детей нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRoles();

      const rows = await findRows(3, language);
      await settleMe(fetchMock);
      for (const row of rows) {
        expect(queryAction(row, 'family.children.manager.action', language)).toBeNull();
        expect(queryAction(row, 'family.children.delete.action', language)).toBeNull();
      }
      for (const name of ['Аня', 'Лиза']) {
        expect(
          queryAction(rowOf(rows, name), 'family.children.rename.action', language),
        ).toBeNull();
      }
      expect(
        screen.queryByRole('combobox', { name: text(language, 'family.children.manager.select') }),
      ).toBeNull();
      expect(queryDialog()).toBeNull();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('T064 FR-029, permissions.md «Семья»: member без своих детей — ни одного действия в строках', async () => {
    const { fetchMock } = renderRoles({ children: [ANYA, LIZA] });

    const rows = await findRows(2);
    await settleMe(fetchMock);
    for (const row of rows) {
      for (const key of ACTION_KEYS) {
        expect(queryAction(row, key), key).toBeNull();
      }
      expect(within(row).queryAllByRole('button')).toHaveLength(0);
    }
  });

  it.each(['ru', 'en'] as const)(
    'T064 FR-029, US8 сценарий 3: member-управляющий — «Изменить имя» в строке своего ребёнка, без «Сменить управляющего» и «Удалить» (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderRoles();

      const rows = await findRows(3, language);
      const own = rowOf(rows, 'Вася');
      expect(await findAction(own, 'family.children.rename.action', language)).toBeDefined();
      expect(queryAction(own, 'family.children.manager.action', language)).toBeNull();
      expect(queryAction(own, 'family.children.delete.action', language)).toBeNull();
    },
  );

  it('T064 FR-029, AC-13, Edge Cases (управляющий снят с роли admin): member-управляющий «Сохранить» → один PATCH /api/family/children/:id с { displayName }; перезапрос CH-1, в строке новое имя', async () => {
    const { fetchMock } = renderRoles();
    const rows = await findRows(3);
    const before = childrenCalls(fetchMock);

    const own = rowOf(rows, 'Вася');
    fireEvent.click(await findAction(own, 'family.children.rename.action'));
    const input = await waitFor(() => {
      const field = within(own).getByLabelText(text('ru', 'family.children.rename.name'));
      expect(field).toBeInstanceOf(HTMLInputElement);
      return field as HTMLInputElement;
    });
    fireEvent.change(input, { target: { value: 'Василий' } });
    fireEvent.click(
      within(own).getByRole('button', { name: text('ru', 'family.children.rename.save') }),
    );

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'PATCH', childPath(VASYA.id))).toHaveLength(1);
    });
    expect(jsonBody(requestsTo(fetchMock, 'PATCH', childPath(VASYA.id))[0])).toEqual({
      displayName: 'Василий',
    });
    expect(writeRequests(fetchMock)).toEqual([`PATCH ${childPath(VASYA.id)}`]);
    await waitFor(() => {
      expect(childrenCalls(fetchMock)).toBeGreaterThan(before);
    });
    await waitFor(async () => {
      expect(within(await findChildrenList()).getByText('Василий')).toBeDefined();
    });
  });

  it.each(['ru', 'en'] as const)(
    'T064 FR-023, FR-029, FR-030, permissions.md «Семья»: admin — все три действия в каждой строке, в том числе у ребёнка, которым управляет сам (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderRoles({ me: ME });

      for (const row of await findRows(3, language)) {
        for (const key of ACTION_KEYS) {
          expect(await findAction(row, key, language), key).toBeDefined();
        }
      }
    },
  );

  it.each(['ru', 'en'] as const)(
    'T064 FR-028, FR-003, US8 сценарий 2: детских профилей нет — member видит family.children.empty, формы создания нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRoles({ children: [] });

      expect(await screen.findByText(text(language, 'family.children.empty'))).toBeDefined();
      await settleMe(fetchMock);
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      expect(screen.queryByLabelText(text(language, 'family.children.create.name'))).toBeNull();
      expect(
        screen.queryByRole('button', { name: text(language, 'family.children.create.submit') }),
      ).toBeNull();
      expect(screen.queryByText(text(language, 'family.children.create.title'))).toBeNull();
    },
  );

  it.each(['ru', 'en'] as const)(
    'T064 FR-028, FR-001, US8 сценарий 2: детских профилей нет — admin видит family.children.empty и форму создания (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderRoles({ me: ME, children: [] });

      expect(await screen.findByText(text(language, 'family.children.empty'))).toBeDefined();
      expect(await screen.findByText(text(language, 'family.children.create.title'))).toBeDefined();
      expect(await findInput(text(language, 'family.children.create.name'))).toBeDefined();
      expect(await findButton(text(language, 'family.children.create.submit'))).toBeDefined();
    },
  );
});
