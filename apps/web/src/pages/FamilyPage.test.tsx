import {
  familyRenameInputSchema,
  membersResponseSchema,
  passwordResetLinkSchema,
  type Me,
  type Member,
  type MembersResponse,
  type PasswordResetLink,
} from '@family-wishlist/shared';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { familyMembersQueryKey } from '../api/query-keys';
import { RequireAuth } from '../auth/RequireAuth';
import { meQueryKey } from '../auth/use-me';
import i18n from '../i18n';
import { fieldErrorKey } from '../i18n/error-message';
import {
  allRequests,
  deferredResponse,
  expectNoBody,
  expectNotInMarkup,
  expectNotPersisted,
  fieldErrorText,
  findAlert,
  findButton,
  findDialog,
  findInput,
  findStatus,
  jsonBody,
  queryDialog,
  removeClipboard,
  requestsTo,
  stubClipboard,
  writeRequests,
} from '../test/page';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  translation,
  type FetchHandler,
  type FetchHandlers,
  type FetchMock,
} from '../test/render';
import { settle } from '../test/reminders';
import { expectNoSignal, expectOneSignal, openOtherTab } from '../test/session-channel';
import { FamilyPage } from './FamilyPage';

// T035 · FR-030, E-4 `GET /api/family/members` (contracts/api.md). Данные вымышленные (C14).

type Language = 'ru' | 'en';

const MEMBERS_ROUTE = 'GET /api/family/members';
// F8 T024 (P-21): блок «Детские профили» запрашивает CH-1; сценарии F1, F7 идут без детских профилей.
const CHILDREN_ROUTE = 'GET /api/family/children';
const NO_CHILDREN: FetchHandler = () => jsonResponse(200, { children: [] });
const LOGIN = 'страница входа';

const ME: Me = makeMe({
  family: { id: '00000000-0000-4000-8000-000000000003', name: 'Семья Тестовых' },
});

const MEMBERS: MembersResponse = membersResponseSchema.parse({
  members: [
    { profileId: ME.profile.id, displayName: ME.profile.displayName, role: 'admin' },
    { profileId: '00000000-0000-4000-8000-000000000012', displayName: 'Борис', role: 'member' },
    { profileId: '00000000-0000-4000-8000-000000000013', displayName: 'Вера', role: 'member' },
  ],
});

const ROLE_KEYS = { admin: 'family.roles.admin', member: 'family.roles.member' } as const;

// Строка локали по ключу; отсутствие ключа — провал ожидания, а не `undefined` в запросе.
function text(language: Language, key: string): string {
  const value = translation(language, key);
  expect(value, `в ${language}.json нет ключа ${key}`).toBeTruthy();
  return value ?? '';
}

function TestRoutes() {
  return (
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/" element={<FamilyPage />} />
      </Route>
      <Route path="/login" element={<p>{LOGIN}</p>} />
    </Routes>
  );
}

function renderFamily(members: FetchHandler, me: Me = ME) {
  return renderWithProviders(<TestRoutes />, {
    route: '/',
    me,
    handlers: { [MEMBERS_ROUTE]: members, [CHILDREN_ROUTE]: NO_CHILDREN },
  });
}

function pathOf(input: RequestInfo | URL): string {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(url, 'http://localhost').pathname;
}

function membersCalls(fetchMock: FetchMock): unknown[] {
  return fetchMock.mock.calls.filter(
    ([input, init]) => (init?.method ?? 'GET') === 'GET' && pathOf(input) === '/api/family/members',
  );
}

// Страница отрисована: запрос `me` завершён, заголовок на месте.
async function findPageTitle(language: Language): Promise<HTMLElement> {
  return screen.findByRole('heading', { level: 1, name: text(language, 'family.title') });
}

describe('FamilyPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T035, N-UX-04: ключи ролей есть в локали %s и различаются',
    (language) => {
      expect(text(language, ROLE_KEYS.admin)).not.toBe(text(language, ROLE_KEYS.member));
    },
  );

  it('T035, FR-030, E-4: запрашивает GET /api/family/members и показывает участников с именем и ролью', async () => {
    const { fetchMock } = renderFamily(() => jsonResponse(200, MEMBERS));

    const items = await screen.findAllByRole('listitem');
    expect(items).toHaveLength(MEMBERS.members.length);
    for (const member of MEMBERS.members) {
      const item = items.find((candidate) => candidate.textContent.includes(member.displayName));
      expect(item, member.displayName).toBeDefined();
      if (!item) continue;
      expect(within(item).getByText(member.displayName)).toBeDefined();
      expect(within(item).getByText(text('ru', ROLE_KEYS[member.role]))).toBeDefined();
      const otherRole = member.role === 'admin' ? 'member' : 'admin';
      expect(within(item).queryByText(text('ru', ROLE_KEYS[otherRole]))).toBeNull();
    }
    expect(membersCalls(fetchMock)).toHaveLength(1);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['ru', 'en'] as const)(
    'T035, N-UX-04: заголовок и роли показаны переводом локали %s',
    async (language) => {
      await i18n.changeLanguage(language);
      renderFamily(() => jsonResponse(200, MEMBERS));

      await findPageTitle(language);
      const items = await screen.findAllByRole('listitem');
      const roles = items.map((item) =>
        within(item).queryByText(text(language, ROLE_KEYS.admin)) ? 'admin' : 'member',
      );
      expect(roles.filter((role) => role === 'admin')).toHaveLength(1);
      expect(screen.getAllByText(text(language, ROLE_KEYS.member)).length).toBeGreaterThanOrEqual(
        2,
      );
      // Сырые значения роли из контракта в разметку не попадают.
      for (const item of items) {
        expect(within(item).queryByText('admin')).toBeNull();
        expect(within(item).queryByText('member')).toBeNull();
      }
    },
  );

  it('T035, FR-030: показывает название семьи из Me', async () => {
    renderFamily(() => jsonResponse(200, MEMBERS));

    await findPageTitle('ru');
    expect(await screen.findByText((content) => content.includes(ME.family.name))).toBeDefined();
  });

  it('T035, FR-030: список строится из ответа E-4, а не из Me', async () => {
    const onlyOther: MembersResponse = {
      members: [
        { profileId: '00000000-0000-4000-8000-000000000021', displayName: 'Глеб', role: 'member' },
      ],
    };
    renderFamily(() => jsonResponse(200, onlyOther));

    const items = await screen.findAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(within(items[0] as HTMLElement).getByText('Глеб')).toBeDefined();
    expect(within(items[0] as HTMLElement).getByText(text('ru', ROLE_KEYS.member))).toBeDefined();
  });

  it('T035: пока запрос участников идёт — role="status" с app.loading, без списка и ошибки', async () => {
    renderFamily(() => new Promise<Response>(() => {}));

    await findPageTitle('ru');
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(text('ru', 'app.loading'));
    });
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['500 INTERNAL_ERROR', () => errorResponse(500, 'INTERNAL_ERROR')],
    [
      'сетевая ошибка',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ] satisfies [string, FetchHandler][])(
    'T035: ошибка запроса участников (%s) показывает errors.generic в role="alert"',
    async (_name, handler) => {
      renderFamily(handler);

      await findPageTitle('ru');
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(text('ru', 'errors.generic'));
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      expect(screen.queryByRole('status')).toBeNull();
    },
  );

  it('T035, C14: в разметке страницы нет email', async () => {
    const { container } = renderFamily(() => jsonResponse(200, MEMBERS));

    expect(await screen.findAllByRole('listitem')).toHaveLength(MEMBERS.members.length);
    expect(container.innerHTML).not.toContain(ME.user.email);
    expect(container.innerHTML).not.toContain('@');
  });
});

