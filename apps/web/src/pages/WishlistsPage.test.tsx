import { wishlistsResponseSchema, type WishlistsResponse } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { eventDateText, requestsTo, text, visibleText } from '../test/page';
import { jsonResponse, renderWithProviders } from '../test/render';
import { ProfileRoute } from '../profiles/ProfileRoute';
import { archivesOnPrefix, archivesOnText } from '../test/archive';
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
} from '../test/profiles';
import { WishlistsPage } from './WishlistsPage';

// F4 T029 · User Story 1, L-1 `GET /api/wishlists` (FR-002, FR-003, FR-007; contracts/api.md,
// «Страницы web»). Данные вымышленные (C14).

const LIST_ROUTE = 'GET /api/wishlists';
const NEW_WISHLIST = 'страница создания вишлиста';
const WISHLIST_PAGE = 'страница вишлиста';

const FIRST_ID = '00000000-0000-4000-8000-000000000301';
const SECOND_ID = '00000000-0000-4000-8000-000000000302';

const EMPTY: WishlistsResponse = { wishlists: [] };

// Порядок ответа — порядок списка (FR-002): новый — первый.
const LIST: WishlistsResponse = wishlistsResponseSchema.parse({
  wishlists: [
    {
      id: FIRST_ID,
      title: 'На Новый год',
      event: null,
      createdAt: '2026-12-05T10:00:01.000Z',
      isOpen: false,
      archivesOn: null,
      archive: null,
    },
    {
      id: SECOND_ID,
      title: 'На день рождения',
      event: null,
      createdAt: '2026-12-05T10:00:00.000Z',
      isOpen: false,
      archivesOn: null,
      archive: null,
    },
  ],
});

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishlists" element={<WishlistsPage />} />
      <Route path="/wishlists/new" element={<p>{NEW_WISHLIST}</p>} />
      <Route path="/wishlists/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
    </Routes>
  );
}

function renderList(list: WishlistsResponse) {
  return renderWithProviders(<TestRoutes />, {
    route: '/wishlists',
    handlers: { [LIST_ROUTE]: () => jsonResponse(200, list) },
  });
}

describe('WishlistsPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F4 T029 L-1: страница запрашивает GET /api/wishlists', async () => {
    const { fetchMock } = renderList(LIST);

    await screen.findByRole('link', { name: 'На Новый год' });
    expect(requestsTo(fetchMock, 'GET', '/api/wishlists')).toHaveLength(1);
  });

  it.each(['ru', 'en'] as const)(
    'F4 T029 FR-007: пустой список — wishlists.list.empty и действие «Создать вишлист» на /wishlists/new (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderList(EMPTY);

      expect(await screen.findByText(text(language, 'wishlists.list.empty'))).toBeDefined();
      const create = await screen.findByRole('link', {
        name: text(language, 'wishlists.list.create'),
      });
      expect(create.getAttribute('href')).toBe('/wishlists/new');
    },
  );

  it('F4 T029 FR-007: «Создать вишлист» ведёт на страницу создания', async () => {
    renderList(EMPTY);

    fireEvent.click(await screen.findByRole('link', { name: text('ru', 'wishlists.list.create') }));

    expect(await screen.findByText(NEW_WISHLIST)).toBeDefined();
  });

  it('F4 T029 FR-002, FR-003: элемент — название ссылкой на /wishlists/:wishlistId, порядок ответа', async () => {
    renderList(LIST);

    const first = await screen.findByRole('link', { name: 'На Новый год' });
    const second = screen.getByRole('link', { name: 'На день рождения' });
    expect(first.getAttribute('href')).toBe(`/wishlists/${FIRST_ID}`);
    expect(second.getAttribute('href')).toBe(`/wishlists/${SECOND_ID}`);

    const titles = screen
      .getAllByRole('listitem')
      .map((item) => within(item).queryAllByRole('link')[0]?.textContent.trim());
    expect(titles).toEqual(['На Новый год', 'На день рождения']);
    expect(screen.queryByText(text('ru', 'wishlists.list.empty'))).toBeNull();
  });

  it('F4 T029 FR-003: переход по названию открывает вишлист', async () => {
    renderList(LIST);

    fireEvent.click(await screen.findByRole('link', { name: 'На день рождения' }));

    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
  });

  // F4 T065 · User Story 5: элемент списка — событие, название и дата (`EventDate`; FR-003,
  // FR-038; contracts/api.md, «Страницы web»).
  it.each(['ru', 'en'] as const)(
    'F4 T065 AC-8, FR-003, FR-038: у вишлиста с событием — название события и EventDate; без события — нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const [first, second] = LIST.wishlists;
      renderList({
        wishlists: [
          {
            ...first!,
            event: {
              id: '00000000-0000-4000-8000-000000000311',
              type: 'custom',
              title: 'Праздник',
              date: '2027-03-01',
              yearly: false,
              createdAt: '2026-12-05T09:00:00.000Z',
            },
          },
          {
            ...second!,
            event: {
              id: '00000000-0000-4000-8000-000000000312',
              type: 'birthday',
              title: 'День рождения мамы',
              date: '1990-06-15',
              yearly: true,
              createdAt: '2026-12-05T09:00:00.000Z',
            },
          },
          {
            id: '00000000-0000-4000-8000-000000000303',
            title: 'Просто так',
            event: null,
            createdAt: '2026-12-05T09:00:00.000Z',
            isOpen: false,
            archivesOn: null,
            archive: null,
          },
        ],
      });
      await screen.findByRole('link', { name: 'На Новый год' });

      const item = (title: string) =>
        visibleText(screen.getByRole('link', { name: title }).closest('li')?.textContent);

      expect(item('На Новый год')).toContain('Праздник');
      expect(item('На Новый год')).toContain(eventDateText(language, '2027-03-01', false));
      expect(item('На Новый год')).not.toContain(text(language, 'events.yearly'));
      expect(item('На день рождения')).toContain('День рождения мамы');
      expect(item('На день рождения')).toContain(eventDateText(language, '1990-06-15', true));
      expect(item('На день рождения')).toContain(text(language, 'events.yearly'));
      expect(item('Просто так')).not.toContain(text(language, 'events.yearly'));
    },
  );

  // F5 T022 · User Story 1, пометка «Открыт» (FR-007; R-10; contracts/api.md, «Страницы web»:
  // `/wishlists` — «+ пометка «Открыт» у вишлиста с `isOpen`»).
  it.each(['ru', 'en'] as const)(
    'F5 T022 AC-1, FR-007: isOpen: true — пометка wishlists.list.open в элементе; isOpen: false — без пометки (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const [first, second] = LIST.wishlists;
      renderList({
        wishlists: [
          { ...first!, isOpen: true },
          { ...second!, isOpen: false },
        ],
      });
      await screen.findByRole('link', { name: 'На Новый год' });

      const item = (title: string) =>
        visibleText(screen.getByRole('link', { name: title }).closest('li')?.textContent);
      const mark = text(language, 'wishlists.list.open');

      expect(item('На Новый год')).toContain(mark);
      expect(item('На день рождения')).not.toContain(mark);
      expect(screen.getAllByText(mark)).toHaveLength(1);
    },
  );
});

