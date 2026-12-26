import { eventsResponseSchema, type EventsResponse } from '@family-wishlist/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { eventsQueryKey, wishlistsQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import {
  eventDateText,
  expectNoBody,
  findAlert,
  findDialog,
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
  renderWithProviders,
  type FetchHandlers,
} from '../test/render';
import { ProfileRoute } from '../profiles/ProfileRoute';
import { LocationProbe } from '../test/location';
import {
  CHILD,
  CHILDREN_ROUTE,
  childrenHandler,
  currentPath,
  expectNoProfileLabel,
  expectProfileHeader,
  findProfileLabel,
  MANAGER,
  profileHeaderOf,
} from '../test/profiles';
import { EventsPage } from './EventsPage';

// F4 T064 · User Story 5, EV-1 `GET /api/events`, EV-5 `DELETE /api/events/:eventId` (FR-028,
// FR-037, FR-038; R-18, R-19; contracts/api.md, «Страницы web»: `/events`, «Удаление … события —
// ConfirmDialog; отмена не отправляет запрос»). Действия элемента — ключи сверх таблицы контракта:
// `events.list.edit` (ссылка на `/events/:eventId/edit`), `events.list.delete` (кнопка).
// Данные вымышленные (C14).

const BIRTHDAY_ID = '00000000-0000-4000-8000-000000000801';
const GRADUATION_ID = '00000000-0000-4000-8000-000000000802';
const CREATE_PAGE = 'страница создания события';
const EDIT_PAGE = 'страница изменения события';

const EMPTY: EventsResponse = { events: [] };

// Порядок ответа — порядок списка: новые первыми.
const LIST: EventsResponse = eventsResponseSchema.parse({
  events: [
    {
      id: BIRTHDAY_ID,
      type: 'birthday',
      title: 'День рождения мамы',
      date: '1990-06-15',
      yearly: true,
      createdAt: '2026-12-05T10:00:01.000Z',
    },
    {
      id: GRADUATION_ID,
      type: 'custom',
      title: 'Выпускной',
      date: '2027-03-01',
      yearly: false,
      createdAt: '2026-12-05T10:00:00.000Z',
    },
  ],
});

function TestRoutes() {
  return (
    <Routes>
      <Route path="/events" element={<EventsPage />} />
      <Route path="/events/new" element={<p>{CREATE_PAGE}</p>} />
      <Route path="/events/:eventId/edit" element={<p>{EDIT_PAGE}</p>} />
    </Routes>
  );
}

function renderEvents(list: EventsResponse, handlers: FetchHandlers = {}) {
  return renderWithProviders(<TestRoutes />, {
    route: '/events',
    handlers: { 'GET /api/events': () => jsonResponse(200, list), ...handlers },
  });
}

function itemOf(title: string): HTMLElement {
  const element = screen.getByText(title);
  const item = element.closest('li');
  expect(item, `событие «${title}» не в listitem`).not.toBeNull();
  return item as HTMLElement;
}

// Ключ запроса покрыт инвалидацией: префикс ключа вызова совпадает, `exact` не задан.
function invalidates(spy: MockInstance<QueryClient['invalidateQueries']>, key: QueryKey): boolean {
  return spy.mock.calls.some(([filters]) => {
    const options: { queryKey?: QueryKey; exact?: boolean } = filters ?? {};
    const prefix = options.queryKey ?? [];
    if (options.exact && prefix.length !== key.length) return false;
    return prefix.every((part, index) => JSON.stringify(part) === JSON.stringify(key[index]));
  });
}

