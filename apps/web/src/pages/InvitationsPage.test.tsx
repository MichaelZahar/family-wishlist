import {
  APP_INFO,
  invitationCreatedSchema,
  invitationHistoryResponseSchema,
  type InvitationCreated,
  type InvitationHistoryItem,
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
  translation,
  type FetchHandler,
  type FetchHandlers,
} from '../test/render';
import { InvitationsPage } from './InvitationsPage';
import { FEED_COUNT_ROUTE, feedCountHandler } from '../test/feed';
import { REMINDERS_ROUTE, remindersHandler } from '../test/reminders';
import { Layout } from './Layout';

// T050 · User Story 3 F1: E-6 `GET /api/invitations`, E-7 `POST /api/invitations`,
// E-8 `DELETE /api/invitations/:id` (contracts/api.md); `docs/permissions.md`, «Семья».
// F7 T039 (specs/005-admin-panel/research.md, R-10, R-11; contracts/api.md, «Страницы web»,
// «Ключи i18n»; FR-020, FR-023, FR-025…FR-027, FR-041; N-UX-05): E-6 возвращает историю
// приглашений; список действующих F1 заменён историей. Ключи `invitations.empty`,
// `invitations.listTitle`, `invitations.createdAt`, `invitations.expiresAt` заменены ключами
// `invitations.history.*`; утверждения «строка исчезает» заменены записью в состоянии `revoked`
// (C11). Данные вымышленные, токен — заведомо фиктивная строка (C14).

const HOME = 'страница семьи';
const LOGIN = 'страница входа';
const INVITATIONS_PATH = '/api/invitations';
const LIST_ROUTE = `GET ${INVITATIONS_PATH}`;
const CREATE_ROUTE = `POST ${INVITATIONS_PATH}`;

const ADMIN: Me = makeMe({ role: 'admin' });
const MEMBER: Me = makeMe({ role: 'member' });

type Status = InvitationHistoryItem['status'];

// Записи истории всех четырёх состояний; новые первыми — порядок ответа E-6.
const NEWER: InvitationHistoryItem = {
  id: '00000000-0000-4000-8000-000000000102',
  status: 'active',
  createdAt: '2026-11-12T09:30:00.000Z',
  expiresAt: '2026-11-19T09:30:00.000Z',
  createdByName: 'Анна',
  usedAt: null,
  revokedAt: null,
  usedByName: null,
};
const USED: InvitationHistoryItem = {
  id: '00000000-0000-4000-8000-000000000104',
  status: 'used',
  createdAt: '2026-11-11T08:00:00.000Z',
  expiresAt: '2026-11-18T08:00:00.000Z',
  createdByName: 'Галина',
  usedAt: '2026-11-11T20:15:00.000Z',
  revokedAt: null,
  usedByName: 'Борис',
};
const OLDER: InvitationHistoryItem = {
  id: '00000000-0000-4000-8000-000000000101',
  status: 'active',
  createdAt: '2026-11-10T18:00:00.000Z',
  expiresAt: '2026-11-17T18:00:00.000Z',
  createdByName: 'Анна',
  usedAt: null,
  revokedAt: null,
  usedByName: null,
};
const REVOKED: InvitationHistoryItem = {
  id: '00000000-0000-4000-8000-000000000105',
  status: 'revoked',
  createdAt: '2026-11-05T07:45:00.000Z',
  expiresAt: '2026-11-12T07:45:00.000Z',
  // Автор удалён (FR-017, FR-023).
  createdByName: null,
  usedAt: null,
  revokedAt: '2026-11-06T10:10:00.000Z',
  usedByName: null,
};
const EXPIRED: InvitationHistoryItem = {
  id: '00000000-0000-4000-8000-000000000106',
  status: 'expired',
  createdAt: '2026-10-01T12:00:00.000Z',
  expiresAt: '2026-10-08T12:00:00.000Z',
  createdByName: 'Анна',
  usedAt: null,
  revokedAt: null,
  usedByName: null,
};
// Вступивший удалён (AC-15, FR-023).
const USED_BY_DELETED: InvitationHistoryItem = {
  id: '00000000-0000-4000-8000-000000000107',
  status: 'used',
  createdAt: '2026-09-20T06:30:00.000Z',
  expiresAt: '2026-09-27T06:30:00.000Z',
  createdByName: 'Анна',
  usedAt: '2026-09-21T06:30:00.000Z',
  revokedAt: null,
  usedByName: null,
};