// T059 · User Story 4, E-5 `POST /api/family/members/:profileId/password-reset` (contracts/api.md;
// research.md, R-6); `docs/permissions.md`, «Семья». Токен — заведомо фиктивная строка (C14).

const FAKE_RESET_TOKEN = 'fake-reset-token-EEEEEEEEEEEEEEEEEEEEEEEE';
const RESET_LINK: PasswordResetLink = passwordResetLinkSchema.parse({
  url: `http://localhost:5173/reset-password#${FAKE_RESET_TOKEN}`,
  expiresAt: '2026-11-15T12:00:00.000Z',
});

const RESET_KEYS = [
  'family.reset.action',
  'family.reset.linkLabel',
  'family.reset.linkHint',
  'family.reset.expiresAt',
  'family.reset.copy',
  'family.reset.copied',
  'family.reset.close',
] as const;

const MEMBER_ME: Me = makeMe({
  user: { id: '00000000-0000-4000-8000-000000000011', email: 'boris@example.test' },
  profile: { id: '00000000-0000-4000-8000-000000000012', displayName: 'Борис', language: 'ru' },
  family: ME.family,
  role: 'member',
});

function memberNamed(displayName: string): Member {
  const member = MEMBERS.members.find((candidate) => candidate.displayName === displayName);
  if (!member) throw new Error(`Нет участника ${displayName}`);
  return member;
}

const SELF = memberNamed(ME.profile.displayName);
const BORIS = memberNamed('Борис');

function resetPath(member: Member): string {
  return `/api/family/members/${member.profileId}/password-reset`;
}

function renderFamilyWithReset(reset: FetchHandler = () => jsonResponse(201, RESET_LINK), me = ME) {
  const handlers: FetchHandlers = {
    [MEMBERS_ROUTE]: () => jsonResponse(200, MEMBERS),
    [CHILDREN_ROUTE]: NO_CHILDREN,
  };
  for (const member of MEMBERS.members) handlers[`POST ${resetPath(member)}`] = reset;
  return renderWithProviders(<TestRoutes />, { route: '/', me, handlers });
}

async function findMemberItem(member: Member): Promise<HTMLElement> {
  const items = await screen.findAllByRole('listitem');
  const item = items.find((candidate) => candidate.textContent.includes(member.displayName));
  if (!item) throw new Error(`Нет строки участника ${member.displayName}`);
  return item;
}

async function findResetAction(member: Member, language: Language = 'ru') {
  const item = await findMemberItem(member);
  return within(item).getByRole<HTMLButtonElement>('button', {
    name: text(language, 'family.reset.action'),
  });
}

function queryResetLink(language: Language = 'ru'): HTMLElement | null {
  return screen.queryByRole('textbox', { name: text(language, 'family.reset.linkLabel') });
}

async function findResetLink(language: Language = 'ru'): Promise<HTMLInputElement> {
  const input = await screen.findByRole('textbox', {
    name: text(language, 'family.reset.linkLabel'),
  });
  expect(input).toBeInstanceOf(HTMLInputElement);
  return input as HTMLInputElement;
}

