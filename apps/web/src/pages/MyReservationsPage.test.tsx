import { myReservationsResponseSchema, type MyReservation } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { availableView, closedView, dateTimeText } from '../test/guest-reservations';
import {
  deferredResponse,
  expectBidiIsolated,
  findDialog,
  queryDialog,
  requestsTo,
  respondInOrder,
  text,
  visibleText,
  writeRequests,
  type Language,
} from '../test/page';
import { profileHeaderOf } from '../test/profiles';
import { settle } from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandlers,
} from '../test/render';
import { cancelRoute, noContentResponse, RESERVE_PATH } from '../test/reservations';
import { MyReservationsPage } from './MyReservationsPage';

// F6 T063 · «Мои брони», `/reservations`, RS-2 и RS-3 (specs/010-reservations/spec.md US4.1–US4.4,
// US4.6–US4.9, FR-007, FR-038…FR-044, FR-052; contracts/api.md, RS-2, «Страницы web», «Итог действия
// и фокус»; research.md, R-11, R-12, S-8; N-UX-05). Элемент брони —
// `components/ReservationItem.test.tsx`. Реализует T065: `<MyReservationsPage />`, ключ RS-2 —
// `['reservations']`. Данные вымышленные (C14).

const LANGUAGES = ['ru', 'en'] as const;
const LIST_ROUTE = `GET ${RESERVE_PATH}`;

function id(n: number): string {
  return `00000000-0000-4000-8000-0000000003${String(n).padStart(2, '0')}`;
}

const KETTLE: MyReservation = { ...availableView(), id: id(1) };
const LAMP: MyReservation = { ...availableView({ title: 'Лампа', changed: true }), id: id(2) };
const HIDDEN: MyReservation = { ...closedView('unavailable', 'Плед'), id: id(3) };
const DELETED: MyReservation = { ...closedView('deleted', 'Ваза'), id: id(4) };

function list(reservations: MyReservation[], nextCursor: string | null = null): Response {
  return jsonResponse(200, myReservationsResponseSchema.parse({ reservations, nextCursor }));
}

type Answer = Response | Promise<Response>;

// `answers` — ответы RS-2 по порядку.
function renderPage(answers: (() => Answer)[], handlers: FetchHandlers = {}) {
  const result = renderWithProviders(<MyReservationsPage />, {
    route: '/reservations',
    handlers: { [LIST_ROUTE]: respondInOrder(...answers), ...handlers },
  });
  return { ...result, listRequests: () => requestsTo(result.fetchMock, 'GET', RESERVE_PATH) };
}

function cancelLabel(title: string, language: Language = 'ru'): string {
  return text(language, 'reservations.cancelLabel').replace('{{title}}', title);
}

function item(title: string): HTMLElement {
  const found = screen
    .getAllByRole('listitem')
    .find((element) => within(element).queryByText(title) !== null);
  if (!found) throw new Error(`Нет брони «${title}»`);
  return found;
}

function titles(all: MyReservation[]): string[] {
  return screen
    .queryAllByRole('listitem')
    .map((element) => all.find(({ title }) => within(element).queryByText(title))?.title ?? '');
}

function status(): string {
  return screen.getByRole('status').textContent;
}

function heading(): HTMLElement {
  return screen.getByRole('heading', { level: 1 });
}

async function openDialog(title: string, language: Language = 'ru'): Promise<HTMLElement> {
  const button = await screen.findByRole('button', { name: cancelLabel(title, language) });
  button.focus();
  fireEvent.click(button);
  return findDialog(text(language, 'reservations.confirm.title'));
}

function confirm(dialog: HTMLElement, language: Language = 'ru'): void {
  const submit = within(dialog).getByRole('button', {
    name: text(language, 'reservations.confirm.submit'),
  });
  submit.focus();
  fireEvent.click(submit);
}

async function expectFocusOn(find: () => HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(document.activeElement).toBe(find());
  });
  await settle();
  expect(document.activeElement).toBe(find());
}

