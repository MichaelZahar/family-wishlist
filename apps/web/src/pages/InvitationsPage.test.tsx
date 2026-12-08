import {
  APP_INFO,
  invitationCreatedSchema,
  invitationsResponseSchema,
  type Invitation,
  type InvitationCreated,
  type Me,
} from '@family-wishlist/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequireAuth } from '../auth/RequireAuth';
import i18n from '../i18n';
import {
  allRequests,
  deferredResponse,
  expectNoBody,
  expectNotInMarkup,
  expectNotPersisted,
  findAlert,
  findButton,
  findDialog,
  findStatus,
  queryDialog,
  removeClipboard,
  requestsTo,
  stubClipboard,
  text,
  writeRequests,
  type Language,
} from '../test/page';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  type FetchHandler,
  type FetchHandlers,
} from '../test/render';
import { InvitationsPage } from './InvitationsPage';
import { Layout } from './Layout';

// T050 · User Story 3: E-6 `GET /api/invitations`, E-7 `POST /api/invitations`,
// E-8 `DELETE /api/invitations/:id` (contracts/api.md); `docs/permissions.md`, «Семья».
// Данные вымышленные, токен — заведомо фиктивная строка (C14).

const HOME = 'страница семьи';
const LOGIN = 'страница входа';
const INVITATIONS_PATH = '/api/invitations';
const LIST_ROUTE = `GET ${INVITATIONS_PATH}`;
const CREATE_ROUTE = `POST ${INVITATIONS_PATH}`;

const ADMIN: Me = makeMe({ role: 'admin' });
const MEMBER: Me = makeMe({ role: 'member' });

// Новые первыми — порядок ответа E-6.
const NEWER: Invitation = {
  id: '00000000-0000-4000-8000-000000000102',
  createdAt: '2026-11-12T09:30:00.000Z',
  expiresAt: '2026-11-19T09:30:00.000Z',
};
const OLDER: Invitation = {
  id: '00000000-0000-4000-8000-000000000101',
  createdAt: '2026-11-10T18:00:00.000Z',
  expiresAt: '2026-11-17T18:00:00.000Z',
};

const FAKE_TOKEN = 'fake-invite-token-AAAAAAAAAAAAAAAAAAAAAAAAAA';
const CREATED: InvitationCreated = invitationCreatedSchema.parse({
  id: '00000000-0000-4000-8000-000000000103',
  createdAt: '2026-11-14T12:00:00.000Z',
  expiresAt: '2026-11-21T12:00:00.000Z',
  url: `http://localhost:5173/invite#${FAKE_TOKEN}`,
});
const CREATED_ROW: Invitation = {
  id: CREATED.id,
  createdAt: CREATED.createdAt,
  expiresAt: CREATED.expiresAt,
};

const KEYS = [
  'nav.invitations',
  'invitations.create',
  'invitations.linkLabel',
  'invitations.linkHint',
  'invitations.copy',
  'invitations.copied',
  'invitations.close',
  'invitations.empty',
  'invitations.createdAt',
  'invitations.expiresAt',
  'invitations.revoke',
  'invitations.revokeConfirm.title',
  'invitations.revokeConfirm.confirm',
  'invitations.revokeConfirm.cancel',
] as const;

function deletePath(invitation: Invitation): string {
  return `${INVITATIONS_PATH}/${invitation.id}`;
}

// Состояние сервера: список действующих приглашений меняется созданием и отзывом.
function makeServer(initial: readonly Invitation[], overrides: FetchHandlers = {}) {
  const state = { invitations: [...initial] };
  const handlers: FetchHandlers = {
    [LIST_ROUTE]: () =>
      jsonResponse(200, invitationsResponseSchema.parse({ invitations: state.invitations })),
    [CREATE_ROUTE]: () => {
      state.invitations = [CREATED_ROW, ...state.invitations];
      return jsonResponse(201, CREATED);
    },
  };
  for (const invitation of [...initial, CREATED_ROW]) {
    handlers[`DELETE ${deletePath(invitation)}`] = () => {
      state.invitations = state.invitations.filter((item) => item.id !== invitation.id);
      return new Response(null, { status: 204 });
    };
  }
  return { state, handlers: { ...handlers, ...overrides } };
}