describe('FamilyPage: ссылка сброса пароля', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    removeClipboard();
    vi.restoreAllMocks();
  });

  it('T059, FR-034, N-UX-04: ключи family.reset.* есть в ru и en и различаются', () => {
    for (const key of RESET_KEYS) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  it.each(['ru', 'en'] as const)(
    'T059, US4-4, FR-021, FR-023, SC-004: действие «ссылка сброса» есть у каждого участника для admin и отсутствует для member (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const action = text(language, 'family.reset.action');

      const admin = renderFamilyWithReset();
      const adminItems = await screen.findAllByRole('listitem');
      expect(adminItems).toHaveLength(MEMBERS.members.length);
      for (const item of adminItems) {
        const button = within(item).getByRole<HTMLButtonElement>('button', { name: action });
        expect(button.disabled).toBe(false);
      }
      // Отрисовка ссылку не выпускает.
      expect(writeRequests(admin.fetchMock)).toEqual([]);
      expect(queryResetLink(language)).toBeNull();
      cleanup();

      const member = renderFamilyWithReset(undefined, MEMBER_ME);
      const memberItems = await screen.findAllByRole('listitem');
      expect(memberItems).toHaveLength(MEMBERS.members.length);
      expect(screen.queryByRole('button', { name: action })).toBeNull();
      expect(screen.queryAllByRole('button')).toHaveLength(0);
      expect(queryResetLink(language)).toBeNull();
      expect(writeRequests(member.fetchMock)).toEqual([]);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it.each(['ru', 'en'] as const)(
    'T059, AC-8, US4-1, FR-021, E-5: действие отправляет POST …/:profileId/password-reset без тела и показывает ссылку, срок и кнопку копирования (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock, queryClient } = renderFamilyWithReset();

      fireEvent.click(await findResetAction(BORIS, language));

      const link = await findResetLink(language);
      expect(link.value).toBe(RESET_LINK.url);
      expect(link.readOnly).toBe(true);
      expect(await screen.findByText(text(language, 'family.reset.linkHint'))).toBeDefined();
      expect((await findButton(text(language, 'family.reset.copy'))).disabled).toBe(false);
      // Срок действия — `<time dateTime="<ISO из ответа>">` с подписью, не сырая строка ISO.
      const expires = [...document.querySelectorAll('time')].find(
        (time) => time.getAttribute('datetime') === RESET_LINK.expiresAt,
      );
      expect(expires, 'срок действия ссылки').toBeDefined();
      expect(document.body.textContent).toContain(text(language, 'family.reset.expiresAt'));
      expect(document.body.textContent).not.toContain(RESET_LINK.expiresAt);

      const issued = requestsTo(fetchMock, 'POST', resetPath(BORIS));
      expect(issued).toHaveLength(1);
      expectNoBody(issued[0]);
      expect(writeRequests(fetchMock)).toEqual([`POST ${resetPath(BORIS)}`]);
      // Ссылка живёт только в состоянии страницы; список участников прежний.
      expectNotPersisted(FAKE_RESET_TOKEN, queryClient);
      expect(screen.getAllByRole('listitem')).toHaveLength(MEMBERS.members.length);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('T059, E-5: admin выпускает ссылку сброса для своего профиля', async () => {
    const { fetchMock } = renderFamilyWithReset();

    fireEvent.click(await findResetAction(SELF));

    expect((await findResetLink()).value).toBe(RESET_LINK.url);
    expect(writeRequests(fetchMock)).toEqual([`POST ${resetPath(SELF)}`]);
  });

  it('T059, US4-1: кнопка копирования пишет ссылку в буфер обмена и сообщает family.reset.copied в role="status"', async () => {
    const writeText = stubClipboard();
    renderFamilyWithReset();

    fireEvent.click(await findResetAction(BORIS));
    await findResetLink();
    expect(screen.queryByText(text('ru', 'family.reset.copied'))).toBeNull();
    fireEvent.click(await findButton(text('ru', 'family.reset.copy')));

    await findStatus(text('ru', 'family.reset.copied'));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(RESET_LINK.url);
    expect((await findResetLink()).value).toBe(RESET_LINK.url);
  });

  it('T059: ссылка показывается один раз — закрытие убирает её из разметки', async () => {
    const { fetchMock, queryClient } = renderFamilyWithReset();

    fireEvent.click(await findResetAction(BORIS));
    await findResetLink();
    fireEvent.click(await findButton(text('ru', 'family.reset.close')));

    await waitFor(() => {
      expect(queryResetLink()).toBeNull();
    });
    expect(screen.queryByRole('button', { name: text('ru', 'family.reset.copy') })).toBeNull();
    expect(screen.queryByText(text('ru', 'family.reset.linkHint'))).toBeNull();
    expectNotInMarkup(FAKE_RESET_TOKEN);
    expectNotInMarkup('/reset-password#');
    expectNotPersisted(FAKE_RESET_TOKEN, queryClient);
    // Закрытие новую ссылку не выпускает; список участников на месте.
    expect(writeRequests(fetchMock)).toHaveLength(1);
    expect(screen.getAllByRole('listitem')).toHaveLength(MEMBERS.members.length);
  });

  it.each([
    ['403 FORBIDDEN', 'errors.forbidden', () => errorResponse(403, 'FORBIDDEN')],
    ['404 NOT_FOUND', 'errors.notFound', () => errorResponse(404, 'NOT_FOUND')],
    ['429 RATE_LIMITED', 'errors.rateLimited', () => errorResponse(429, 'RATE_LIMITED')],
    ['500 INTERNAL_ERROR', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
    [
      'сетевая ошибка',
      'errors.generic',
      (): Response => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ] satisfies [string, string, FetchHandler][])(
    'T059, FR-020, FR-023, E-5: ошибка выпуска (%s) показывает %s в role="alert", ссылки нет, действие снова доступно',
    async (_name, key, reset) => {
      const { fetchMock } = renderFamilyWithReset(reset);

      const action = await findResetAction(BORIS);
      fireEvent.click(action);

      await findAlert(text('ru', key));
      expect(requestsTo(fetchMock, 'POST', resetPath(BORIS))).toHaveLength(1);
      expect(queryResetLink()).toBeNull();
      expect(screen.getAllByRole('listitem')).toHaveLength(MEMBERS.members.length);
      await waitFor(() => {
        expect(action.disabled).toBe(false);
      });
    },
  );

  it('T059: действие недоступно во время запроса — вторая ссылка не выпускается', async () => {
    const pending = deferredResponse();
    const { fetchMock } = renderFamilyWithReset(() => pending.promise);

    const action = await findResetAction(BORIS);
    fireEvent.click(action);

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', resetPath(BORIS))).toHaveLength(1);
    });
    expect(action.disabled).toBe(true);
    fireEvent.click(action);
    // Повторный выпуск гасит предыдущую ссылку (FR-024): двойной клик не должен её заменить.
    expect(writeRequests(fetchMock)).toHaveLength(1);

    pending.resolve(jsonResponse(201, RESET_LINK));
    expect((await findResetLink()).value).toBe(RESET_LINK.url);
    expect(writeRequests(fetchMock)).toHaveLength(1);
  });
});

// F7 · Админ-панель: действия admin в строке участника (specs/005-admin-panel/contracts/api.md,
// E-11 `PUT /api/family/members/:profileId/role`, E-12 `DELETE /api/family/members/:profileId`,
// «Страницы web», «Ключи i18n»; research.md R-11). Сервер-заглушка хранит состав семьи и `me`:
// перезапросы E-2 и E-4 после действия видят его новое состояние. Данные вымышленные (C14).

const ACTION_KEYS = {
  makeAdmin: 'family.actions.makeAdmin',
  removeAdmin: 'family.actions.removeAdmin',
  remove: 'family.actions.remove',
} as const;

const REMOVE_KEYS = [
  'family.actions.remove',
  'family.remove.confirmTitle',
  'family.remove.confirmSelfTitle',
  'family.remove.confirmText',
  'family.remove.confirm',
  'family.remove.cancel',
] as const;

const ADMIN_SELF: Member = {
  profileId: ME.profile.id,
  displayName: ME.profile.displayName,
  role: 'admin',
};
const GALINA: Member = {
  profileId: '00000000-0000-4000-8000-000000000014',
  displayName: 'Галина',
  role: 'admin',
};
const BORIS_MEMBER: Member = {
  profileId: '00000000-0000-4000-8000-000000000012',
  displayName: 'Борис',
  role: 'member',
};
const VERA_MEMBER: Member = {
  profileId: '00000000-0000-4000-8000-000000000013',
  displayName: 'Вера',
  role: 'member',
};
// Семья US1, US2: два admin (я и Галина) и member — у себя действия видны (FR-008 — T028).
const TWO_ADMINS: Member[] = [ADMIN_SELF, GALINA, BORIS_MEMBER];

interface PanelState {
  members: Member[];
  me: Me | null;
}

type MemberHandler = (
  member: Member,
  state: PanelState,
  init: RequestInit | undefined,
) => Response | Promise<Response>;

interface PanelOptions {
  members?: Member[];
  me?: Me;
  remove?: MemberHandler;
  changeRole?: MemberHandler;
}

function removePath(member: Member): string {
  return `/api/family/members/${member.profileId}`;
}

function rolePath(member: Member): string {
  return `/api/family/members/${member.profileId}/role`;
}

// E-12 по умолчанию: участник удалён; себя — `me` больше нет (cookie недействительна).
const removeOnServer: MemberHandler = (member, state) => {
  state.members = state.members.filter((row) => row.profileId !== member.profileId);
  if (state.me?.profile.id === member.profileId) state.me = null;
  return new Response(null, { status: 204 });
};

// E-11 по умолчанию: роль из тела записана; своя — меняется и `me.role`.
const changeRoleOnServer: MemberHandler = (member, state, init) => {
  const { role } = JSON.parse(init?.body as string) as { role: Member['role'] };
  const updated: Member = { ...member, role };
  state.members = state.members.map((row) => (row.profileId === member.profileId ? updated : row));
  if (state.me?.profile.id === member.profileId) state.me = { ...state.me, role };
  return jsonResponse(200, updated);
};

function renderPanel({
  members = TWO_ADMINS,
  me = ME,
  remove = removeOnServer,
  changeRole = changeRoleOnServer,
}: PanelOptions = {}) {
  const state: PanelState = { members: [...members], me };
  const handlers: FetchHandlers = {
    'GET /api/me': () =>
      state.me ? jsonResponse(200, state.me) : errorResponse(401, 'UNAUTHENTICATED'),
    [MEMBERS_ROUTE]: () => jsonResponse(200, { members: state.members }),
    [CHILDREN_ROUTE]: NO_CHILDREN,
  };
  for (const member of members) {
    handlers[`DELETE ${removePath(member)}`] = (init) => remove(member, state, init);
    handlers[`PUT ${rolePath(member)}`] = (init) => changeRole(member, state, init);
    handlers[`POST ${resetPath(member)}`] = () => jsonResponse(201, RESET_LINK);
  }
  return { ...renderWithProviders(<TestRoutes />, { route: '/', handlers }), state };
}

function queryAction(item: HTMLElement, key: string): HTMLButtonElement | null {
  return within(item).queryByRole<HTMLButtonElement>('button', { name: text('ru', key) });
}

async function findAction(member: Member, key: string): Promise<HTMLButtonElement> {
  const item = await findMemberItem(member);
  const button = queryAction(item, key);
  if (!button) throw new Error(`Нет действия ${key} у ${member.displayName}`);
  return button;
}

// Ключ с подстановкой `{{name}}` без типов i18next: тест пишется раньше ключа.
function titleFor(key: string, name: string, language: Language = 'ru'): string {
  return text(language, key).replace('{{name}}', name);
}

function meCalls(fetchMock: FetchMock): number {
  return requestsTo(fetchMock, 'GET', '/api/me').length;
}

// Сообщение объявлено над списком участников (contracts/api.md, «Страницы web»).
async function findAlertAboveList(message: string): Promise<void> {
  const element = await findAlert(message);
  // F8: первый список страницы — участники; блок «Детские профили» идёт после него.
  const list = screen.queryAllByRole('list')[0];
  if (list) {
    expect(element.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
}

async function openRemoveDialog(member: Member) {
  fireEvent.click(await findAction(member, ACTION_KEYS.remove));
  return findDialog(titleFor('family.remove.confirmTitle', member.displayName));
}

function confirmIn(dialog: HTMLElement): void {
  fireEvent.click(
    within(dialog).getByRole('button', { name: text('ru', 'family.remove.confirm') }),
  );
}

function cancelIn(dialog: HTMLElement): void {
  fireEvent.click(within(dialog).getByRole('button', { name: text('ru', 'family.remove.cancel') }));
}

describe('FamilyPage: удаление участника (F7 US1)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('T018 FR-040, C15: ключи удаления участника есть в ru и en; заголовок подставляет имя', () => {
    for (const key of REMOVE_KEYS) {
      expect(text('ru', key), key).toBeTruthy();
      expect(text('en', key), key).toBeTruthy();
    }
    expect(text('ru', 'family.remove.confirmTitle')).toContain('{{name}}');
    expect(text('en', 'family.remove.confirmTitle')).toContain('{{name}}');
  });

  it.each(['ru', 'en'] as const)(
    'T018 FR-010, FR-034, US1 сценарий 1: admin видит «Удалить» в строке каждого участника (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderPanel();

      const items = await screen.findAllByRole('listitem');
      expect(items).toHaveLength(TWO_ADMINS.length);
      for (const item of items) {
        const button = within(item).getByRole<HTMLButtonElement>('button', {
          name: text(language, ACTION_KEYS.remove),
        });
        expect(button.disabled).toBe(false);
      }
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(queryDialog()).toBeNull();
    },
  );

  it('T018 FR-010, US1 сценарий 2: «Удалить» открывает диалог с именем участника и составом удаляемого; «Отмена» — запроса нет, участник в списке', async () => {
    const { fetchMock } = renderPanel();

    const dialog = await openRemoveDialog(BORIS_MEMBER);
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(within(dialog).getByText(text('ru', 'family.remove.confirmText'))).toBeDefined();

    cancelIn(dialog);

    await waitFor(() => {
      expect(queryDialog()).toBeNull();
    });
    expect(writeRequests(fetchMock)).toEqual([]);
    expect(await findMemberItem(BORIS_MEMBER)).toBeDefined();
    expect(screen.getAllByRole('listitem')).toHaveLength(TWO_ADMINS.length);
  });

  it('T018 AC-7, FR-016, US1 сценарий 1: подтверждение — один DELETE /api/family/members/:profileId без тела, перезапрос E-4, участника нет в списке', async () => {
    const { fetchMock } = renderPanel();

    confirmIn(await openRemoveDialog(BORIS_MEMBER));

    await waitFor(() => {
      expect(screen.getAllByRole('listitem')).toHaveLength(TWO_ADMINS.length - 1);
    });
    expect(screen.queryByText(BORIS_MEMBER.displayName)).toBeNull();
    const removed = requestsTo(fetchMock, 'DELETE', removePath(BORIS_MEMBER));
    expect(removed).toHaveLength(1);
    expectNoBody(removed[0]);
    expect(writeRequests(fetchMock)).toEqual([`DELETE ${removePath(BORIS_MEMBER)}`]);
    expect(membersCalls(fetchMock).length).toBeGreaterThanOrEqual(2);
    expect(queryDialog()).toBeNull();
  });

  it('T018 FR-037: текст диалога один для любого участника — member и admin', async () => {
    renderPanel();

    const descriptions: string[] = [];
    for (const member of [BORIS_MEMBER, GALINA]) {
      const dialog = await openRemoveDialog(member);
      descriptions.push(
        within(dialog).getByText(text('ru', 'family.remove.confirmText')).textContent,
      );
      cancelIn(dialog);
      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
    }
    expect(descriptions[0]).toBe(descriptions[1]);
  });

  it('T018 AC-9, US1 сценарий 4: своя строка — заголовок confirmSelfTitle; после 204 — кэш очищен, me = null, язык браузера, переход на /login', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US', 'en']);
    const { fetchMock, queryClient } = renderPanel();

    fireEvent.click(await findAction(ADMIN_SELF, ACTION_KEYS.remove));
    confirmIn(await findDialog(text('ru', 'family.remove.confirmSelfTitle')));

    expect(await screen.findByText(LOGIN)).toBeDefined();
    expect(requestsTo(fetchMock, 'DELETE', removePath(ADMIN_SELF))).toHaveLength(1);
    await waitFor(() => {
      expect(queryClient.getQueryData(meQueryKey) ?? null).toBeNull();
    });
    expect(queryClient.getQueryData(familyMembersQueryKey)).toBeUndefined();
    await waitFor(() => {
      expect(i18n.language).toBe('en');
    });
  });

  it('T018 Edge Cases: ответ 404 (участник уже удалён) — errors.notFound и перезапрос E-4', async () => {
    const { fetchMock } = renderPanel({
      remove: (member, state) => {
        state.members = state.members.filter((row) => row.profileId !== member.profileId);
        return errorResponse(404, 'NOT_FOUND');
      },
    });

    confirmIn(await openRemoveDialog(BORIS_MEMBER));

    await findAlertAboveList(text('ru', 'errors.notFound'));
    await waitFor(() => {
      expect(membersCalls(fetchMock).length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText(BORIS_MEMBER.displayName)).toBeNull();
    });
  });

  it('T018 contracts/api.md «Страницы web»: ответ 403 FORBIDDEN (актор снят с роли в другой вкладке) — errors.forbidden, перезапрос E-2 и E-4, диалог закрыт, действия admin скрыты', async () => {
    const { fetchMock } = renderPanel({
      remove: (_member, state) => {
        if (state.me) state.me = { ...state.me, role: 'member' };
        return errorResponse(403, 'FORBIDDEN');
      },
    });

    await findMemberItem(BORIS_MEMBER);
    const meBefore = meCalls(fetchMock);
    const membersBefore = membersCalls(fetchMock).length;
    confirmIn(await openRemoveDialog(BORIS_MEMBER));

    await findAlertAboveList(text('ru', 'errors.forbidden'));
    await waitFor(() => {
      expect(meCalls(fetchMock)).toBeGreaterThan(meBefore);
      expect(membersCalls(fetchMock).length).toBeGreaterThan(membersBefore);
    });
    expect(queryDialog()).toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: text('ru', ACTION_KEYS.remove) })).toBeNull();
    });
  });

  it('T018 FR-034: me — member: кнопок удаления нет ни в одной строке', async () => {
    const { fetchMock } = renderPanel({ me: MEMBER_ME });

    expect(await screen.findAllByRole('listitem')).toHaveLength(TWO_ADMINS.length);
    expect(screen.queryByRole('button', { name: text('ru', ACTION_KEYS.remove) })).toBeNull();
    expect(writeRequests(fetchMock)).toEqual([]);
  });
});

