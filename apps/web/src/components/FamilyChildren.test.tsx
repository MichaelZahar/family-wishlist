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
  expectBidiIsolated,
  fieldErrorText,
  findAlert,
  findButton,
  findInput,
  jsonBody,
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