describe('EventsPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F4 T064 FR-028: заголовок events.list.title; страница запрашивает GET /api/events (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderEvents(LIST);

      expect(
        await screen.findByRole('heading', { level: 1, name: text(language, 'events.list.title') }),
      ).toBeDefined();
      await screen.findByText('Выпускной');
      expect(requestsTo(fetchMock, 'GET', '/api/events')).toHaveLength(1);
    },
  );

  it.each(['ru', 'en'] as const)(
    'F4 T064: пустой список — events.list.empty и «Создать событие» на /events/new (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderEvents(EMPTY);

      expect(await screen.findByText(text(language, 'events.list.empty'))).toBeDefined();
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      const create = await screen.findByRole('link', {
        name: text(language, 'events.list.create'),
      });
      expect(create.getAttribute('href')).toBe('/events/new');
      fireEvent.click(create);
      expect(await screen.findByText(CREATE_PAGE)).toBeDefined();
    },
  );

  it('F4 T064: «Создать событие» есть и в непустом списке; пустого состояния нет', async () => {
    renderEvents(LIST);

    await screen.findByText('Выпускной');
    expect(
      screen.getByRole('link', { name: text('ru', 'events.list.create') }).getAttribute('href'),
    ).toBe('/events/new');
    expect(screen.queryByText(text('ru', 'events.list.empty'))).toBeNull();
  });

  it.each(['ru', 'en'] as const)(
    'F4 T064 FR-038: элемент — тип, название, EventDate, «Изменить», «Удалить»; порядок ответа (%s)',
    async (language: Language) => {
      await i18n.changeLanguage(language);
      renderEvents(LIST);
      await screen.findByText('Выпускной');

      const items = screen.getAllByRole('listitem');
      expect(items).toHaveLength(2);
      expect(items[0]?.textContent).toContain('День рождения мамы');
      expect(items[1]?.textContent).toContain('Выпускной');

      const birthday = visibleText(itemOf('День рождения мамы').textContent);
      expect(birthday).toContain(text(language, 'events.types.birthday'));
      expect(birthday).toContain(eventDateText(language, '1990-06-15', true));
      expect(birthday).toContain(text(language, 'events.yearly'));

      const graduation = visibleText(itemOf('Выпускной').textContent);
      expect(graduation).toContain(text(language, 'events.types.custom'));
      expect(graduation).toContain(eventDateText(language, '2027-03-01', false));
      expect(graduation).not.toContain(text(language, 'events.yearly'));

      for (const [title, id] of [
        ['День рождения мамы', BIRTHDAY_ID],
        ['Выпускной', GRADUATION_ID],
      ] as const) {
        const item = itemOf(title);
        const edit = within(item).getByRole('link', { name: text(language, 'events.list.edit') });
        expect(edit.getAttribute('href')).toBe(`/events/${id}/edit`);
        expect(
          within(item).getByRole('button', { name: text(language, 'events.list.delete') }),
        ).toBeDefined();
      }
    },
  );

  it('F4 T064 FR-028: «Изменить» ведёт на /events/:eventId/edit', async () => {
    renderEvents(LIST);
    await screen.findByText('Выпускной');

    fireEvent.click(
      within(itemOf('Выпускной')).getByRole('link', { name: text('ru', 'events.list.edit') }),
    );

    expect(await screen.findByText(EDIT_PAGE)).toBeDefined();
  });

  it('F4 T064: ошибка EV-1 — сообщение по коду в role="alert"', async () => {
    renderWithProviders(<TestRoutes />, {
      route: '/events',
      handlers: { 'GET /api/events': () => errorResponse(500, 'INTERNAL_ERROR') },
    });

    await findAlert(text('ru', 'errors.generic'));
  });

  describe('удаление (FR-037, ✅ Q-34)', () => {
    const DELETE_PATH = `/api/events/${GRADUATION_ID}`;

    function renderDeletable() {
      const result = renderEvents(LIST, {
        [`DELETE ${DELETE_PATH}`]: () => new Response(null, { status: 204 }),
      });
      result.queryClient.setQueryData(wishlistsQueryKey(undefined), { wishlists: [] });
      return result;
    }

    async function openDeleteDialog() {
      await screen.findByText('Выпускной');
      const trigger = within(itemOf('Выпускной')).getByRole('button', {
        name: text('ru', 'events.list.delete'),
      });
      trigger.focus();
      fireEvent.click(trigger);
      const dialog = await findDialog(text('ru', 'events.delete.confirmTitle'));
      return { trigger, dialog };
    }

    it('F4 T064: «Удалить» открывает ConfirmDialog с events.delete.confirmText; запроса DELETE нет', async () => {
      const { fetchMock } = renderDeletable();
      const { dialog } = await openDeleteDialog();

      expect(within(dialog).getByText(text('ru', 'events.delete.confirmText'))).toBeDefined();
      expect(
        within(dialog).getByRole('button', { name: text('ru', 'events.delete.confirm') }),
      ).toBeDefined();
      expect(
        within(dialog).getByRole('button', { name: text('ru', 'events.delete.cancel') }),
      ).toBeDefined();
      expect(writeRequests(fetchMock)).toEqual([]);
    });

    // F9 T044: абзацы — точный список, тексты — литералы: ни ключ, ни диалог нельзя дополнить словами
    // о бронях незаметно (specs/011-gift-history/spec.md US3.3, FR-022, N-PRV-02).
    it.each([
      ['ru', 'Событие будет удалено. Вишлисты останутся, но без события.'],
      ['en', 'The event will be deleted. Its wishlists stay, without an event.'],
    ] as const)(
      'F9 T044 US3.3, FR-022: подтверждение удаления — ровно прежний абзац, о бронях ни слова (%s)',
      async (language, paragraph) => {
        await i18n.changeLanguage(language);
        renderDeletable();
        await screen.findByText('Выпускной');
        fireEvent.click(
          within(itemOf('Выпускной')).getByRole('button', {
            name: text(language, 'events.list.delete'),
          }),
        );

        const dialog = await findDialog(text(language, 'events.delete.confirmTitle'));

        expect(Array.from(dialog.querySelectorAll('p')).map((item) => item.textContent)).toEqual([
          paragraph,
        ]);
        // Вне абзаца — только заголовок и две кнопки.
        expect(dialog.textContent).toBe(
          [
            text(language, 'events.delete.confirmTitle'),
            paragraph,
            text(language, 'events.delete.cancel'),
            text(language, 'events.delete.confirm'),
          ].join(''),
        );
      },
    );

    it('F4 T064 SC-011: «Отмена» закрывает диалог без запроса, фокус возвращается на «Удалить»', async () => {
      const { fetchMock } = renderDeletable();
      const { trigger, dialog } = await openDeleteDialog();

      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'events.delete.cancel') }),
      );

      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(document.activeElement).toBe(trigger);
      expect(screen.getByText('Выпускной')).toBeDefined();
    });

    it("F4 T064 AC-11, R-19: подтверждение отправляет DELETE /api/events/:id без тела и инвалидирует ['events'] и ['wishlists']", async () => {
      const { fetchMock, queryClient } = renderDeletable();
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      const { dialog } = await openDeleteDialog();

      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'events.delete.confirm') }),
      );

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'DELETE', DELETE_PATH)).toHaveLength(1);
      });
      expectNoBody(requestsTo(fetchMock, 'DELETE', DELETE_PATH)[0]);
      expect(writeRequests(fetchMock)).toEqual([`DELETE ${DELETE_PATH}`]);
      await waitFor(() => {
        expect(invalidates(invalidate, eventsQueryKey(undefined))).toBe(true);
        expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(true);
      });
      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
    });
  });
});