describe('FamilyPage: смена роли (F7 US2)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T023 FR-040, C15, N-UX-04: ключи family.actions.makeAdmin и removeAdmin есть в ru и en и различаются', () => {
    for (const key of [ACTION_KEYS.makeAdmin, ACTION_KEYS.removeAdmin]) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
    expect(text('ru', ACTION_KEYS.makeAdmin)).not.toBe(text('ru', ACTION_KEYS.removeAdmin));
  });

  it.each(['ru', 'en'] as const)(
    'T023 FR-001, FR-034: admin видит «Назначить администратором» в строке member и «Снять роль администратора» в строке admin (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderPanel();

      for (const member of TWO_ADMINS) {
        const item = await findMemberItem(member);
        const make = within(item).queryByRole('button', {
          name: text(language, ACTION_KEYS.makeAdmin),
        });
        const drop = within(item).queryByRole('button', {
          name: text(language, ACTION_KEYS.removeAdmin),
        });
        if (member.role === 'member') {
          expect(make, member.displayName).not.toBeNull();
          expect(drop, member.displayName).toBeNull();
        } else {
          expect(make, member.displayName).toBeNull();
          expect(drop, member.displayName).not.toBeNull();
        }
      }
    },
  );

  it('T023 AC-1, FR-001, R-11: «Назначить администратором» без диалога — один PUT …/role с телом { role: "admin" }, перезапрос E-4, подпись роли меняется', async () => {
    const { fetchMock } = renderPanel();

    fireEvent.click(await findAction(BORIS_MEMBER, ACTION_KEYS.makeAdmin));

    expect(queryDialog()).toBeNull();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'PUT', rolePath(BORIS_MEMBER))).toHaveLength(1);
    });
    expect(jsonBody(requestsTo(fetchMock, 'PUT', rolePath(BORIS_MEMBER))[0])).toEqual({
      role: 'admin',
    });
    expect(writeRequests(fetchMock)).toEqual([`PUT ${rolePath(BORIS_MEMBER)}`]);
    await waitFor(async () => {
      const item = await findMemberItem(BORIS_MEMBER);
      expect(within(item).getByText(text('ru', ROLE_KEYS.admin))).toBeDefined();
      expect(queryAction(item, ACTION_KEYS.removeAdmin)).not.toBeNull();
    });
    expect(membersCalls(fetchMock).length).toBeGreaterThanOrEqual(2);
    expect(queryDialog()).toBeNull();
  });

  it('T023 AC-2, FR-001: «Снять роль администратора» у другого admin — PUT { role: "member" }, подпись роли меняется', async () => {
    const { fetchMock } = renderPanel();

    fireEvent.click(await findAction(GALINA, ACTION_KEYS.removeAdmin));

    await waitFor(async () => {
      const item = await findMemberItem(GALINA);
      expect(within(item).getByText(text('ru', ROLE_KEYS.member))).toBeDefined();
    });
    expect(jsonBody(requestsTo(fetchMock, 'PUT', rolePath(GALINA))[0])).toEqual({
      role: 'member',
    });
  });

  it('T023 AC-3, FR-004: снятие роли с себя — перезапрос E-2; после ответа me.role = "member" действия admin исчезают без перезагрузки', async () => {
    const { fetchMock } = renderPanel();

    await findMemberItem(ADMIN_SELF);
    const meBefore = meCalls(fetchMock);
    fireEvent.click(await findAction(ADMIN_SELF, ACTION_KEYS.removeAdmin));

    await waitFor(() => {
      expect(meCalls(fetchMock)).toBeGreaterThan(meBefore);
    });
    await waitFor(() => {
      for (const key of [...Object.values(ACTION_KEYS), 'family.reset.action']) {
        expect(screen.queryByRole('button', { name: text('ru', key) }), key).toBeNull();
      }
    });
    expect(jsonBody(requestsTo(fetchMock, 'PUT', rolePath(ADMIN_SELF))[0])).toEqual({
      role: 'member',
    });
    expect(screen.getAllByRole('listitem')).toHaveLength(TWO_ADMINS.length);
  });

  it('T023 Edge Cases: ответ 404 — errors.notFound и перезапрос E-4', async () => {
    const { fetchMock } = renderPanel({
      changeRole: (member, state) => {
        state.members = state.members.filter((row) => row.profileId !== member.profileId);
        return errorResponse(404, 'NOT_FOUND');
      },
    });

    fireEvent.click(await findAction(BORIS_MEMBER, ACTION_KEYS.makeAdmin));

    await findAlertAboveList(text('ru', 'errors.notFound'));
    await waitFor(() => {
      expect(membersCalls(fetchMock).length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText(BORIS_MEMBER.displayName)).toBeNull();
    });
  });

  it('T023 contracts/api.md «Страницы web»: ответ 403 FORBIDDEN (актор снят с роли другим admin) — errors.forbidden, перезапрос E-2 и E-4, действия admin скрыты', async () => {
    const { fetchMock } = renderPanel({
      changeRole: (_member, state) => {
        if (state.me) state.me = { ...state.me, role: 'member' };
        return errorResponse(403, 'FORBIDDEN');
      },
    });

    await findMemberItem(BORIS_MEMBER);
    const meBefore = meCalls(fetchMock);
    const membersBefore = membersCalls(fetchMock).length;
    fireEvent.click(await findAction(BORIS_MEMBER, ACTION_KEYS.makeAdmin));

    await findAlertAboveList(text('ru', 'errors.forbidden'));
    await waitFor(() => {
      expect(meCalls(fetchMock)).toBeGreaterThan(meBefore);
      expect(membersCalls(fetchMock).length).toBeGreaterThan(membersBefore);
    });
    await waitFor(() => {
      for (const key of Object.values(ACTION_KEYS)) {
        expect(screen.queryByRole('button', { name: text('ru', key) }), key).toBeNull();
      }
    });
  });

  it('T023: во время запроса кнопка недоступна — повторного PUT нет', async () => {
    const pending = deferredResponse();
    const { fetchMock } = renderPanel({ changeRole: () => pending.promise });

    const button = await findAction(BORIS_MEMBER, ACTION_KEYS.makeAdmin);
    fireEvent.click(button);

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'PUT', rolePath(BORIS_MEMBER))).toHaveLength(1);
    });
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(writeRequests(fetchMock)).toHaveLength(1);

    pending.resolve(jsonResponse(200, { ...BORIS_MEMBER, role: 'admin' }));
    await waitFor(() => {
      expect(membersCalls(fetchMock).length).toBeGreaterThanOrEqual(2);
    });
    expect(writeRequests(fetchMock)).toHaveLength(1);
  });

  it('T023 FR-034: me — member: кнопок смены роли нет', async () => {
    renderPanel({ me: MEMBER_ME });

    expect(await screen.findAllByRole('listitem')).toHaveLength(TWO_ADMINS.length);
    for (const key of [ACTION_KEYS.makeAdmin, ACTION_KEYS.removeAdmin]) {
      expect(screen.queryByRole('button', { name: text('ru', key) }), key).toBeNull();
    }
  });
});

