import { sharedWishlistsResponseSchema, type SharedWishlistSummary } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { AppRoutes } from '../App';
import i18n from '../i18n';
import { SHARED_ARCHIVE_PATH, SHARED_ARCHIVE_ROUTE } from '../test/archive';
import { FEED_COUNT_ROUTE, feedCountHandler } from '../test/feed';
import {
  allRequests,
  deferredResponse,
  eventDateText,
  expectBidiIsolated,
  findAlert,
  requestsTo,
  text,
  visibleText,
  writeRequests,
  type Language,
} from '../test/page';
import { CHILD, CHILDREN_ROUTE, childrenHandler, profileHeaderOf } from '../test/profiles';
import { REMINDERS_ROUTE, remindersHandler, settle } from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';

// F9 T044 · «Архив» получателя, `/shared/archive`, SH-4 `GET /api/shared-wishlists/archive`
// (specs/011-gift-history/spec.md US4.1, FR-026, FR-047; contracts/api.md, «Новые роуты», «Страницы
// web», «Ключи i18n»; research.md, R-11, R-14). Страница рендерится через `AppRoutes`: `archive` —
// не `:wishlistId`. Реализует T046. Данные вымышленные (C14).

const LANGUAGES = ['ru', 'en'] as const;
const CURSOR = 'b3BhcXVlLWN1cnNvci0y';

function id(n: number): string {
  return `00000000-0000-4000-8000-0000000004${String(n).padStart(2, '0')}`;
}

function summary(
  n: number,
  title: string,
  ownerDisplayName: string,
  eventTitle: string,
  date: string,
): SharedWishlistSummary {
  return {
    id: id(n),
    title,
    ownerDisplayName,
    // Событие архивного вишлиста — разовое, с датой наступления (R-11).
    event: { title: eventTitle, date, yearly: false },
  };
}

const FIRST = summary(1, 'На юбилей', 'Анна', 'Юбилей', '2027-03-15');
const SECOND = summary(2, 'К празднику', 'Борис', 'Праздник зимы', '2026-12-31');
const THIRD = summary(3, 'На выпускной', 'Анна', 'Выпускной', '2026-06-25');

function list(wishlists: SharedWishlistSummary[], nextCursor: string | null = null): Response {
  return jsonResponse(200, sharedWishlistsResponseSchema.parse({ wishlists, nextCursor }));
}

async function renderArchive(handler: FetchHandler, language: Language = 'ru') {
  await i18n.changeLanguage(language);
  const me = makeMe({ role: 'member' });
  const result = renderWithProviders(<AppRoutes />, {
    route: '/shared/archive',
    me: { ...me, profile: { ...me.profile, language } },
    handlers: {
      [CHILDREN_ROUTE]: childrenHandler(CHILD),
      [REMINDERS_ROUTE]: remindersHandler(),
      [FEED_COUNT_ROUTE]: feedCountHandler(),
      [SHARED_ARCHIVE_ROUTE]: handler,
    },
  });
  await screen.findByRole('heading', { level: 1, name: text(language, 'history.archive.title') });
  return result;
}

function main() {
  return within(screen.getByRole('main'));
}

function items(): HTMLElement[] {
  return main().queryAllByRole('listitem');
}

function titles(): (string | undefined)[] {
  return items().map((item) => within(item).queryAllByRole('link')[0]?.textContent.trim());
}

describe('F9 T044 SharedArchivePage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(LANGUAGES)(
    'F9 T044 US4.1, FR-026, N-UX-04: название ссылкой на /shared/:id, владелец, событие и дата наступления; порядок ответа; действий нет (%s)',
    async (language) => {
      const { fetchMock } = await renderArchive(() => list([FIRST, SECOND]), language);

      const first = await main().findByRole('link', { name: FIRST.title });
      expect(first.getAttribute('href')).toBe(`/shared/${FIRST.id}`);
      expect(titles()).toEqual([FIRST.title, SECOND.title]);

      [FIRST, SECOND].forEach(({ ownerDisplayName, event }, index) => {
        const shown = visibleText(items()[index]?.textContent);
        expect(shown).toContain(
          text(language, 'shared.owner').replace('{{name}}', ownerDisplayName),
        );
        expect(shown).toContain(event?.title);
        expect(shown).toContain(eventDateText(language, event?.date ?? '', false));
        expect(shown).not.toContain(text(language, 'events.yearly'));
      });

      expect(main().queryByText(text(language, 'history.archive.empty'))).toBeNull();
      expect(main().queryAllByRole('button')).toEqual([]);
      expect(writeRequests(fetchMock)).toEqual([]);

      // Один SH-4; SH-1, SH-2 и SH-3 страница не запрашивает.
      const shared = allRequests(fetchMock).filter(({ url }) =>
        url.pathname.startsWith('/api/shared-wishlists'),
      );
      expect(shared.map(({ url }) => url.pathname + url.search)).toEqual([SHARED_ARCHIVE_PATH]);
      expect(profileHeaderOf(shared[0])).toBeNull();
    },
  );

  it.each(LANGUAGES)(
    'F9 T044 FR-026, Edge Cases: архив пуст — history.archive.empty, списка и кнопок нет (%s)',
    async (language) => {
      await renderArchive(() => list([]), language);

      expect(await main().findByText(text(language, 'history.archive.empty'))).toBeDefined();
      expect(items()).toEqual([]);
      expect(main().queryAllByRole('button')).toEqual([]);
    },
  );

  it.each(LANGUAGES)(
    'F9 T044 FR-026: «Показать ещё» — один SH-4 с cursor; повтор вишлиста показан один раз, на последнем месте; дальше кнопки нет (%s)',
    async (language) => {
      const next = deferredResponse();
      const { fetchMock } = await renderArchive(
        (_init, url) =>
          url?.searchParams.get('cursor') === CURSOR ? next.promise : list([FIRST, SECOND], CURSOR),
        language,
      );

      const more = await main().findByRole('button', {
        name: text(language, 'history.archive.loadMore'),
      });
      fireEvent.click(more);
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', SHARED_ARCHIVE_PATH)).toHaveLength(2);
      });
      await settle();
      fireEvent.click(more);
      next.resolve(list([SECOND, THIRD]));

      await main().findByRole('link', { name: THIRD.title });
      expect(titles()).toEqual([FIRST.title, SECOND.title, THIRD.title]);
      expect(
        requestsTo(fetchMock, 'GET', SHARED_ARCHIVE_PATH).map(({ url }) =>
          url.searchParams.get('cursor'),
        ),
      ).toEqual([null, CURSOR]);
      expect(main().queryAllByRole('button')).toEqual([]);
    },
  );

  it('F9 T044 FR-026: ошибка SH-4 — role="alert" под заголовком, пустого состояния нет', async () => {
    await renderArchive(() => errorResponse(500, 'INTERNAL_ERROR'));

    await findAlert(text('ru', 'errors.generic'));
    expect(main().queryByText(text('ru', 'history.archive.empty'))).toBeNull();
  });

  it('F9 T044 S-10 F5: название вишлиста, события и имя владельца с U+202E — в <bdi>', async () => {
    const values = ['\u202EВишлист', '\u202EГалина', '\u202EЮбилей'] as const;
    await renderArchive(() => list([summary(4, ...values, '2027-03-15')]));

    await main().findByText(values[0]);
    for (const value of values) expectBidiIsolated(value, items()[0]);
  });
});