// F8 T041 · список вишлистов выбранного профиля (specs/007-child-profiles/research.md, R-11;
// contracts/api.md, «Страницы web»; spec.md FR-009, FR-013, FR-041; US4). Под `/profiles/:profileId`
// (`ProfileRoute`) L-1 несёт `X-Profile-Id`, ссылки сохраняют префикс; метка — с именем ребёнка.
// Свой профиль — как F4. Данные вымышленные (C14).
describe('F8 T041 WishlistsPage: выбранный профиль', () => {
  const CHILD_BASE = `/profiles/${CHILD.id}`;

  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/wishlists" element={<WishlistsPage />} />
          <Route path="/wishlists/new" element={<p>{NEW_WISHLIST}</p>} />
          <Route path="/wishlists/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="wishlists" element={<WishlistsPage />} />
            <Route path="wishlists/new" element={<p>{NEW_WISHLIST}</p>} />
            <Route path="wishlists/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileList(route: string, children = [CHILD]) {
    return renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(...children),
        [LIST_ROUTE]: () => jsonResponse(200, LIST),
      },
    });
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T041 FR-013, R-11: вишлисты ребёнка — L-1 с X-Profile-Id ребёнка', async () => {
    const { fetchMock } = renderProfileList(`${CHILD_BASE}/wishlists`);

    expect(await screen.findByRole('link', { name: 'На Новый год' })).toBeDefined();
    expect(requestsTo(fetchMock, 'GET', '/api/wishlists')).toHaveLength(1);
    expectProfileHeader(fetchMock, CHILD.id);
  });

  it('F8 T041 FR-041: «Создать вишлист» и вишлисты ребёнка — ссылки с префиксом /profiles/<ребёнок>', async () => {
    renderProfileList(`${CHILD_BASE}/wishlists`);

    const create = await screen.findByRole('link', { name: text('ru', 'wishlists.list.create') });
    expect(create.getAttribute('href')).toBe(`${CHILD_BASE}/wishlists/new`);
    const first = await screen.findByRole('link', { name: 'На Новый год' });
    expect(first.getAttribute('href')).toBe(`${CHILD_BASE}/wishlists/${FIRST_ID}`);

    fireEvent.click(first);
    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`${CHILD_BASE}/wishlists/${FIRST_ID}`);
  });

  it('F8 T041 FR-041: «Создать вишлист» со страницы ребёнка открывает /profiles/<ребёнок>/wishlists/new', async () => {
    renderProfileList(`${CHILD_BASE}/wishlists`);

    fireEvent.click(await screen.findByRole('link', { name: text('ru', 'wishlists.list.create') }));

    expect(await screen.findByText(NEW_WISHLIST)).toBeDefined();
    expect(currentPath()).toBe(`${CHILD_BASE}/wishlists/new`);
  });

  it('F8 T041 FR-009: в вишлистах ребёнка — метка «Профиль: <имя ребёнка>»', async () => {
    renderProfileList(`${CHILD_BASE}/wishlists`);

    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
  });

  it('F8 T041 FR-011, FR-009: свои вишлисты управляющего — L-1 без X-Profile-Id, ссылки без префикса, метка с его именем', async () => {
    const { fetchMock } = renderProfileList('/wishlists');

    const first = await screen.findByRole('link', { name: 'На Новый год' });
    expect(first.getAttribute('href')).toBe(`/wishlists/${FIRST_ID}`);
    expect(
      screen.getByRole('link', { name: text('ru', 'wishlists.list.create') }).getAttribute('href'),
    ).toBe('/wishlists/new');
    expectProfileHeader(fetchMock, null);
    await findProfileLabel(text('ru', 'profiles.label'), MANAGER.profile.displayName);
  });

  it('F8 T041 FR-009, I1: без управляемых детей метки нет, как в F4', async () => {
    const { fetchMock } = renderProfileList('/wishlists', []);

    await screen.findByRole('link', { name: 'На Новый год' });
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/family/children').length).toBeGreaterThan(0);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectNoProfileLabel(text('ru', 'profiles.label'));
  });
});