describe('F6 T063 MyReservationsPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(LANGUAGES)(
    'F6 T063 AC-1, US4.1, FR-038, N-UX-05: h1, поля брони, дата по языку интерфейса, «Отменить: {название}» (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock, listRequests, queryClient } = renderPage([() => list([KETTLE])]);

      await screen.findByText('Чайник');
      expect(heading().textContent).toBe(text(language, 'reservations.my.title'));
      const shown = visibleText(item('Чайник').textContent);
      expect(shown).toContain(text(language, 'shared.owner').replace('{{name}}', 'Галина'));
      expect(shown).toContain('Посудная лавка');
      expect(shown).toContain(
        visibleText(
          new Intl.NumberFormat(language, { style: 'currency', currency: 'RUB' }).format(1234.5),
        ),
      );
      expect(shown).toContain(
        text(language, 'reservations.reservedAt').replace(
          '{{date}}',
          dateTimeText(language, KETTLE.reservedAt),
        ),
      );
      expect(screen.getByRole('link').getAttribute('href')).toBe(
        'https://shop.example.test/item/7',
      );
      const buttons = screen.getAllByRole('button');
      expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
        cancelLabel('Чайник', language),
      ]);
      expect(buttons[0]?.textContent).toBe(text(language, 'reservations.cancel'));
      expect(status()).toBe('');

      expect(listRequests()).toHaveLength(1);
      expect(listRequests()[0]?.url.search).toBe('');
      // US4.9, FR-039: выбранный профиль не отправляется.
      expect(profileHeaderOf(listRequests()[0])).toBeNull();
      expect(queryClient.getQueryCache().find({ queryKey: ['reservations'] })).toBeDefined();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F6 T063 US4.2–US4.4, US4.6, FR-040…FR-044: порядок ответа, пометка по status, отмена у каждой, картинок нет', async () => {
    const all = [KETTLE, LAMP, HIDDEN, DELETED];
    renderPage([() => list(all)]);
    await screen.findByText('Чайник');

    expect(titles(all)).toEqual(['Чайник', 'Лампа', 'Плед', 'Ваза']);
    const marks = all.map(({ title }) =>
      ['changed', 'unavailable', 'deleted'].filter((mark) =>
        within(item(title)).queryByText(text('ru', `reservations.mark.${mark}`)),
      ),
    );
    expect(marks).toEqual([[], ['changed'], ['unavailable'], ['deleted']]);
    expect(
      screen.getAllByRole('button').map((button) => button.getAttribute('aria-label')),
    ).toEqual(all.map(({ title }) => cancelLabel(title)));
    expect(document.querySelector('img')).toBeNull();
  });

  it('F6 T063 S-8: название и имя владельца с U+202E — в <bdi>, в диалоге — тоже', async () => {
    const title = '\u202EЧайник';
    const ownerDisplayName = '\u202EГалина';
    renderPage([() => list([{ ...KETTLE, title, ownerDisplayName }])]);
    await screen.findByText(title);

    expectBidiIsolated(title);
    expectBidiIsolated(ownerDisplayName);
    const dialog = await openDialog(title);
    expect(within(dialog).getByText(title).tagName).toBe('BDI');
  });

  it.each(LANGUAGES)(
    'F6 T063 Edge Cases: броней нет — reservations.my.empty, кнопок нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderPage([() => list([])]);

      expect(await screen.findByText(text(language, 'reservations.my.empty'))).toBeDefined();
      expect(screen.queryAllByRole('listitem')).toEqual([]);
      expect(screen.queryAllByRole('button')).toEqual([]);
      expect(heading().textContent).toBe(text(language, 'reservations.my.title'));
    },
  );

  it('F6 T063 FR-039: ошибка RS-2 — role="alert" под заголовком, не «броней нет»', async () => {
    renderPage([() => errorResponse(500, 'INTERNAL_ERROR')]);

    expect(await screen.findByRole('alert')).toBeDefined();
    expect(heading()).toBeDefined();
    expect(screen.queryByText(text('ru', 'reservations.my.empty'))).toBeNull();
  });

  it.each(LANGUAGES)(
    'F6 T063 FR-039: nextCursor — «Показать ещё»; нажатие — RS-2 с cursor, брони добавлены под загруженными; дальше кнопки нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const next = deferredResponse();
      const { listRequests } = renderPage([
        () => list([KETTLE, LAMP], 'rs2-cursor-1'),
        () => next.promise,
      ]);
      const more = await screen.findByRole('button', {
        name: text(language, 'reservations.my.loadMore'),
      });

      fireEvent.click(more);
      await waitFor(() => {
        expect(listRequests()).toHaveLength(2);
      });
      await settle();
      fireEvent.click(more);
      next.resolve(list([HIDDEN, DELETED]));

      await screen.findByText('Ваза');
      expect(titles([KETTLE, LAMP, HIDDEN, DELETED])).toEqual(['Чайник', 'Лампа', 'Плед', 'Ваза']);
      expect(listRequests()).toHaveLength(2);
      expect([...(listRequests()[1]?.url.searchParams.entries() ?? [])]).toEqual([
        ['cursor', 'rs2-cursor-1'],
      ]);
      expect(
        screen.queryByRole('button', { name: text(language, 'reservations.my.loadMore') }),
      ).toBeNull();
    },
  );

  describe('отмена (RS-3)', () => {
    it.each(LANGUAGES)(
      'F6 T063 AC-17, US4.7, FR-007, FR-043, FR-052: подтверждение → один RS-3; брони нет, reservations.cancelled в role="status", фокус на h1 (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock, listRequests } = renderPage(
          [() => list([HIDDEN, KETTLE]), () => list([KETTLE])],
          { [cancelRoute(HIDDEN.id)]: noContentResponse },
        );

        const dialog = await openDialog('Плед', language);
        // Название — в теле диалога, не в заголовке (S-8); запроса до подтверждения нет.
        expect(within(dialog).getByRole('heading').textContent).toBe(
          text(language, 'reservations.confirm.title'),
        );
        expect(within(dialog).getByText('Плед')).toBeDefined();
        expect(dialog.textContent).toContain(text(language, 'reservations.confirm.text'));
        expect(writeRequests(fetchMock)).toEqual([]);
        confirm(dialog, language);

        await expectFocusOn(heading);
        expect(heading().getAttribute('tabindex')).toBe('-1');
        expect(queryDialog()).toBeNull();
        expect(titles([HIDDEN, KETTLE])).toEqual(['Чайник']);
        expect(status()).toBe(text(language, 'reservations.cancelled'));
        expect(writeRequests(fetchMock)).toEqual([cancelRoute(HIDDEN.id)]);
        expect(listRequests()).toHaveLength(2);
      },
    );

    it('F6 T063 FR-052: отменена последняя — reservations.my.empty, итог и фокус на h1 остаются', async () => {
      renderPage([() => list([KETTLE]), () => list([])], {
        [cancelRoute(KETTLE.id)]: noContentResponse,
      });

      confirm(await openDialog('Чайник'));

      expect(await screen.findByText(text('ru', 'reservations.my.empty'))).toBeDefined();
      await expectFocusOn(heading);
      expect(status()).toBe(text('ru', 'reservations.cancelled'));
    });

    it('F6 T063 «Итог действия и фокус»: 404 — без ошибки и без reservations.cancelled; список перечитан, фокус на h1', async () => {
      const { listRequests } = renderPage([() => list([KETTLE, LAMP]), () => list([LAMP])], {
        [cancelRoute(KETTLE.id)]: () => errorResponse(404, 'NOT_FOUND'),
      });

      confirm(await openDialog('Чайник'));

      await expectFocusOn(heading);
      expect(titles([KETTLE, LAMP])).toEqual(['Лампа']);
      expect(listRequests()).toHaveLength(2);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(status()).toBe('');
    });

    it('F6 T063 FR-007: «Не отменять» — запроса нет, бронь остаётся, фокус на «Отменить»', async () => {
      const { fetchMock } = renderPage([() => list([KETTLE])]);
      const dialog = await openDialog('Чайник');

      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'reservations.confirm.back') }),
      );

      await expectFocusOn(() => screen.getByRole('button', { name: cancelLabel('Чайник') }));
      expect(queryDialog()).toBeNull();
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(status()).toBe('');
    });

    it('F6 T063 N-UX-02: прочая ошибка RS-3 — сообщение, бронь остаётся, reservations.cancelled нет', async () => {
      renderPage([() => list([KETTLE]), () => list([KETTLE])], {
        [cancelRoute(KETTLE.id)]: () => errorResponse(500, 'INTERNAL_ERROR'),
      });

      confirm(await openDialog('Чайник'));

      expect(await screen.findByRole('alert')).toBeDefined();
      expect(titles([KETTLE])).toEqual(['Чайник']);
      expect(status()).toBe('');
    });

    it('F6 T063 «Итог действия и фокус»: фокус, уведённый за время запроса, не перехватывается', async () => {
      const cancelled = deferredResponse();
      renderPage([() => list([KETTLE, LAMP]), () => list([LAMP])], {
        [cancelRoute(KETTLE.id)]: () => cancelled.promise,
      });
      confirm(await openDialog('Чайник'));
      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
      const other = screen.getByRole('button', { name: cancelLabel('Лампа') });
      other.focus();

      cancelled.resolve(noContentResponse());

      await waitFor(() => {
        expect(titles([KETTLE, LAMP])).toEqual(['Лампа']);
      });
      await settle();
      expect(document.activeElement).toBe(other);
      expect(status()).toBe(text('ru', 'reservations.cancelled'));
    });
  });
});
