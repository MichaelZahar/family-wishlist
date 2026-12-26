import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { ProfileRoute } from '../profiles/ProfileRoute';
import { ARCHIVE_PATH, ARCHIVE_ROUTE, archivedWishlist, archiveResponse } from '../test/archive';
import {
  deferredResponse,
  eventDateText,
  findAlert,
  findButton,
  requestsTo,
  text,
  visibleText,
  writeRequests,
} from '../test/page';
import {
  CHILD,
  CHILDREN_ROUTE,
  childrenHandler,
  expectProfileHeader,
  findProfileLabel,
  MANAGER,
} from '../test/profiles';
import { errorResponse, renderWithProviders, type FetchHandler } from '../test/render';
import { WishlistArchivePage } from './WishlistArchivePage';

// F9 T029 · «Архив» владельца, L-17 `GET /api/wishlists/archive` (specs/011-gift-history/spec.md
// US1.6, US1.10, FR-009, FR-026, FR-047; contracts/api.md, «Страницы web», «Ключи i18n»;
// research.md, R-14). Реализует T031. Данные вымышленные (C14).

const FIRST_ID = '00000000-0000-4000-8000-000000000f01';
const SECOND_ID = '00000000-0000-4000-8000-000000000f02';
const THIRD_ID = '00000000-0000-4000-8000-000000000f03';
const CURSOR = 'b3BhcXVlLWN1cnNvci0x';
const LANGUAGES = ['ru', 'en'] as const;

// Порядок ответа — порядок списка: по дню архива, поздние первыми.
const FIRST = archivedWishlist(FIRST_ID, {
  title: 'На юбилей',
  archive: { eventTitle: 'Юбилей', eventDate: '2027-03-15' },
});
const SECOND = archivedWishlist(SECOND_ID, {
  title: 'На Новый год',
  archive: { eventTitle: 'Праздник зимы', eventDate: '2026-12-31' },
});
const THIRD = archivedWishlist(THIRD_ID, {
  title: 'На выпускной',
  archive: { eventTitle: 'Выпускной', eventDate: '2026-06-25' },
});

function renderArchive(handler: FetchHandler, route = '/wishlists/archive') {
  return renderWithProviders(
    <Routes>
      <Route path="/wishlists/archive" element={<WishlistArchivePage />} />
      <Route path="/profiles/:profileId" element={<ProfileRoute />}>
        <Route path="wishlists/archive" element={<WishlistArchivePage />} />
      </Route>
    </Routes>,
    {
      route,
      me: MANAGER,
      handlers: { [CHILDREN_ROUTE]: childrenHandler(CHILD), [ARCHIVE_ROUTE]: handler },
    },
  );
}

function titles(): (string | undefined)[] {
  return screen
    .queryAllByRole('listitem')
    .map((item) => within(item).queryAllByRole('link')[0]?.textContent.trim());
}

describe('F9 T029 WishlistArchivePage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(LANGUAGES)(
    'F9 T029 US1.10, FR-009, FR-026: название ссылкой, событие и дата наступления по локали; порядок ответа; действий нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderArchive(() => archiveResponse([FIRST, SECOND]));

      const first = await screen.findByRole('link', { name: FIRST.title });
      expect(first.getAttribute('href')).toBe(`/wishlists/${FIRST_ID}`);
      expect(
        screen.getByRole('heading', { level: 1, name: text(language, 'history.archive.title') }),
      ).toBeDefined();
      expect(titles()).toEqual([FIRST.title, SECOND.title]);

      const items = screen.getAllByRole('listitem').map((item) => visibleText(item.textContent));
      expect(items[0]).toContain('Юбилей');
      expect(items[0]).toContain(eventDateText(language, '2027-03-15', false));
      expect(items[1]).toContain('Праздник зимы');
      expect(items[1]).toContain(eventDateText(language, '2026-12-31', false));

      expect(screen.queryByText(text(language, 'history.archive.empty'))).toBeNull();
      expect(screen.queryAllByRole('button')).toEqual([]);
      const requests = requestsTo(fetchMock, 'GET', ARCHIVE_PATH);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url.searchParams.has('cursor')).toBe(false);
      expectProfileHeader(fetchMock, null);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it.each(LANGUAGES)(
    'F9 T029 FR-026, «Страницы web»: архив пуст — history.archive.empty, списка и кнопок нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderArchive(() => archiveResponse([]));

      expect(await screen.findByText(text(language, 'history.archive.empty'))).toBeDefined();
      expect(screen.queryAllByRole('listitem')).toEqual([]);
      expect(screen.queryAllByRole('button')).toEqual([]);
    },
  );

  it.each(LANGUAGES)(
    'F9 T029 FR-026: «Показать ещё» — L-17 с cursor, вишлисты под загруженными; на последней странице кнопки нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const next = deferredResponse();
      const { fetchMock } = renderArchive((_init, url) =>
        url?.searchParams.get('cursor') === CURSOR
          ? next.promise
          : archiveResponse([FIRST, SECOND], CURSOR),
      );

      const more = await findButton(text(language, 'history.archive.loadMore'));
      fireEvent.click(more);
      // Пока страница загружается, повторное нажатие запроса не шлёт.
      await waitFor(() => {
        expect(more.disabled || more.getAttribute('aria-disabled') === 'true').toBe(true);
      });
      fireEvent.click(more);
      next.resolve(archiveResponse([THIRD]));

      await screen.findByRole('link', { name: THIRD.title });
      expect(titles()).toEqual([FIRST.title, SECOND.title, THIRD.title]);
      expect(
        requestsTo(fetchMock, 'GET', ARCHIVE_PATH).map(({ url }) => url.searchParams.get('cursor')),
      ).toEqual([null, CURSOR]);
      expect(screen.queryAllByRole('button')).toEqual([]);
    },
  );

  it('F9 T029 FR-026: ошибка L-17 — сообщение в role="alert", пустого состояния нет', async () => {
    renderArchive(() => errorResponse(500, 'INTERNAL_ERROR'));

    await findAlert(text('ru', 'errors.generic'));
    expect(screen.queryByText(text('ru', 'history.archive.empty'))).toBeNull();
  });

  it('F9 T029 US1.6, FR-026: архив ребёнка — L-17 с X-Profile-Id, ссылки с префиксом, метка профиля', async () => {
    const { fetchMock } = renderArchive(
      () => archiveResponse([FIRST]),
      `/profiles/${CHILD.id}/wishlists/archive`,
    );

    const link = await screen.findByRole('link', { name: FIRST.title });
    expect(link.getAttribute('href')).toBe(`/profiles/${CHILD.id}/wishlists/${FIRST_ID}`);
    expect(requestsTo(fetchMock, 'GET', ARCHIVE_PATH)).toHaveLength(1);
    expectProfileHeader(fetchMock, CHILD.id);
    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
  });
});