function TestRoutes() {
  return (
    <Routes>
      <Route element={<RequireAuth />}>
        <Route element={<Layout />}>
          <Route path="/" element={<p>{HOME}</p>} />
          <Route path="/invitations" element={<InvitationsPage />} />
        </Route>
      </Route>
      <Route path="/login" element={<p>{LOGIN}</p>} />
    </Routes>
  );
}

interface RenderOptions {
  me?: Me;
  route?: string;
  initial?: readonly Invitation[];
  handlers?: FetchHandlers;
}

function renderInvitations({
  me = ADMIN,
  route = '/invitations',
  initial = [NEWER, OLDER],
  handlers = {},
}: RenderOptions = {}) {
  const server = makeServer(initial, handlers);
  return { ...renderWithProviders(<TestRoutes />, { route, me, handlers: server.handlers }) };
}

async function findPage(language: Language): Promise<HTMLElement> {
  await screen.findByRole('heading', { level: 1, name: text(language, 'invitations.title') });
  return screen.getByRole('main');
}

// Строки списка — только внутри `main`: навигация каркаса может быть списком.
function rows(): HTMLElement[] {
  return within(screen.getByRole('main')).queryAllByRole('listitem');
}

async function findRows(count: number): Promise<HTMLElement[]> {
  await waitFor(() => {
    expect(rows()).toHaveLength(count);
  });
  return rows();
}

// Строка приглашения: даты — элементы `<time dateTime="<ISO из ответа>">`.
function hasTime(row: HTMLElement, iso: string): boolean {
  return [...row.querySelectorAll('time')].some((time) => time.getAttribute('datetime') === iso);
}

function rowOf(invitation: Invitation): HTMLElement | undefined {
  return rows().find((row) => hasTime(row, invitation.createdAt));
}

async function findRow(invitation: Invitation): Promise<HTMLElement> {
  return waitFor(() => {
    const row = rowOf(invitation);
    if (!row) throw new Error(`Нет строки приглашения ${invitation.id}`);
    return row;
  });
}

function queryLink(language: Language): HTMLElement | null {
  return screen.queryByRole('textbox', { name: text(language, 'invitations.linkLabel') });
}

async function findLink(language: Language): Promise<HTMLInputElement> {
  const input = await screen.findByRole('textbox', {
    name: text(language, 'invitations.linkLabel'),
  });
  expect(input).toBeInstanceOf(HTMLInputElement);
  return input as HTMLInputElement;
}

async function createInvitation(language: Language = 'ru'): Promise<HTMLInputElement> {
  fireEvent.click(await findButton(text(language, 'invitations.create')));
  return findLink(language);
}

async function openRevokeDialog(invitation: Invitation): Promise<HTMLElement> {
  const row = await findRow(invitation);
  fireEvent.click(within(row).getByRole('button', { name: text('ru', 'invitations.revoke') }));
  return findDialog(text('ru', 'invitations.revokeConfirm.title'));
}

