import {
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

import { RequireAuth } from '../auth/RequireAuth';
import i18n from '../i18n';
import {
  deferredResponse,
  expectNoBody,
  expectNotInMarkup,
  expectNotPersisted,
  findAlert,
  findButton,
  findStatus,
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
import { FamilyPage } from './FamilyPage';

// T035 · FR-030, E-4 `GET /api/family/members` (contracts/api.md). Данные вымышленные (C14).

type Language = 'ru' | 'en';

const MEMBERS_ROUTE = 'GET /api/family/members';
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
    handlers: { [MEMBERS_ROUTE]: members },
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
  const handlers: FetchHandlers = { [MEMBERS_ROUTE]: () => jsonResponse(200, MEMBERS) };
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