describe('FamilyPage: последний admin (F7 US3)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T028 FR-008, US3 сценарий 3: единственный admin — в своей строке нет «Снять роль администратора» и «Удалить», в строках других участников действия есть', async () => {
    renderPanel({ members: [ADMIN_SELF, BORIS_MEMBER, VERA_MEMBER] });

    const own = await findMemberItem(ADMIN_SELF);
    expect(queryAction(own, ACTION_KEYS.removeAdmin)).toBeNull();
    expect(queryAction(own, ACTION_KEYS.remove)).toBeNull();
    for (const member of [BORIS_MEMBER, VERA_MEMBER]) {
      const item = await findMemberItem(member);
      expect(queryAction(item, ACTION_KEYS.makeAdmin), member.displayName).not.toBeNull();
      expect(queryAction(item, ACTION_KEYS.remove), member.displayName).not.toBeNull();
    }
  });

  it('T028 FR-008: два admin — в своей строке оба действия есть', async () => {
    renderPanel();

    const own = await findMemberItem(ADMIN_SELF);
    expect(queryAction(own, ACTION_KEYS.removeAdmin)).not.toBeNull();
    expect(queryAction(own, ACTION_KEYS.remove)).not.toBeNull();
  });

  it('T028 FR-006, contracts/api.md «Страницы web»: ответ 409 LAST_ADMIN на E-11 — errors.lastAdmin над списком, перезапрос E-4', async () => {
    const { fetchMock } = renderPanel({
      changeRole: (_member, state) => {
        // Второго admin сняли в другой вкладке: я — единственный admin.
        state.members = state.members.map((row) =>
          row.profileId === GALINA.profileId ? { ...row, role: 'member' } : row,
        );
        return errorResponse(409, 'LAST_ADMIN');
      },
    });

    await findMemberItem(ADMIN_SELF);
    const membersBefore = membersCalls(fetchMock).length;
    fireEvent.click(await findAction(ADMIN_SELF, ACTION_KEYS.removeAdmin));

    await findAlertAboveList(text('ru', 'errors.lastAdmin'));
    await waitFor(() => {
      expect(membersCalls(fetchMock).length).toBeGreaterThan(membersBefore);
    });
    // После перезапроса я — единственный admin: своих действий нет (FR-008).
    await waitFor(() => {
      const own = screen
        .getAllByRole('listitem')
        .find((item) => item.textContent.includes(ADMIN_SELF.displayName));
      expect(own).toBeDefined();
      if (!own) return;
      expect(queryAction(own, ACTION_KEYS.removeAdmin)).toBeNull();
      expect(queryAction(own, ACTION_KEYS.remove)).toBeNull();
    });
  });

  it('T028 FR-006: ответ 409 LAST_ADMIN на E-12 — errors.lastAdmin над списком, перезапрос E-4, диалог удаления закрыт', async () => {
    const { fetchMock } = renderPanel({ remove: () => errorResponse(409, 'LAST_ADMIN') });

    await findMemberItem(ADMIN_SELF);
    const membersBefore = membersCalls(fetchMock).length;
    fireEvent.click(await findAction(ADMIN_SELF, ACTION_KEYS.remove));
    confirmIn(await findDialog(text('ru', 'family.remove.confirmSelfTitle')));

    await findAlertAboveList(text('ru', 'errors.lastAdmin'));
    await waitFor(() => {
      expect(membersCalls(fetchMock).length).toBeGreaterThan(membersBefore);
    });
    expect(queryDialog()).toBeNull();
    expect(screen.queryByText(LOGIN)).toBeNull();
  });

  it.each([
    ['E-11', 'removeAdmin'],
    ['E-12', 'remove'],
  ] as const)(
    'T028 AC-6, contracts/api.md «Страницы web»: ответ 403 FORBIDDEN проигравшего гонки на %s — errors.forbidden, перезапрос E-2 и E-4, диалог закрыт',
    async (_route, action) => {
      const demoteMe: MemberHandler = (_member, state) => {
        if (state.me) state.me = { ...state.me, role: 'member' };
        state.members = state.members.map((row) =>
          row.profileId === ADMIN_SELF.profileId ? { ...row, role: 'member' } : row,
        );
        return errorResponse(403, 'FORBIDDEN');
      };
      const { fetchMock } = renderPanel({ remove: demoteMe, changeRole: demoteMe });

      await findMemberItem(GALINA);
      const meBefore = meCalls(fetchMock);
      const membersBefore = membersCalls(fetchMock).length;
      if (action === 'remove') {
        confirmIn(await openRemoveDialog(GALINA));
      } else {
        fireEvent.click(await findAction(GALINA, ACTION_KEYS.removeAdmin));
      }

      await findAlertAboveList(text('ru', 'errors.forbidden'));
      await waitFor(() => {
        expect(meCalls(fetchMock)).toBeGreaterThan(meBefore);
        expect(membersCalls(fetchMock).length).toBeGreaterThan(membersBefore);
      });
      expect(queryDialog()).toBeNull();
    },
  );
});