// Очередь микрозадач и эффектов React отработала.
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('InvitationsPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    removeClipboard();
    vi.restoreAllMocks();
  });

  it('T050, FR-034, N-UX-04: ключи nav.invitations и invitations.* есть в ru и en и различаются', () => {
    for (const key of KEYS) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  describe('права (permissions.md, «Семья»)', () => {
    it.each(['ru', 'en'] as const)(
      'T050, SC-003: admin видит пункт меню nav.invitations (%s); переход открывает страницу и запрашивает E-6',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderInvitations({ route: '/' });

        expect(await screen.findByText(HOME)).toBeDefined();
        const link = await screen.findByRole('link', { name: text(language, 'nav.invitations') });
        expect(link.getAttribute('href')).toBe('/invitations');
        expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)).toHaveLength(0);

        fireEvent.click(link);

        await findPage(language);
        await findRows(2);
        expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)).toHaveLength(1);
        expect(screen.queryByRole('alert')).toBeNull();
      },
    );

    it.each(['ru', 'en'] as const)(
      'T050, AC-5, US3-5, US3-10, FR-012, FR-037: member не видит пункт меню и на /invitations получает «нет прав» (%s) без запросов',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderInvitations({ me: MEMBER });

        await findAlert(text(language, 'errors.forbidden'));
        expect(screen.queryByRole('link', { name: text(language, 'nav.invitations') })).toBeNull();
        expect(
          screen.queryByRole('button', { name: text(language, 'invitations.create') }),
        ).toBeNull();
        expect(rows()).toHaveLength(0);
        await settle();
        // Ни списка, ни создания, ни отзыва: member запросов к приглашениям не делает.
        expect(
          allRequests(fetchMock).filter((request) =>
            request.url.pathname.startsWith(INVITATIONS_PATH),
          ),
        ).toHaveLength(0);
        expect(writeRequests(fetchMock)).toEqual([]);
        expect(screen.queryByText(LOGIN)).toBeNull();
      },
    );

    // T033 · F7 US4 (specs/005-admin-panel: FR-034, FR-035; AC-18): история приглашений F7 — только
    // admin; member на `/invitations` — как F1. Сервер вернул бы записи: страница их не запрашивает.
    it.each(['ru', 'en'] as const)(
      'T033 FR-034, FR-035, AC-18: member на /invitations — отказ errors.forbidden, истории нет, E-6 не запрашивается, действий с приглашениями нет (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderInvitations({ me: MEMBER, initial: [NEWER, OLDER] });

        await findAlert(text(language, 'errors.forbidden'));
        await settle();
        expect(rows()).toHaveLength(0);
        for (const invitation of [NEWER, OLDER]) {
          expect(rowOf(invitation)).toBeUndefined();
        }
        expect(document.querySelectorAll('main time')).toHaveLength(0);
        for (const key of ['invitations.create', 'invitations.revoke'] as const) {
          expect(screen.queryByRole('button', { name: text(language, key) }), key).toBeNull();
        }
        expect(screen.queryByRole('link', { name: text(language, 'nav.invitations') })).toBeNull();
        expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)).toHaveLength(0);
        expect(writeRequests(fetchMock)).toEqual([]);
      },
    );

    it('T050, FR-037: 403 FORBIDDEN от E-6 показывает errors.forbidden в role="alert" без списка', async () => {
      renderInvitations({ handlers: { [LIST_ROUTE]: () => errorResponse(403, 'FORBIDDEN') } });

      await findPage('ru');
      await findAlert(text('ru', 'errors.forbidden'));
      expect(rows()).toHaveLength(0);
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  describe('список (E-6)', () => {
    it.each(['ru', 'en'] as const)(
      'T050, US3-9, FR-036, FR-038: два действующих приглашения показаны с датой создания и сроком, в порядке ответа, без ссылок (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderInvitations();

        await findPage(language);
        const [first, second] = await findRows(2);
        for (const [row, invitation] of [
          [first, NEWER],
          [second, OLDER],
        ] as const) {
          expect(row).toBeDefined();
          if (!row) continue;
          expect(hasTime(row, invitation.createdAt), 'createdAt').toBe(true);
          expect(hasTime(row, invitation.expiresAt), 'expiresAt').toBe(true);
          expect(row.textContent).toContain(text(language, 'invitations.createdAt'));
          expect(row.textContent).toContain(text(language, 'invitations.expiresAt'));
          // Даты показаны текстом, а не сырой строкой ISO.
          expect(row.textContent).not.toContain(invitation.createdAt);
          expect(row.textContent).not.toContain(invitation.expiresAt);
          expect(
            within(row).getByRole('button', { name: text(language, 'invitations.revoke') }),
          ).toBeDefined();
        }
        expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)).toHaveLength(1);
        expect(writeRequests(fetchMock)).toEqual([]);
        // FR-038: в списке нет ни ссылки, ни кнопки копирования.
        expect(queryLink(language)).toBeNull();
        expect(
          screen.queryByRole('button', { name: text(language, 'invitations.copy') }),
        ).toBeNull();
        expectNotInMarkup('/invite#');
        expect(screen.queryByRole('alert')).toBeNull();
      },
    );

    it('T050, FR-036: пустой список показывает invitations.empty и кнопку создания', async () => {
      renderInvitations({ initial: [] });

      await findPage('ru');
      expect(await screen.findByText(text('ru', 'invitations.empty'))).toBeDefined();
      expect(rows()).toHaveLength(0);
      expect((await findButton(text('ru', 'invitations.create'))).disabled).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('T050: пока запрос списка идёт — role="status" с app.loading, без строк и ошибки', async () => {
      renderInvitations({ handlers: { [LIST_ROUTE]: () => new Promise<Response>(() => {}) } });

      const main = await findPage('ru');
      await waitFor(() => {
        expect(within(main).getByRole('status').textContent).toBe(text('ru', 'app.loading'));
      });
      expect(rows()).toHaveLength(0);
      expect(screen.queryByText(text('ru', 'invitations.empty'))).toBeNull();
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
      'T050: ошибка запроса списка (%s) показывает errors.generic в role="alert"',
      async (_name, handler) => {
        renderInvitations({ handlers: { [LIST_ROUTE]: handler } });

        await findPage('ru');
        await findAlert(text('ru', 'errors.generic'));
        expect(rows()).toHaveLength(0);
        expect(screen.queryByText(text('ru', 'invitations.empty'))).toBeNull();
      },
    );
  });

  describe('создание (E-7)', () => {
    it.each(['ru', 'en'] as const)(
      'T050, AC-2, US3-1, FR-006, FR-038: создание отправляет POST /api/invitations без тела и показывает ссылку с кнопкой копирования (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock, queryClient } = renderInvitations();

        await findPage(language);
        await findRows(2);
        const link = await createInvitation(language);

        expect(link.value).toBe(CREATED.url);
        expect(link.readOnly).toBe(true);
        expect(await screen.findByText(text(language, 'invitations.linkHint'))).toBeDefined();
        expect((await findButton(text(language, 'invitations.copy'))).disabled).toBe(false);
        const created = requestsTo(fetchMock, 'POST', INVITATIONS_PATH);
        expect(created).toHaveLength(1);
        expectNoBody(created[0]);
        // Ссылка живёт только в состоянии страницы (FR-038).
        expectNotPersisted(FAKE_TOKEN, queryClient);
        expect(screen.queryByRole('alert')).toBeNull();
      },
    );

    it('T050, FR-036, FR-038: после создания новое приглашение — первая строка списка; ссылка только в поле, не в строках', async () => {
      renderInvitations();

      await findRows(2);
      await createInvitation();

      const [first] = await findRows(3);
      expect(first && hasTime(first, CREATED.createdAt)).toBe(true);
      expect(first && hasTime(first, CREATED.expiresAt)).toBe(true);
      for (const row of rows()) {
        expect(row.innerHTML).not.toContain(FAKE_TOKEN);
        expect(row.innerHTML).not.toContain('/invite#');
      }
      expect(screen.getAllByRole('textbox')).toHaveLength(1);
    });

    it('T050, US3-1: кнопка копирования пишет ссылку в буфер обмена и сообщает invitations.copied в role="status"', async () => {
      const writeText = stubClipboard();
      renderInvitations();

      await createInvitation();
      expect(screen.queryByText(text('ru', 'invitations.copied'))).toBeNull();
      fireEvent.click(await findButton(text('ru', 'invitations.copy')));

      await findStatus(text('ru', 'invitations.copied'));
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith(CREATED.url);
      // Ссылка остаётся на экране до закрытия.
      expect((await findLink('ru')).value).toBe(CREATED.url);
    });

    it('T050: отказ буфера обмена не сообщает об успехе; ссылка остаётся для ручного копирования', async () => {
      const writeText = stubClipboard(() => Promise.reject(new Error('NotAllowedError')));
      renderInvitations();

      await createInvitation();
      fireEvent.click(await findButton(text('ru', 'invitations.copy')));

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledTimes(1);
      });
      await settle();
      expect(screen.queryByText(text('ru', 'invitations.copied'))).toBeNull();
      expect((await findLink('ru')).value).toBe(CREATED.url);
    });

    it('T050, FR-038: закрытие убирает ссылку из разметки; приглашение остаётся в списке', async () => {
      const { queryClient } = renderInvitations();

      await createInvitation();
      await findRows(3);
      fireEvent.click(await findButton(text('ru', 'invitations.close')));

      await waitFor(() => {
        expect(queryLink('ru')).toBeNull();
      });
      expect(screen.queryByRole('button', { name: text('ru', 'invitations.copy') })).toBeNull();
      expect(screen.queryByText(text('ru', 'invitations.linkHint'))).toBeNull();
      expectNotInMarkup(FAKE_TOKEN);
      expectNotInMarkup('/invite#');
      expectNotPersisted(FAKE_TOKEN, queryClient);
      expect(await findRow(CREATED_ROW)).toBeDefined();
      expect(rows()).toHaveLength(3);
    });

    it('T050, FR-038: ссылка показывается один раз — после ухода со страницы и возврата её нет', async () => {
      const { fetchMock, queryClient } = renderInvitations();

      await createInvitation();
      fireEvent.click(screen.getByRole('link', { name: APP_INFO.name }));
      expect(await screen.findByText(HOME)).toBeDefined();
      expectNotInMarkup(FAKE_TOKEN);

      fireEvent.click(await screen.findByRole('link', { name: text('ru', 'nav.invitations') }));

      await findPage('ru');
      expect(await findRow(CREATED_ROW)).toBeDefined();
      expect(queryLink('ru')).toBeNull();
      expectNotInMarkup(FAKE_TOKEN);
      expectNotInMarkup('/invite#');
      expectNotPersisted(FAKE_TOKEN, queryClient);
      // Возврат на страницу новое приглашение не создаёт.
      expect(requestsTo(fetchMock, 'POST', INVITATIONS_PATH)).toHaveLength(1);
    });

    it.each([
      ['429 RATE_LIMITED', 'errors.rateLimited', () => errorResponse(429, 'RATE_LIMITED')],
      ['403 FORBIDDEN', 'errors.forbidden', () => errorResponse(403, 'FORBIDDEN')],
      ['500 INTERNAL_ERROR', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
      [
        'сетевая ошибка',
        'errors.generic',
        (): Response => {
          throw new TypeError('Failed to fetch');
        },
      ],
    ] satisfies [string, string, FetchHandler][])(
      'T050, FR-020: ошибка создания (%s) показывает %s в role="alert", ссылки нет, кнопка снова доступна',
      async (_name, key, handler) => {
        const { fetchMock } = renderInvitations({ handlers: { [CREATE_ROUTE]: handler } });

        await findRows(2);
        const create = await findButton(text('ru', 'invitations.create'));
        fireEvent.click(create);

        await findAlert(text('ru', key));
        expect(requestsTo(fetchMock, 'POST', INVITATIONS_PATH)).toHaveLength(1);
        expect(queryLink('ru')).toBeNull();
        expect(rows()).toHaveLength(2);
        await waitFor(() => {
          expect(create.disabled).toBe(false);
        });
      },
    );

    it('T050: кнопка создания недоступна во время запроса — второго приглашения нет', async () => {
      const pending = deferredResponse();
      const { fetchMock } = renderInvitations({
        handlers: { [CREATE_ROUTE]: () => pending.promise },
      });

      await findRows(2);
      const create = await findButton(text('ru', 'invitations.create'));
      fireEvent.click(create);

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'POST', INVITATIONS_PATH)).toHaveLength(1);
      });
      expect(create.disabled).toBe(true);
      fireEvent.click(create);
      expect(requestsTo(fetchMock, 'POST', INVITATIONS_PATH)).toHaveLength(1);

      pending.resolve(jsonResponse(201, CREATED));
      expect((await findLink('ru')).value).toBe(CREATED.url);
      expect(requestsTo(fetchMock, 'POST', INVITATIONS_PATH)).toHaveLength(1);
      await waitFor(() => {
        expect(create.disabled).toBe(false);
      });
    });
  });

  describe('отзыв (E-8)', () => {
    it('T050, US3-4, FR-011, SC-011: отзыв спрашивает подтверждение диалогом в разметке, без window.confirm и без запроса', async () => {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
      const { fetchMock } = renderInvitations();

      const dialog = await openRevokeDialog(OLDER);

      expect(
        within(dialog).getByRole('button', {
          name: text('ru', 'invitations.revokeConfirm.confirm'),
        }),
      ).toBeDefined();
      expect(
        within(dialog).getByRole('button', {
          name: text('ru', 'invitations.revokeConfirm.cancel'),
        }),
      ).toBeDefined();
      expect(confirm).not.toHaveBeenCalled();
      expect(alert).not.toHaveBeenCalled();
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(rows()).toHaveLength(2);
    });

    it('T050, US3-4, FR-011, FR-036: подтверждение отправляет DELETE /api/invitations/:id без тела; строка исчезает, остальные на месте', async () => {
      const { fetchMock } = renderInvitations();

      const dialog = await openRevokeDialog(OLDER);
      fireEvent.click(
        within(dialog).getByRole('button', {
          name: text('ru', 'invitations.revokeConfirm.confirm'),
        }),
      );

      await waitFor(() => {
        expect(rowOf(OLDER)).toBeUndefined();
      });
      expect(rowOf(NEWER)).toBeDefined();
      expect(rows()).toHaveLength(1);
      const deleted = requestsTo(fetchMock, 'DELETE', deletePath(OLDER));
      expect(deleted).toHaveLength(1);
      expectNoBody(deleted[0]);
      expect(writeRequests(fetchMock)).toEqual([`DELETE ${deletePath(OLDER)}`]);
      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('T050, US3-4: отмена закрывает диалог без запроса; приглашение остаётся в списке', async () => {
      const { fetchMock } = renderInvitations();

      const dialog = await openRevokeDialog(NEWER);
      fireEvent.click(
        within(dialog).getByRole('button', {
          name: text('ru', 'invitations.revokeConfirm.cancel'),
        }),
      );

      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
      await settle();
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(rowOf(NEWER)).toBeDefined();
      expect(rows()).toHaveLength(2);
    });

    it.each([
      [
        '409 INVITATION_NOT_ACTIVE',
        'errors.invitationNotActive',
        () => errorResponse(409, 'INVITATION_NOT_ACTIVE'),
      ],
      ['404 NOT_FOUND', 'errors.notFound', () => errorResponse(404, 'NOT_FOUND')],
      ['403 FORBIDDEN', 'errors.forbidden', () => errorResponse(403, 'FORBIDDEN')],
      ['500 INTERNAL_ERROR', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
      [
        'сетевая ошибка',
        'errors.generic',
        (): Response => {
          throw new TypeError('Failed to fetch');
        },
      ],
    ] satisfies [string, string, FetchHandler][])(
      'T050, US3-8, E-8: ошибка отзыва (%s) показывает %s в role="alert"',
      async (_name, key, handler) => {
        const { fetchMock } = renderInvitations({
          handlers: { [`DELETE ${deletePath(OLDER)}`]: handler },
        });

        const dialog = await openRevokeDialog(OLDER);
        fireEvent.click(
          within(dialog).getByRole('button', {
            name: text('ru', 'invitations.revokeConfirm.confirm'),
          }),
        );

        await findAlert(text('ru', key));
        expect(requestsTo(fetchMock, 'DELETE', deletePath(OLDER))).toHaveLength(1);
        // Чужое приглашение не затронуто.
        expect(rowOf(NEWER)).toBeDefined();
      },
    );

    it('T050: кнопка подтверждения недоступна во время запроса — повторного отзыва нет', async () => {
      const pending = deferredResponse();
      const { fetchMock } = renderInvitations({
        handlers: { [`DELETE ${deletePath(OLDER)}`]: () => pending.promise },
      });

      const dialog = await openRevokeDialog(OLDER);
      const confirm = within(dialog).getByRole<HTMLButtonElement>('button', {
        name: text('ru', 'invitations.revokeConfirm.confirm'),
      });
      fireEvent.click(confirm);

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'DELETE', deletePath(OLDER))).toHaveLength(1);
      });
      expect(confirm.disabled).toBe(true);
      fireEvent.click(confirm);
      expect(requestsTo(fetchMock, 'DELETE', deletePath(OLDER))).toHaveLength(1);

      pending.resolve(errorResponse(409, 'INVITATION_NOT_ACTIVE'));
      await findAlert(text('ru', 'errors.invitationNotActive'));
      expect(requestsTo(fetchMock, 'DELETE', deletePath(OLDER))).toHaveLength(1);
    });
  });
});