// F8 T041 · события выбранного профиля (specs/007-child-profiles/research.md, R-11; contracts/api.md,
// «Страницы web»; spec.md FR-009, FR-013, FR-041; US4 сценарии 1, 4). Под `/profiles/:profileId`
// (`ProfileRoute`) EV-1 и EV-5 несут `X-Profile-Id`, ссылки сохраняют префикс, удаление
// инвалидирует данные ребёнка; метка — с именем ребёнка. Свой профиль — как F4.
// Данные вымышленные (C14).
describe('F8 T041 EventsPage: выбранный профиль', () => {
  const CHILD_BASE = `/profiles/${CHILD.id}`;
  const DELETE_PATH = `/api/events/${GRADUATION_ID}`;

  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/events" element={<EventsPage />} />
          <Route path="/events/new" element={<p>{CREATE_PAGE}</p>} />
          <Route path="/events/:eventId/edit" element={<p>{EDIT_PAGE}</p>} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="events" element={<EventsPage />} />
            <Route path="events/new" element={<p>{CREATE_PAGE}</p>} />
            <Route path="events/:eventId/edit" element={<p>{EDIT_PAGE}</p>} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileEvents(route: string, children = [CHILD]) {
    const result = renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(...children),
        'GET /api/events': () => jsonResponse(200, LIST),
        [`DELETE ${DELETE_PATH}`]: () => new Response(null, { status: 204 }),
      },
    });
    result.queryClient.setQueryData(wishlistsQueryKey(undefined), { wishlists: [] });
    result.queryClient.setQueryData(wishlistsQueryKey(CHILD.id), { wishlists: [] });
    return result;
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T041 FR-013, R-11: события ребёнка — EV-1 с X-Profile-Id ребёнка', async () => {
    const { fetchMock } = renderProfileEvents(`${CHILD_BASE}/events`);

    expect(await screen.findByText('Выпускной')).toBeDefined();
    expectProfileHeader(fetchMock, CHILD.id);
  });

  it('F8 T041 FR-041: «Создать событие» и «Изменить» на странице ребёнка — ссылки с префиксом /profiles/<ребёнок>', async () => {
    renderProfileEvents(`${CHILD_BASE}/events`);

    const create = await screen.findByRole('link', { name: text('ru', 'events.list.create') });
    expect(create.getAttribute('href')).toBe(`${CHILD_BASE}/events/new`);
    await screen.findByText('Выпускной');
    const edit = within(itemOf('Выпускной')).getByRole('link', {
      name: text('ru', 'events.list.edit'),
    });
    expect(edit.getAttribute('href')).toBe(`${CHILD_BASE}/events/${GRADUATION_ID}/edit`);

    fireEvent.click(edit);
    expect(await screen.findByText(EDIT_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`${CHILD_BASE}/events/${GRADUATION_ID}/edit`);
  });

  it('F8 T041 FR-013, US4-4: удаление события ребёнка — EV-5 с X-Profile-Id; инвалидированы события и вишлисты ребёнка, свои — нет', async () => {
    const { fetchMock, queryClient } = renderProfileEvents(`${CHILD_BASE}/events`);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await screen.findByText('Выпускной');

    fireEvent.click(
      within(itemOf('Выпускной')).getByRole('button', { name: text('ru', 'events.list.delete') }),
    );
    const dialog = await findDialog(text('ru', 'events.delete.confirmTitle'));
    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'events.delete.confirm') }),
    );

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'DELETE', DELETE_PATH)).toHaveLength(1);
    });
    expect(profileHeaderOf(requestsTo(fetchMock, 'DELETE', DELETE_PATH)[0])).toBe(CHILD.id);
    await waitFor(() => {
      expect(invalidates(invalidate, eventsQueryKey(CHILD.id))).toBe(true);
    });
    expect(invalidates(invalidate, wishlistsQueryKey(CHILD.id))).toBe(true);
    expect(invalidates(invalidate, eventsQueryKey(undefined))).toBe(false);
    expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(false);
    expect(currentPath()).toBe(`${CHILD_BASE}/events`);
  });

  it('F8 T041 FR-009: в событиях ребёнка — метка «Профиль: <имя ребёнка>»', async () => {
    renderProfileEvents(`${CHILD_BASE}/events`);

    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
  });

  it('F8 T041 FR-011, FR-009: свои события управляющего — EV-1 без X-Profile-Id, ссылки без префикса, метка с его именем', async () => {
    const { fetchMock } = renderProfileEvents('/events');

    const create = await screen.findByRole('link', { name: text('ru', 'events.list.create') });
    expect(create.getAttribute('href')).toBe('/events/new');
    await screen.findByText('Выпускной');
    expect(
      within(itemOf('Выпускной'))
        .getByRole('link', { name: text('ru', 'events.list.edit') })
        .getAttribute('href'),
    ).toBe(`/events/${GRADUATION_ID}/edit`);
    expectProfileHeader(fetchMock, null);
    await findProfileLabel(text('ru', 'profiles.label'), MANAGER.profile.displayName);
  });

  it('F8 T041 FR-009, I1: без управляемых детей метки нет, как в F4', async () => {
    const { fetchMock } = renderProfileEvents('/events', []);

    await screen.findByText('Выпускной');
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/family/children').length).toBeGreaterThan(0);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectNoProfileLabel(text('ru', 'profiles.label'));
  });
});