// T033 · US4: member не видит действий admin (FR-034, FR-035; AC-18; docs/permissions.md,
// «Семья»). Семья — два admin и member, `me` — этот member: его строка входит в список.
describe('FamilyPage: права member (F7 US4)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T033 FR-034, FR-035, AC-18: me — member — ни в одной строке, включая свою, нет «Назначить администратором», «Снять роль администратора», «Удалить» и ссылки сброса пароля (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderPanel({ me: MEMBER_ME });

      const items = await screen.findAllByRole('listitem');
      expect(items).toHaveLength(TWO_ADMINS.length);
      // Своя строка member в списке есть: проверка охватывает и её.
      expect(MEMBER_ME.profile.id).toBe(BORIS_MEMBER.profileId);
      expect(await findMemberItem(BORIS_MEMBER)).toBeDefined();

      for (const item of items) {
        for (const key of [...Object.values(ACTION_KEYS), 'family.reset.action']) {
          expect(
            within(item).queryByRole('button', { name: text(language, key) }),
            `${key} в строке ${item.textContent}`,
          ).toBeNull();
        }
        expect(within(item).queryAllByRole('button'), item.textContent).toHaveLength(0);
      }
      expect(queryDialog()).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );
});

// T048 · F7 US6: переименование семьи (specs/005-admin-panel: FR-028…FR-030, FR-034; contracts/api.md,
// «Страницы web», «Ошибки полей формы», «Ключи i18n»; research.md, R-7, R-11, R-17). Форма — на `/`
// только для admin; проверка `familyRenameInputSchema` до запроса; после `200` — перезапрос E-2.
// Сервер-заглушка E-13 применяет схему контракта и меняет `me.family.name`. Данные вымышленные (C14).

const RENAME_PATH = '/api/family';
const RENAME_ROUTE = `PATCH ${RENAME_PATH}`;
const RENAME_KEYS = [
  'family.rename.label',
  'family.rename.save',
  'family.rename.saved',
  'family.rename.errors.nameRequired',
] as const;

interface RenameState {
  me: Me;
}

function renderRename(me: Me = ME, rename?: (state: RenameState, init?: RequestInit) => Response) {
  const state: RenameState = { me };
  const applyRename = (current: RenameState, init?: RequestInit): Response => {
    const { name } = familyRenameInputSchema.parse(JSON.parse(init?.body as string));
    current.me = { ...current.me, family: { ...current.me.family, name } };
    return jsonResponse(200, current.me.family);
  };
  const handlers: FetchHandlers = {
    'GET /api/me': () => jsonResponse(200, state.me),
    [MEMBERS_ROUTE]: () => jsonResponse(200, { members: TWO_ADMINS }),
    [CHILDREN_ROUTE]: NO_CHILDREN,
    [RENAME_ROUTE]: (init) => (rename ?? applyRename)(state, init),
  };
  return { ...renderWithProviders(<TestRoutes />, { route: '/', handlers }), state };
}

async function findRenameInput(language: Language = 'ru'): Promise<HTMLInputElement> {
  return findInput(text(language, 'family.rename.label'));
}

async function submitRename(value: string): Promise<HTMLInputElement> {
  const input = await findRenameInput();
  fireEvent.change(input, { target: { value } });
  fireEvent.click(await findButton(text('ru', 'family.rename.save')));
  return input;
}