const DEFAULT_HISTORY = [NEWER, USED, OLDER, REVOKED, EXPIRED] as const;
const ACTIVE_ITEMS = [NEWER, OLDER] as const;

const FAKE_TOKEN = 'fake-invite-token-AAAAAAAAAAAAAAAAAAAAAAAAAA';
const CREATED: InvitationCreated = invitationCreatedSchema.parse({
  id: '00000000-0000-4000-8000-000000000103',
  createdAt: '2026-11-14T12:00:00.000Z',
  expiresAt: '2026-11-21T12:00:00.000Z',
  url: `http://localhost:5173/invite#${FAKE_TOKEN}`,
});
const CREATED_ROW: InvitationHistoryItem = {
  id: CREATED.id,
  status: 'active',
  createdAt: CREATED.createdAt,
  expiresAt: CREATED.expiresAt,
  createdByName: ADMIN.profile.displayName,
  usedAt: null,
  revokedAt: null,
  usedByName: null,
};
// Момент отзыва на сервере-заглушке E-8.
const REVOKED_AT = '2026-11-15T08:00:00.000Z';

const STATUS_KEYS: Record<Status, string> = {
  active: 'invitations.history.status.active',
  used: 'invitations.history.status.used',
  revoked: 'invitations.history.status.revoked',
  expired: 'invitations.history.status.expired',
};

const KEYS = [
  'nav.invitations',
  'invitations.create',
  'invitations.linkLabel',
  'invitations.linkHint',
  'invitations.copy',
  'invitations.copied',
  'invitations.close',
  'invitations.revoke',
  'invitations.revokeConfirm.title',
  'invitations.revokeConfirm.confirm',
  'invitations.revokeConfirm.cancel',
  'invitations.history.title',
  'invitations.history.empty',
  ...Object.values(STATUS_KEYS),
  'invitations.history.createdBy',
  'invitations.history.usedBy',
  'invitations.history.createdAt',
  'invitations.history.expiresAt',
  'invitations.history.usedAt',
  'invitations.history.revokedAt',
  'invitations.history.deletedMember',
  'invitations.history.loadMore',
] as const;

// R-10: ключи списка действующих F1 удалены из обеих локалей.
const REMOVED_KEYS = [
  'invitations.listTitle',
  'invitations.empty',
  'invitations.createdAt',
  'invitations.expiresAt',
] as const;

function deletePath(invitation: InvitationHistoryItem): string {
  return `${INVITATIONS_PATH}/${invitation.id}`;
}