// F9 T029 · день архива и ссылка «Архив» (specs/011-gift-history/spec.md US1.1, FR-006, FR-026;
// contracts/api.md, «Страницы web»; research.md, «Сверка с `main`»: ссылка — вне списка, день
// архива — текст). Данные вымышленные (C14).
describe('F9 T029 WishlistsPage: день архива и «Архив»', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function renderAt(route: string, list: WishlistsResponse) {
    return renderWithProviders(
      <Routes>
        <Route path="/wishlists" element={<WishlistsPage />} />
        <Route path="/profiles/:profileId" element={<ProfileRoute />}>
          <Route path="wishlists" element={<WishlistsPage />} />
        </Route>
      </Routes>,
      {
        route,
        me: MANAGER,
        handlers: {
          [CHILDREN_ROUTE]: childrenHandler(CHILD),
          [LIST_ROUTE]: () => jsonResponse(200, list),
        },
      },
    );
  }

  it.each(['ru', 'en'] as const)(
    'F9 T029 US1.1, FR-006, N-UX-05: archivesOn — «Уйдёт в архив <дата>» текстом в своём элементе; archivesOn: null — строки нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const [first, second] = LIST.wishlists;
      renderList({ wishlists: [{ ...first!, archivesOn: '2027-03-22' }, second!] });
      await screen.findByRole('link', { name: 'На Новый год' });

      const [withDay, withoutDay] = screen.getAllByRole('listitem');
      expect(visibleText(withDay?.textContent)).toContain(archivesOnText(language, '2027-03-22'));
      expect(within(withDay!).getAllByRole('link')).toHaveLength(1);
      expect(within(withDay!).queryAllByRole('button')).toEqual([]);
      expect(withoutDay?.textContent).not.toContain(archivesOnPrefix(language));
    },
  );

  it.each([
    ['ru', 'список', LIST],
    ['en', 'список', LIST],
    ['ru', 'пустой список', EMPTY],
  ] as const)(
    'F9 T029 FR-026: ссылка history.archive.link на /wishlists/archive, вне listitem (%s, %s)',
    async (language, _state, list) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderAt('/wishlists', list);

      const archive = await screen.findByRole('link', {
        name: text(language, 'history.archive.link'),
      });
      expect(archive.getAttribute('href')).toBe('/wishlists/archive');
      await waitFor(() => {
        expect(screen.queryAllByRole('listitem')).toHaveLength(list.wishlists.length);
      });
      expect(archive.closest('li')).toBeNull();
      // Архив — отдельная страница: список L-17 не запрашивает (R-14).
      expect(requestsTo(fetchMock, 'GET', '/api/wishlists/archive')).toEqual([]);
    },
  );

  it('F9 T029 FR-026: у ребёнка «Архив» ведёт на /profiles/<ребёнок>/wishlists/archive', async () => {
    renderAt(`/profiles/${CHILD.id}/wishlists`, LIST);

    const archive = await screen.findByRole('link', { name: text('ru', 'history.archive.link') });
    expect(archive.getAttribute('href')).toBe(`/profiles/${CHILD.id}/wishlists/archive`);
  });
});