describe('FamilyPage: переименование семьи (F7 US6)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T048 FR-040, C15, N-UX-04: ключи family.rename.* есть в ru и en и различаются', () => {
    for (const key of RENAME_KEYS) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  it.each(['ru', 'en'] as const)(
    'T048 FR-028, R-11: me — admin: поле с подписью family.rename.label заполнено me.family.name, кнопка family.rename.save; открытие страницы ничего не отправляет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRename();

      const input = await findRenameInput(language);
      expect(input.value).toBe(ME.family.name);
      expect(input.getAttribute('aria-invalid')).not.toBe('true');
      expect((await findButton(text(language, 'family.rename.save'))).disabled).toBe(false);
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(screen.queryByText(text(language, 'family.rename.saved'))).toBeNull();
    },
  );

  it('T048 AC-16, FR-028, FR-030: пробелы по краям обрезаются до запроса — один PATCH /api/family с телом { name }; после 200 — family.rename.saved, перезапрос E-2, новое название на странице', async () => {
    const { fetchMock } = renderRename();
    await findRenameInput();
    await screen.findAllByRole('listitem');
    const meBefore = requestsTo(fetchMock, 'GET', '/api/me').length;

    await submitRename('  Семья Новая  ');

    await findStatus(text('ru', 'family.rename.saved'));
    const sent = requestsTo(fetchMock, 'PATCH', RENAME_PATH);
    expect(sent).toHaveLength(1);
    expect(jsonBody(sent[0])).toEqual({ name: 'Семья Новая' });
    expect(writeRequests(fetchMock)).toEqual([RENAME_ROUTE]);
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/me').length).toBeGreaterThan(meBefore);
    });
    expect(await screen.findByText('Семья Новая')).toBeDefined();
    expect(screen.queryByText(ME.family.name)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['только пробелы', 'family.rename.errors.nameRequired', '   '],
    ['пустое', 'family.rename.errors.nameRequired', ''],
    ['81 символ', 'errors.validation.too_big', 'Я'.repeat(81)],
    ['управляющий символ U+0000', fieldErrorKey('invalid_format'), 'a\u0000b'],
  ])(
    'T048 AC-17, FR-029, R-17, «Ошибки полей формы»: %s → %s под полем, запроса нет',
    async (_title, key, value) => {
      const { fetchMock } = renderRename();

      const input = await submitRename(value);

      await waitFor(() => {
        expect(fieldErrorText(input)).toBe(text('ru', key));
      });
      expect(requestsTo(fetchMock, 'PATCH', RENAME_PATH)).toHaveLength(0);
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(screen.queryByText(text('ru', 'family.rename.saved'))).toBeNull();
    },
  );

  it.each([
    ['too_small', 'family.rename.errors.nameRequired'],
    ['too_big', 'errors.validation.too_big'],
    ['invalid_format', fieldErrorKey('invalid_format')],
    ['invalid_type', fieldErrorKey('invalid_type')],
  ])(
    'T048 contracts/api.md «Ошибки полей формы»: ответ 400 с fields [{ name, %s }] → %s под полем',
    async (code, key) => {
      const { fetchMock } = renderRename(ME, () =>
        errorResponse(400, 'VALIDATION_ERROR', [{ path: 'name', code }]),
      );

      const input = await submitRename('Семья Новая');

      await waitFor(() => {
        expect(fieldErrorText(input)).toBe(text('ru', key));
      });
      expect(requestsTo(fetchMock, 'PATCH', RENAME_PATH)).toHaveLength(1);
      expect(screen.queryByText(text('ru', 'family.rename.saved'))).toBeNull();
    },
  );

  it.each(['ru', 'en'] as const)(
    'T048 FR-034: me — member: формы переименования нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRename(MEMBER_ME);

      await findPageTitle(language);
      await screen.findAllByRole('listitem');
      expect(screen.queryByLabelText(text(language, 'family.rename.label'))).toBeNull();
      expect(
        screen.queryByRole('button', { name: text(language, 'family.rename.save') }),
      ).toBeNull();
      expect(screen.queryAllByRole('textbox')).toHaveLength(0);
      expect(writeRequests(fetchMock)).toEqual([]);
      // Название семьи member видит.
      expect(screen.getByText(MEMBER_ME.family.name)).toBeDefined();
    },
  );
});

// F7 T068 · имена на входе (specs/005-admin-panel/spec.md US6 сценарии 3, 4, FR-043, Edge Cases;
// contracts/api.md, «Имена на входе», «Ошибки полей формы»; research.md R-19). E-13: форма
// проверяется `familyRenameInputSchema` до запроса; в теле — название после удаления и обрезки.
describe('FamilyPage: переименование семьи, невидимые и управляющие символы (F7 T068, FR-043)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each([
    [
      'US6 сценарий 4: только U+200B U+2060 и пробел',
      'family.rename.errors.nameRequired',
      '\u200B\u2060 ',
    ],
    [
      'R-19, Edge Cases: U+200B U+0000 — нулевой символ остаётся',
      fieldErrorKey('invalid_format'),
      '\u200B\u0000',
    ],
  ])('T068 FR-043, %s → %s под полем, запроса E-13 нет', async (_title, key, value) => {
    const { fetchMock } = renderRename();

    const input = await submitRename(value);

    await waitFor(() => {
      expect(fieldErrorText(input)).toBe(text('ru', key));
    });
    expect(requestsTo(fetchMock, 'PATCH', RENAME_PATH)).toHaveLength(0);
    expect(writeRequests(fetchMock)).toEqual([]);
    expect(screen.queryByText(text('ru', 'family.rename.saved'))).toBeNull();
  });

  it('T068 FR-043, US6 сценарий 3: «Семья{U+200B}» уходит в E-13 как { "name": "Семья" }', async () => {
    const { fetchMock } = renderRename();

    await submitRename('Семья\u200B');

    await findStatus(text('ru', 'family.rename.saved'));
    const sent = requestsTo(fetchMock, 'PATCH', RENAME_PATH);
    expect(sent).toHaveLength(1);
    expect(jsonBody(sent[0])).toEqual({ name: 'Семья' });
  });
});

// F8 T024 · блок «Детские профили» на странице семьи (specs/007-child-profiles/contracts/api.md,
// «Страницы web»; research.md R-11, R-13; FR-028, AC-15). Блок — после списка участников, свой
// заголовок и список; список участников подписан `family.membersTitle` (`aria-labelledby`) и
// детских профилей не содержит. Данные вымышленные (C14).
describe('FamilyPage: блок «Детские профили» (F8 T024)', () => {
  const CHILDREN = {
    children: [
      {
        id: '00000000-0000-4000-8000-000000000741',
        displayName: 'Маша',
        manager: { profileId: BORIS.profileId, displayName: BORIS.displayName },
      },
      {
        id: '00000000-0000-4000-8000-000000000742',
        displayName: 'Петя',
        manager: { profileId: SELF.profileId, displayName: SELF.displayName },
      },
    ],
  };

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function renderWithChildren(me: Me = ME) {
    return renderWithProviders(<TestRoutes />, {
      route: '/',
      me,
      handlers: {
        [MEMBERS_ROUTE]: () => jsonResponse(200, MEMBERS),
        [CHILDREN_ROUTE]: () => jsonResponse(200, CHILDREN),
      },
    });
  }

  async function findMembersList(language: Language = 'ru'): Promise<HTMLElement> {
    return screen.findByRole('list', { name: text(language, 'family.membersTitle') });
  }

  async function findChildrenList(language: Language = 'ru'): Promise<HTMLElement> {
    return screen.findByRole('list', { name: text(language, 'family.children.title') });
  }

  it.each(['ru', 'en'] as const)(
    'T024 R-13, P-15: список участников — <ul aria-labelledby> на заголовок family.membersTitle (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderWithChildren();

      const heading = await screen.findByRole('heading', {
        level: 2,
        name: text(language, 'family.membersTitle'),
      });
      const list = await findMembersList(language);
      expect(list.tagName).toBe('UL');
      expect(list.getAttribute('aria-labelledby')).toBe(heading.id);
    },
  );

  it('T024 FR-028, AC-15: блок «Детские профили» — после списка участников; список участников детских профилей не содержит, список детей — только детские профили', async () => {
    renderWithChildren();

    const members = await findMembersList();
    const children = await findChildrenList();
    const childrenHeading = await screen.findByRole('heading', {
      name: text('ru', 'family.children.title'),
    });
    expect(
      members.compareDocumentPosition(childrenHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      members.compareDocumentPosition(children) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(members.contains(children)).toBe(false);

    await waitFor(() => {
      expect(within(members).getAllByRole('listitem')).toHaveLength(MEMBERS.members.length);
    });
    expect(within(members).queryByText('Маша')).toBeNull();
    expect(within(members).queryByText('Петя')).toBeNull();

    await waitFor(() => {
      expect(within(children).getAllByRole('listitem')).toHaveLength(CHILDREN.children.length);
    });
    for (const role of [ROLE_KEYS.admin, ROLE_KEYS.member]) {
      expect(within(children).queryByText(text('ru', role))).toBeNull();
    }
  });

  it('T024 FR-028: member видит блок «Детские профили» с теми же строками', async () => {
    renderWithChildren(MEMBER_ME);

    const children = await findChildrenList();
    await waitFor(() => {
      expect(within(children).getAllByRole('listitem')).toHaveLength(CHILDREN.children.length);
    });
    expect(within(await findMembersList()).getAllByRole('listitem')).toHaveLength(
      MEMBERS.members.length,
    );
  });
});

// F8 T052 · E-12 `409 MANAGES_CHILD_PROFILE` (specs/007-child-profiles/contracts/api.md, «Страницы
// web», «Коды ошибок»; spec.md US6 сценарии 4, 6, FR-027): удаление участника, который управляет
// детским профилем, отклонено — `errors.managesChildProfile` над списком участников, участник в
// списке, диалог закрыт. Данные вымышленные (C14).
describe('FamilyPage: удаление управляющего детского профиля (F8 T052, FR-027)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T052 FR-027, C15: ключ errors.managesChildProfile есть в локали %s',
    (language) => {
      expect(text(language, 'errors.managesChildProfile')).toBeTruthy();
    },
  );

  it.each([
    ['member', BORIS_MEMBER],
    ['второй admin', GALINA],
  ])(
    'T052 FR-027, AC-12, US6 сценарии 4, 6: E-12 %s → 409 MANAGES_CHILD_PROFILE — errors.managesChildProfile над списком участников; участник в списке, диалог закрыт, перехода на вход нет',
    async (_title, target) => {
      const { fetchMock } = renderPanel({
        remove: () => errorResponse(409, 'MANAGES_CHILD_PROFILE'),
      });

      confirmIn(await openRemoveDialog(target));

      await findAlertAboveList(text('ru', 'errors.managesChildProfile'));
      expect(requestsTo(fetchMock, 'DELETE', removePath(target))).toHaveLength(1);
      expect(queryDialog()).toBeNull();
      await waitFor(() => {
        expect(screen.getAllByRole('listitem')).toHaveLength(TWO_ADMINS.length);
      });
      expect(await findMemberItem(target)).toBeDefined();
      expect(screen.queryByText(text('ru', 'errors.lastAdmin'))).toBeNull();
      expect(screen.queryByText(text('ru', 'errors.generic'))).toBeNull();
      expect(screen.queryByText(LOGIN)).toBeNull();
    },
  );
});