// Состояние сервера: история меняется созданием и отзывом; одна страница, `nextCursor: null`.
function makeServer(initial: readonly InvitationHistoryItem[], overrides: FetchHandlers = {}) {
  const state = { invitations: [...initial] };
  const handlers: FetchHandlers = {
    // F15 T018 (R-12): каркас запрашивает RM-1.
    [REMINDERS_ROUTE]: remindersHandler(),
    // F14 T061: и FD-2.
    [FEED_COUNT_ROUTE]: feedCountHandler(),
    [LIST_ROUTE]: () =>
      jsonResponse(
        200,
        invitationHistoryResponseSchema.parse({
          invitations: state.invitations,
          nextCursor: null,
        }),
      ),
    [CREATE_ROUTE]: () => {
      state.invitations = [CREATED_ROW, ...state.invitations];
      return jsonResponse(201, CREATED);
    },
  };
  for (const invitation of [...initial, CREATED_ROW]) {
    handlers[`DELETE ${deletePath(invitation)}`] = () => {
      state.invitations = state.invitations.map((item): InvitationHistoryItem =>
        item.id === invitation.id && item.status === 'active'
          ? { ...item, status: 'revoked', revokedAt: REVOKED_AT }
          : item,
      );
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
  initial?: readonly InvitationHistoryItem[];
  handlers?: FetchHandlers;
}

function renderInvitations({
  me = ADMIN,
  route = '/invitations',
  initial = DEFAULT_HISTORY,
  handlers = {},
}: RenderOptions = {}) {
  const server = makeServer(initial, handlers);
  return {
    ...renderWithProviders(<TestRoutes />, { route, me, handlers: server.handlers }),
    server,
  };
}

async function findPage(language: Language): Promise<HTMLElement> {
  await screen.findByRole('heading', { level: 1, name: text(language, 'invitations.title') });
  return screen.getByRole('main');
}

// Строки истории — только внутри `main`: навигация каркаса может быть списком.
function rows(): HTMLElement[] {
  return within(screen.getByRole('main')).queryAllByRole('listitem');
}

async function findRows(count: number): Promise<HTMLElement[]> {
  await waitFor(() => {
    expect(rows()).toHaveLength(count);
  });
  return rows();
}

// Строка записи: даты — элементы `<time dateTime="<ISO из ответа>">`.
function hasTime(row: HTMLElement, iso: string): boolean {
  return [...row.querySelectorAll('time')].some((time) => time.getAttribute('datetime') === iso);
}

function rowOf(invitation: InvitationHistoryItem): HTMLElement | undefined {
  return rows().find((row) => hasTime(row, invitation.createdAt));
}

async function findRow(invitation: InvitationHistoryItem): Promise<HTMLElement> {
  return waitFor(() => {
    const row = rowOf(invitation);
    if (!row) throw new Error(`Нет записи приглашения ${invitation.id}`);
    return row;
  });
}

function revokeButtonIn(row: HTMLElement, language: Language = 'ru'): HTMLElement | null {
  return within(row).queryByRole('button', { name: text(language, 'invitations.revoke') });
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

async function openRevokeDialog(invitation: InvitationHistoryItem): Promise<HTMLElement> {
  const row = await findRow(invitation);
  const button = revokeButtonIn(row);
  if (!button) throw new Error(`Нет действия «Отозвать» у записи ${invitation.id}`);
  fireEvent.click(button);
  return findDialog(text('ru', 'invitations.revokeConfirm.title'));
}

function confirmRevoke(dialog: HTMLElement): void {
  fireEvent.click(
    within(dialog).getByRole('button', { name: text('ru', 'invitations.revokeConfirm.confirm') }),
  );
}

// Очередь микрозадач и эффектов React отработала.
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// Запись истории: состояние, автор, вступивший и даты по contracts/api.md, «Страницы web».
function expectHistoryRow(
  row: HTMLElement,
  invitation: InvitationHistoryItem,
  language: Language,
): void {
  const content = row.textContent;
  const deleted = text(language, 'invitations.history.deletedMember');

  expect(content, 'состояние').toContain(text(language, STATUS_KEYS[invitation.status]));
  expect(content).toContain(text(language, 'invitations.history.createdBy'));
  expect(content).toContain(invitation.createdByName ?? deleted);
  expect(hasTime(row, invitation.createdAt), 'createdAt').toBe(true);
  expect(hasTime(row, invitation.expiresAt), 'expiresAt').toBe(true);
  expect(content).toContain(text(language, 'invitations.history.createdAt'));
  expect(content).toContain(text(language, 'invitations.history.expiresAt'));

  if (invitation.status === 'used') {
    expect(content).toContain(text(language, 'invitations.history.usedBy'));
    expect(content).toContain(invitation.usedByName ?? deleted);
    expect(hasTime(row, invitation.usedAt), 'usedAt').toBe(true);
    expect(content).toContain(text(language, 'invitations.history.usedAt'));
  }
  if (invitation.status === 'revoked') {
    expect(hasTime(row, invitation.revokedAt), 'revokedAt').toBe(true);
    expect(content).toContain(text(language, 'invitations.history.revokedAt'));
  }
  // Даты записи: создание и срок; у used — вступление, у revoked — отзыв. Пустых дат нет.
  const dates = [...row.querySelectorAll('time')].map((time) => time.getAttribute('datetime'));
  expect(dates.sort()).toEqual(
    [invitation.createdAt, invitation.expiresAt, invitation.usedAt, invitation.revokedAt]
      .filter((iso) => iso !== null)
      .sort(),
  );

  // Даты показаны текстом, а не сырой строкой ISO.
  for (const iso of [
    invitation.createdAt,
    invitation.expiresAt,
    invitation.usedAt,
    invitation.revokedAt,
  ]) {
    if (iso !== null) expect(content).not.toContain(iso);
  }
  // FR-025: «Отозвать» — только у действующего.
  expect(revokeButtonIn(row, language) !== null, 'кнопка «Отозвать»').toBe(
    invitation.status === 'active',
  );
}

describe('InvitationsPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    removeClipboard();
    vi.restoreAllMocks();
  });

  it('T050, T039, FR-034, N-UX-04: ключи nav.invitations и invitations.* (с историей) есть в ru и en и различаются', () => {
    for (const key of KEYS) {
      expect(text('ru', key), key).not.toBe(text('en', key));
    }
  });

  it('T039 R-10, C15: ключи списка действующих F1 удалены из ru и en', () => {
    for (const key of REMOVED_KEYS) {
      expect(translation('ru', key), `ru ${key}`).toBeUndefined();
      expect(translation('en', key), `en ${key}`).toBeUndefined();
    }
  });

  describe('права (permissions.md, «Семья»)', () => {
    it.each(['ru', 'en'] as const)(
      'T050, T039, SC-003: admin видит пункт меню nav.invitations (%s); переход открывает страницу и запрашивает E-6',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderInvitations({ route: '/' });

        expect(await screen.findByText(HOME)).toBeDefined();
        const link = await screen.findByRole('link', { name: text(language, 'nav.invitations') });
        expect(link.getAttribute('href')).toBe('/invitations');
        expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)).toHaveLength(0);

        fireEvent.click(link);

        await findPage(language);
        await findRows(DEFAULT_HISTORY.length);
        expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)).toHaveLength(1);
        // Первая страница — без курсора.
        expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)[0]?.url.search).toBe('');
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
        // Ни истории, ни создания, ни отзыва: member запросов к приглашениям не делает.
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
        const { fetchMock } = renderInvitations({ me: MEMBER });

        await findAlert(text(language, 'errors.forbidden'));
        await settle();
        expect(rows()).toHaveLength(0);
        for (const invitation of DEFAULT_HISTORY) {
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

    it('T050, FR-037: 403 FORBIDDEN от E-6 показывает errors.forbidden в role="alert" без истории', async () => {
      renderInvitations({ handlers: { [LIST_ROUTE]: () => errorResponse(403, 'FORBIDDEN') } });

      await findPage('ru');
      await findAlert(text('ru', 'errors.forbidden'));
      expect(rows()).toHaveLength(0);
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  describe('история (E-6)', () => {
    it.each(['ru', 'en'] as const)(
      'T039 AC-13, US5 сценарий 1, FR-020, FR-023, FR-025, FR-026, N-UX-05: записи всех состояний в порядке ответа — заголовок invitations.history.title, состояние, автор, вступивший, даты; «Отозвать» только у active; без ссылок (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderInvitations();

        const main = await findPage(language);
        expect(
          within(main).getByRole('heading', { name: text(language, 'invitations.history.title') }),
        ).toBeDefined();
        const found = await findRows(DEFAULT_HISTORY.length);
        DEFAULT_HISTORY.forEach((invitation, index) => {
          const row = found[index];
          expect(row, invitation.id).toBeDefined();
          if (row) expectHistoryRow(row, invitation, language);
        });
        expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)).toHaveLength(1);
        expect(writeRequests(fetchMock)).toEqual([]);
        // FR-024: в истории нет ни ссылки, ни кнопки копирования.
        expect(queryLink(language)).toBeNull();
        expect(
          screen.queryByRole('button', { name: text(language, 'invitations.copy') }),
        ).toBeNull();
        expectNotInMarkup('/invite#');
        expect(screen.queryByRole('alert')).toBeNull();
        // `nextCursor: null` — кнопки «Показать ещё» нет.
        expect(
          screen.queryByRole('button', { name: text(language, 'invitations.history.loadMore') }),
        ).toBeNull();
      },
    );

    it.each(['ru', 'en'] as const)(
      'T039 AC-15, FR-023: вступивший удалён (usedByName: null) — «удалённый участник» в записи used (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderInvitations({ initial: [USED_BY_DELETED] });

        const row = await findRow(USED_BY_DELETED);
        expectHistoryRow(row, USED_BY_DELETED, language);
        expect(row.textContent).toContain(text(language, 'invitations.history.usedBy'));
        expect(row.textContent).toContain(text(language, 'invitations.history.deletedMember'));
      },
    );

    // Находка `/verify-spec` F7: формат даты по языку интерфейса. Эталон — опции `DateTime`
    // (`components/DateTime.tsx`): `dateStyle: 'medium'`, `timeStyle: 'short'`.
    it.each([
      ['ru', 'en'],
      ['en', 'ru'],
    ] as const)(
      'T039 FR-026, US5 сценарий 1, AC-13, SC-010, N-UX-05: даты записей (создано, действует до, использовано, отозвано) — текстом по языку %s, не по %s',
      async (language, other) => {
        const format = (lng: Language, iso: string) =>
          new Intl.DateTimeFormat(lng, { dateStyle: 'medium', timeStyle: 'short' }).format(
            new Date(iso),
          );
        await i18n.changeLanguage(language);
        renderInvitations({ initial: [NEWER, USED, REVOKED] });
        await findRows(3);

        for (const invitation of [NEWER, USED, REVOKED]) {
          const row = await findRow(invitation);
          const isos = [
            invitation.createdAt,
            invitation.expiresAt,
            invitation.usedAt,
            invitation.revokedAt,
          ].filter((iso) => iso !== null);

          for (const iso of isos) {
            const time = [...row.querySelectorAll('time')].find(
              (element) => element.getAttribute('datetime') === iso,
            );
            const expected = format(language, iso);

            expect(expected, `формат ${iso} различается между ru и en`).not.toBe(
              format(other, iso),
            );
            expect(time?.textContent, `${invitation.status} ${iso}`).toBe(expected);
          }
        }
      },
    );

    it('T039 AC-12, FR-023: автор удалён (createdByName: null) — «удалённый участник» в записи revoked', async () => {
      renderInvitations({ initial: [REVOKED] });

      const row = await findRow(REVOKED);
      expectHistoryRow(row, REVOKED, 'ru');
      expect(row.textContent).toContain(text('ru', 'invitations.history.deletedMember'));
    });

    it('T039 US5 сценарий 6, FR-027 (заменяет invitations.empty F1): истории нет — invitations.history.empty и кнопка создания', async () => {
      renderInvitations({ initial: [] });

      await findPage('ru');
      expect(await screen.findByText(text('ru', 'invitations.history.empty'))).toBeDefined();
      expect(rows()).toHaveLength(0);
      expect((await findButton(text('ru', 'invitations.create'))).disabled).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('T050, T039: пока запрос истории идёт — role="status" с app.loading, без записей и ошибки', async () => {
      renderInvitations({ handlers: { [LIST_ROUTE]: () => new Promise<Response>(() => {}) } });

      const main = await findPage('ru');
      await waitFor(() => {
        expect(within(main).getByRole('status').textContent).toBe(text('ru', 'app.loading'));
      });
      expect(rows()).toHaveLength(0);
      expect(screen.queryByText(text('ru', 'invitations.history.empty'))).toBeNull();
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
      'T050, T039: ошибка запроса истории (%s) показывает errors.generic в role="alert"',
      async (_name, handler) => {
        renderInvitations({ handlers: { [LIST_ROUTE]: handler } });

        await findPage('ru');
        await findAlert(text('ru', 'errors.generic'));
        expect(rows()).toHaveLength(0);
        expect(screen.queryByText(text('ru', 'invitations.history.empty'))).toBeNull();
      },
    );
  });

  // AC-14, FR-022: «Показать ещё» по `nextCursor`; склейка страниц убирает повтор по `id`
  // (contracts/api.md, «Страницы web»; research.md, R-11).
  describe('страницы истории (AC-14, FR-022)', () => {
    const CURSOR = 'next-page-cursor-1';
    const FIRST_PAGE = [NEWER, USED, OLDER] as const;
    // Вторая страница повторяет последнюю запись первой: показывается один раз.
    const SECOND_PAGE = [OLDER, REVOKED, EXPIRED] as const;

    const pages: FetchHandler = (_init, url) => {
      const cursor = url?.searchParams.get('cursor') ?? null;
      return jsonResponse(
        200,
        invitationHistoryResponseSchema.parse(
          cursor === null
            ? { invitations: FIRST_PAGE, nextCursor: CURSOR }
            : cursor === CURSOR
              ? { invitations: SECOND_PAGE, nextCursor: null }
              : { invitations: [], nextCursor: null },
        ),
      );
    };

    it.each(['ru', 'en'] as const)(
      'T039 AC-14, FR-022: nextCursor — кнопка invitations.history.loadMore; нажатие запрашивает E-6 с cursor, записи добавляются под загруженными без повтора по id; затем кнопки нет (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderInvitations({ handlers: { [LIST_ROUTE]: pages } });

        await findRows(FIRST_PAGE.length);
        const loadMore = await findButton(text(language, 'invitations.history.loadMore'));
        expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)).toHaveLength(1);

        fireEvent.click(loadMore);

        const all = await findRows(5);
        const requests = requestsTo(fetchMock, 'GET', INVITATIONS_PATH);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.url.searchParams.get('cursor')).toBe(CURSOR);
        expect([...requests[1]!.url.searchParams.keys()]).toEqual(['cursor']);
        [NEWER, USED, OLDER, REVOKED, EXPIRED].forEach((invitation, index) => {
          const row = all[index];
          expect(row && hasTime(row, invitation.createdAt), invitation.id).toBe(true);
        });
        expect(rows().filter((row) => hasTime(row, OLDER.createdAt))).toHaveLength(1);
        await waitFor(() => {
          expect(
            screen.queryByRole('button', {
              name: text(language, 'invitations.history.loadMore'),
            }),
          ).toBeNull();
        });
        expect(writeRequests(fetchMock)).toEqual([]);
      },
    );

    it('T039 FR-022: nextCursor: null — кнопки invitations.history.loadMore нет', async () => {
      renderInvitations();

      await findRows(DEFAULT_HISTORY.length);
      await settle();
      expect(
        screen.queryByRole('button', { name: text('ru', 'invitations.history.loadMore') }),
      ).toBeNull();
    });

    // Ревью T045, R-1: ошибка следующей страницы не скрывает загруженные записи; повтор — той же
    // кнопкой (contracts/api.md, «Страницы web»; N-UX-05).
    it.each([
      ['500 INTERNAL_ERROR', () => errorResponse(500, 'INTERNAL_ERROR')],
      [
        'сетевая ошибка',
        (): Response => {
          throw new TypeError('Failed to fetch');
        },
      ],
    ] satisfies [string, FetchHandler][])(
      'T045 R-1, AC-14, FR-022: ошибка второй страницы (%s) — записи первой страницы остаются, errors.generic в role="alert", invitations.history.loadMore доступна и повтор догружает записи',
      async (_name, failure) => {
        let failNext = true;
        const flaky: FetchHandler = (init, url) => {
          if (url?.searchParams.get('cursor') === CURSOR && failNext) {
            failNext = false;
            return failure();
          }
          return pages(init, url);
        };
        const { fetchMock } = renderInvitations({ handlers: { [LIST_ROUTE]: flaky } });

        await findRows(FIRST_PAGE.length);
        fireEvent.click(await findButton(text('ru', 'invitations.history.loadMore')));

        await findAlert(text('ru', 'errors.generic'));
        await settle();
        expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)).toHaveLength(2);
        // Загруженные записи на месте, в прежнем порядке.
        const kept = rows();
        expect(kept).toHaveLength(FIRST_PAGE.length);
        FIRST_PAGE.forEach((invitation, index) => {
          const row = kept[index];
          expect(row && hasTime(row, invitation.createdAt), invitation.id).toBe(true);
        });
        expect(screen.queryByText(text('ru', 'invitations.history.empty'))).toBeNull();
        const retry = await findButton(text('ru', 'invitations.history.loadMore'));
        expect(retry.disabled).toBe(false);

        fireEvent.click(retry);

        await findRows(5);
        const requests = requestsTo(fetchMock, 'GET', INVITATIONS_PATH);
        expect(requests).toHaveLength(3);
        expect(requests[2]?.url.searchParams.get('cursor')).toBe(CURSOR);
        await waitFor(() => {
          expect(screen.queryByRole('alert')).toBeNull();
        });
        expect(writeRequests(fetchMock)).toEqual([]);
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
        await findRows(DEFAULT_HISTORY.length);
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

    it('T050, T039, FR-038: после создания история перезапрашивается — новое приглашение первой записью active; ссылка только в поле, не в записях', async () => {
      const { fetchMock } = renderInvitations();

      await findRows(DEFAULT_HISTORY.length);
      await createInvitation();

      const [first] = await findRows(DEFAULT_HISTORY.length + 1);
      expect(first).toBeDefined();
      if (first) expectHistoryRow(first, CREATED_ROW, 'ru');
      expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH).length).toBeGreaterThanOrEqual(2);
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

    it('F10 T008, R-MAIL-10: «Отправить по почте» — mailto без адресата, с темой, текстом и ссылкой', async () => {
      const { fetchMock } = renderInvitations();
      await createInvitation();
      const before = writeRequests(fetchMock).length;

      const link = screen.getByRole<HTMLAnchorElement>('link', {
        name: text('ru', 'invitations.mail.action'),
      });
      const url = new URL(link.href);

      expect(url.protocol).toBe('mailto:');
      expect(url.pathname).toBe('');
      expect(url.searchParams.get('subject')).toBe(text('ru', 'invitations.mail.subject'));
      // `#` ссылки закодирован: фрагмент не теряется.
      expect(url.hash).toBe('');
      expect(url.searchParams.get('body')).toContain(CREATED.url);
      expect(writeRequests(fetchMock)).toHaveLength(before);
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

    it('T050, T039, FR-038: закрытие убирает ссылку из разметки; приглашение остаётся в истории', async () => {
      const { queryClient } = renderInvitations();

      await createInvitation();
      await findRows(DEFAULT_HISTORY.length + 1);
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
      expect(rows()).toHaveLength(DEFAULT_HISTORY.length + 1);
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

        await findRows(DEFAULT_HISTORY.length);
        const create = await findButton(text('ru', 'invitations.create'));
        fireEvent.click(create);

        await findAlert(text('ru', key));
        expect(requestsTo(fetchMock, 'POST', INVITATIONS_PATH)).toHaveLength(1);
        expect(queryLink('ru')).toBeNull();
        expect(rows()).toHaveLength(DEFAULT_HISTORY.length);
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

      await findRows(DEFAULT_HISTORY.length);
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

  describe('отзыв из истории (E-8, FR-025)', () => {
    it('T039 FR-025: «Отозвать» есть только у записей active — у used, revoked, expired его нет', async () => {
      renderInvitations();

      await findRows(DEFAULT_HISTORY.length);
      for (const invitation of DEFAULT_HISTORY) {
        const row = await findRow(invitation);
        expect(revokeButtonIn(row) !== null, invitation.status).toBe(
          invitation.status === 'active',
        );
      }
      expect(
        within(screen.getByRole('main')).queryAllByRole('button', {
          name: text('ru', 'invitations.revoke'),
        }),
      ).toHaveLength(ACTIVE_ITEMS.length);
    });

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
      expect(rows()).toHaveLength(DEFAULT_HISTORY.length);
    });

    it('T050, T039, US5 сценарий 5, FR-025 (заменяет «строка исчезает» F1): подтверждение отправляет DELETE /api/invitations/:id без тела, затем перезапрос истории — запись revoked с датой отзыва, без «Отозвать»; остальные записи на месте', async () => {
      const { fetchMock } = renderInvitations();

      const dialog = await openRevokeDialog(OLDER);
      confirmRevoke(dialog);

      await waitFor(() => {
        const row = rowOf(OLDER);
        expect(row && hasTime(row, REVOKED_AT)).toBe(true);
      });
      const row = await findRow(OLDER);
      expectHistoryRow(row, { ...OLDER, status: 'revoked', revokedAt: REVOKED_AT }, 'ru');
      expect(rows()).toHaveLength(DEFAULT_HISTORY.length);
      expectHistoryRow(await findRow(NEWER), NEWER, 'ru');
      const deleted = requestsTo(fetchMock, 'DELETE', deletePath(OLDER));
      expect(deleted).toHaveLength(1);
      expectNoBody(deleted[0]);
      expect(writeRequests(fetchMock)).toEqual([`DELETE ${deletePath(OLDER)}`]);
      expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH).length).toBeGreaterThanOrEqual(2);
      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('T050, US3-4: отмена закрывает диалог без запроса; приглашение остаётся active', async () => {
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
      expectHistoryRow(await findRow(NEWER), NEWER, 'ru');
      expect(rows()).toHaveLength(DEFAULT_HISTORY.length);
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
        confirmRevoke(dialog);

        await findAlert(text('ru', key));
        expect(requestsTo(fetchMock, 'DELETE', deletePath(OLDER))).toHaveLength(1);
        // Другая запись не затронута.
        expect(rowOf(NEWER)).toBeDefined();
      },
    );

    // Ревью T045, R-1: перезапрос истории после отзыва не удался — записи не пропадают.
    it.each([
      ['500 INTERNAL_ERROR', () => errorResponse(500, 'INTERNAL_ERROR')],
      [
        'сетевая ошибка',
        (): Response => {
          throw new TypeError('Failed to fetch');
        },
      ],
    ] satisfies [string, FetchHandler][])(
      'T045 R-1, FR-025: перезапрос истории после отзыва завершился ошибкой (%s) — загруженные записи остаются, errors.generic в role="alert"',
      async (_name, failure) => {
        let listCalls = 0;
        const server = makeServer(DEFAULT_HISTORY);
        const listOk = server.handlers[LIST_ROUTE];
        if (!listOk) throw new Error('Нет обработчика E-6');
        const { fetchMock } = renderInvitations({
          handlers: {
            [LIST_ROUTE]: (init, url) => {
              listCalls += 1;
              return listCalls === 1 ? listOk(init, url) : failure();
            },
          },
        });

        const dialog = await openRevokeDialog(OLDER);
        confirmRevoke(dialog);

        await waitFor(() => {
          expect(requestsTo(fetchMock, 'DELETE', deletePath(OLDER))).toHaveLength(1);
        });
        await waitFor(() => {
          expect(requestsTo(fetchMock, 'GET', INVITATIONS_PATH)).toHaveLength(2);
        });
        await findAlert(text('ru', 'errors.generic'));
        await settle();
        const kept = rows();
        expect(kept).toHaveLength(DEFAULT_HISTORY.length);
        DEFAULT_HISTORY.forEach((invitation, index) => {
          const row = kept[index];
          expect(row && hasTime(row, invitation.createdAt), invitation.id).toBe(true);
        });
        expect(screen.queryByText(text('ru', 'invitations.history.empty'))).toBeNull();
        await waitFor(() => {
          expect(queryDialog()).toBeNull();
        });
      },
    );

    it('U-1: отзыв только что созданного приглашения убирает панель с его ссылкой', async () => {
      renderInvitations();
      await createInvitation();

      confirmRevoke(await openRevokeDialog(CREATED_ROW));

      await waitFor(() => {
        expect(queryLink('ru')).toBeNull();
      });
      expectNotInMarkup(FAKE_TOKEN);
      expect(document.activeElement).toBe(await findButton(text('ru', 'invitations.create')));
    });

    it('U-1: созданное приглашение уже отозвано в другом месте (409) — после перезапроса истории панели нет', async () => {
      const { server } = renderInvitations({
        handlers: {
          [`DELETE ${deletePath(CREATED_ROW)}`]: () => {
            server.state.invitations = server.state.invitations.map(
              (item): InvitationHistoryItem =>
                item.id === CREATED.id && item.status === 'active'
                  ? { ...item, status: 'revoked', revokedAt: REVOKED_AT }
                  : item,
            );
            return errorResponse(409, 'INVITATION_NOT_ACTIVE');
          },
        },
      });
      await createInvitation();

      confirmRevoke(await openRevokeDialog(CREATED_ROW));

      await waitFor(() => {
        expect(queryLink('ru')).toBeNull();
      });
      expect(rowOf(CREATED_ROW)?.textContent).toContain(text('ru', STATUS_KEYS.revoked));
    });

    it('U-1: отзыв другого приглашения панель со ссылкой не трогает', async () => {
      renderInvitations();
      const link = await createInvitation();

      confirmRevoke(await openRevokeDialog(OLDER));

      await waitFor(() => {
        expect(rowOf(OLDER)?.textContent).toContain(text('ru', STATUS_KEYS.revoked));
      });
      expect(link.isConnected).toBe(true);
      expect(link.value).toBe(CREATED.url);
    });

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