// F6 T016 · сигнал смены сессии соседним вкладкам (specs/010-reservations/research.md, R-13; F-1).
describe('F6 T016 FamilyPage: сигнал смены сессии', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F6 T016 R-13, FR-012: E-12 другого участника и ошибка E-12 себя — сигнала нет; удаление себя — один сигнал changed', async () => {
    let selfAttempts = 0;
    const tab = openOtherTab();
    renderPanel({
      remove: (member, state, init) => {
        if (member.profileId === ADMIN_SELF.profileId) {
          selfAttempts += 1;
          if (selfAttempts === 1) return errorResponse(500, 'INTERNAL_ERROR');
        }
        return removeOnServer(member, state, init);
      },
    });
    const removeSelf = async () => {
      fireEvent.click(await findAction(ADMIN_SELF, ACTION_KEYS.remove));
      confirmIn(await findDialog(text('ru', 'family.remove.confirmSelfTitle')));
    };

    confirmIn(await openRemoveDialog(BORIS_MEMBER));
    await waitFor(() => {
      expect(screen.queryByText(BORIS_MEMBER.displayName)).toBeNull();
    });
    await expectNoSignal(tab);

    await removeSelf();
    await findAlert(text('ru', 'errors.generic'));
    await expectNoSignal(tab);

    await removeSelf();
    expect(await screen.findByText(LOGIN)).toBeDefined();
    await expectOneSignal(tab);
  });
});

// F6 T084 · удаление участника о бронях не сообщает (specs/010-reservations/spec.md US7.2, FR-047,
// AC-13; FR-037 F7, N-PRV-02). Реализация — F7: падение подтверждает T086.
describe('F6 T084 FamilyPage: удаление участника не сообщает о бронях', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  // Все роуты страницы: лишний запрос, в том числе броней, роняет тест.
  const ALLOWED = ['GET /api/me', MEMBERS_ROUTE, CHILDREN_ROUTE];

  function requestKeys(fetchMock: FetchMock): string[] {
    const keys = allRequests(fetchMock).map(({ method, url }) => `${method} ${url.pathname}`);
    return [...new Set(keys)].sort();
  }

  // Видимый текст страницы вместе с блоком «Детские профили».
  function pageText(): string {
    return screen.getByRole('main').textContent;
  }

  it.each(['ru', 'en'] as const)(
    'F6 T084 US7.2, FR-047, AC-13: диалог — только имя и прежний текст; запросов кроме E-2, E-4, CH-1 и E-12 нет; итог — как у семьи без этого участника (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const reference = renderPanel({ members: [ADMIN_SELF, GALINA] });
      await waitFor(() => {
        expect(screen.getAllByRole('listitem')).toHaveLength(2);
      });
      await settle();
      const expected = pageText();
      reference.unmount();

      const { fetchMock } = renderPanel();
      const item = await findMemberItem(BORIS_MEMBER);
      fireEvent.click(
        within(item).getByRole('button', { name: text(language, ACTION_KEYS.remove) }),
      );
      const dialog = await findDialog(
        titleFor('family.remove.confirmTitle', BORIS_MEMBER.displayName, language),
      );
      await settle();

      expect(dialog.textContent).toBe(
        [
          titleFor('family.remove.confirmTitle', BORIS_MEMBER.displayName, language),
          text(language, 'family.remove.confirmText'),
          text(language, 'family.remove.cancel'),
          text(language, 'family.remove.confirm'),
        ].join(''),
      );
      expect(requestKeys(fetchMock)).toEqual([...ALLOWED].sort());

      fireEvent.click(
        within(dialog).getByRole('button', { name: text(language, 'family.remove.confirm') }),
      );
      await waitFor(() => {
        expect(queryDialog()).toBeNull();
        expect(screen.getAllByRole('listitem')).toHaveLength(2);
      });
      await settle();

      expect(pageText()).toBe(expected);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(requestKeys(fetchMock)).toEqual(
        [...ALLOWED, `DELETE ${removePath(BORIS_MEMBER)}`].sort(),
      );
    },
  );

  it('F6 T084 US7.2, FR-047: удаление себя — диалог без сообщения о бронях', async () => {
    const { fetchMock } = renderPanel();

    fireEvent.click(await findAction(ADMIN_SELF, ACTION_KEYS.remove));
    const dialog = await findDialog(text('ru', 'family.remove.confirmSelfTitle'));
    await settle();

    expect(dialog.textContent).toBe(
      [
        text('ru', 'family.remove.confirmSelfTitle'),
        text('ru', 'family.remove.confirmText'),
        text('ru', 'family.remove.cancel'),
        text('ru', 'family.remove.confirm'),
      ].join(''),
    );
    expect(requestKeys(fetchMock)).toEqual([...ALLOWED].sort());
  });

  // Тексты F7 без упоминания броней — литералы: ключ нельзя дополнить незаметно.
  it('F6 T084 FR-047, FR-037 F7: family.remove.confirmText в ru и en — без упоминания броней (текст — F12, R-FAM-11)', () => {
    expect(text('ru', 'family.remove.confirmText')).toBe(
      'Будут удалены желания, вишлисты и события участника в этой семье. Если других семей у него нет, удалится и аккаунт. Восстановить их нельзя.',
    );
    expect(text('en', 'family.remove.confirmText')).toBe(
      'The member’s wishes, wishlists and events in this family will be deleted. If they have no other family, their account will be deleted too. This cannot be undone.',
    );
  });
});
