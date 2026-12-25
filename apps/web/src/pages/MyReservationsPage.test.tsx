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
import {
  cancelRoute,
  GIFTED_PATH,
  GIFTED_ROUTE,
  noContentResponse,
  RESERVE_PATH,
} from '../test/reservations';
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

// `answers` — ответы RS-2 по порядку. RS-4 — «Подаренные» (F9): пусто, если тест не задал своё.
function renderPage(answers: (() => Answer)[], handlers: FetchHandlers = {}) {
  const result = renderWithProviders(<MyReservationsPage />, {
    route: '/reservations',
    handlers: {
      [LIST_ROUTE]: respondInOrder(...answers),
      [GIFTED_ROUTE]: () => list([]),
      ...handlers,
    },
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

// F9 T045 · раздел «Подаренные», RS-4, и «Не подарил(а)», RS-3 (specs/011-gift-history/spec.md US5.1,
// US5.2, US5.6, FR-032, FR-036, FR-037, FR-047; contracts/api.md, RS-4, «Страницы web», «Ключи i18n»;
// research.md, R-14, «Сверка с `main`»). Раздел — `h2` под активными бронями; его «Показать ещё» —
// ниже заголовка. Реализует T047. Данные вымышленные (C14).
describe('F9 T045 MyReservationsPage: «Подаренные»', () => {
  const given = (reservation: MyReservation): MyReservation => ({ ...reservation, gifted: true });
  const TOY: MyReservation = { ...availableView({ title: 'Кубики', gifted: true }), id: id(11) };
  const GONE: MyReservation = given({ ...closedView('deleted', 'Самокат'), id: id(12) });
  const CLOSED: MyReservation = given({ ...closedView('unavailable', 'Зонт'), id: id(13) });
  const ALL = [KETTLE, LAMP, TOY, GONE, CLOSED];
  const ACTIVE_CURSOR = 'rs2-cursor-9';
  const GIFTED_CURSOR = 'rs4-cursor-1';

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function sectionHeading(language: Language = 'ru'): HTMLElement {
    return screen.getByRole('heading', { level: 2, name: text(language, 'history.my.title') });
  }

  // Элементы роли до и после заголовка раздела.
  function split(role: 'listitem' | 'button', language: Language = 'ru') {
    const boundary = sectionHeading(language);
    const all = screen.queryAllByRole(role);
    const below = all.filter(
      (element) => boundary.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    return { above: all.filter((element) => !below.includes(element)), below };
  }

  function titlesIn(elements: HTMLElement[]): string[] {
    return elements.map(
      (element) => ALL.find(({ title }) => within(element).queryByText(title))?.title ?? '',
    );
  }

  function names(elements: HTMLElement[]): string[] {
    return elements.map((element) => element.getAttribute('aria-label') ?? element.textContent);
  }

  function notGiftedLabel(title: string, language: Language = 'ru'): string {
    return text(language, 'history.notGifted.label').replace('{{title}}', title);
  }

  async function openNotGifted(title: string, language: Language = 'ru'): Promise<HTMLElement> {
    const button = await screen.findByRole('button', { name: notGiftedLabel(title, language) });
    button.focus();
    fireEvent.click(button);
    return findDialog(text(language, 'history.notGifted.title'));
  }

  function submitNotGifted(dialog: HTMLElement, language: Language = 'ru'): void {
    const submit = within(dialog).getByRole('button', {
      name: text(language, 'history.notGifted.submit'),
    });
    submit.focus();
    fireEvent.click(submit);
  }

  it.each(LANGUAGES)(
    'F9 T045 US5.1, US5.6, FR-036, FR-037: активные — над h2, подаренные — под ним, порядок ответа; название, владелец, дата, пометки «удалено» и «недоступно», «Не подарил(а): {название}»; картинок нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock, listRequests } = renderPage([() => list([KETTLE])], {
        [GIFTED_ROUTE]: () => list([TOY, GONE, CLOSED]),
      });
      await screen.findByText('Кубики');

      const items = split('listitem', language);
      expect(titlesIn(items.above)).toEqual(['Чайник']);
      expect(titlesIn(items.below)).toEqual(['Кубики', 'Самокат', 'Зонт']);

      for (const element of items.below) {
        const shown = visibleText(element.textContent);
        expect(shown).toContain(text(language, 'shared.owner').replace('{{name}}', 'Галина'));
        expect(shown).toContain(
          text(language, 'reservations.reservedAt').replace(
            '{{date}}',
            dateTimeText(language, TOY.reservedAt),
          ),
        );
        // Владелец отметку уже видит: предупреждения FR-021 нет.
        expect(shown).not.toContain(text(language, 'history.ownerNotice'));
      }
      const marks = items.below.map((element) =>
        ['changed', 'unavailable', 'deleted'].filter((mark) =>
          within(element).queryByText(text(language, `reservations.mark.${mark}`)),
        ),
      );
      expect(marks).toEqual([[], ['deleted'], ['unavailable']]);

      const buttons = split('button', language);
      expect(names(buttons.above)).toEqual([cancelLabel('Чайник', language)]);
      expect(names(buttons.below)).toEqual(
        ['Кубики', 'Самокат', 'Зонт'].map((title) => notGiftedLabel(title, language)),
      );
      expect(buttons.below[0]?.textContent).toBe(text(language, 'history.notGifted.action'));
      expect(document.querySelector('img')).toBeNull();
      expect(status()).toBe('');

      const requests = requestsTo(fetchMock, 'GET', GIFTED_PATH);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url.search).toBe('');
      // FR-036: независимо от выбранного профиля.
      expect(profileHeaderOf(requests[0])).toBeNull();
      expect(listRequests()).toHaveLength(1);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it.each(LANGUAGES)(
    'F9 T045 FR-036, Edge Cases: подаренных нет — h2 и history.my.empty, списков и кнопок нет; активные пусты отдельно (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderPage([() => list([])]);

      expect(await screen.findByText(text(language, 'history.my.empty'))).toBeDefined();
      expect(await screen.findByText(text(language, 'reservations.my.empty'))).toBeDefined();
      expect(sectionHeading(language)).toBeDefined();
      expect(screen.queryAllByRole('listitem')).toEqual([]);
      expect(screen.queryAllByRole('button')).toEqual([]);
    },
  );

  it.each(LANGUAGES)(
    'F9 T045 FR-036: «Показать ещё» раздела — один RS-4 со своим cursor, RS-2 не повторяется; повтор брони показан один раз (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const next = deferredResponse();
      const { fetchMock, listRequests } = renderPage([() => list([KETTLE], ACTIVE_CURSOR)], {
        [GIFTED_ROUTE]: (_init, url) =>
          url?.searchParams.get('cursor') === GIFTED_CURSOR
            ? next.promise
            : list([TOY, GONE], GIFTED_CURSOR),
      });
      await screen.findByText('Кубики');
      const loadMore = () =>
        split('button', language).below.filter(
          ({ textContent }) => textContent === text(language, 'reservations.my.loadMore'),
        );
      const [more, ...rest] = loadMore();
      if (!more) throw new Error('В разделе нет «Показать ещё»');
      expect(rest).toEqual([]);

      fireEvent.click(more);
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', GIFTED_PATH)).toHaveLength(2);
      });
      await settle();
      fireEvent.click(more);
      next.resolve(list([GONE, CLOSED]));

      await screen.findByText('Зонт');
      expect(titlesIn(split('listitem', language).below)).toEqual(['Кубики', 'Самокат', 'Зонт']);
      expect(
        requestsTo(fetchMock, 'GET', GIFTED_PATH).map(({ url }) => url.searchParams.get('cursor')),
      ).toEqual([null, GIFTED_CURSOR]);
      expect(loadMore()).toEqual([]);
      // Активные листаются отдельно.
      expect(listRequests()).toHaveLength(1);
      expect(names(split('button', language).above)).toContain(
        text(language, 'reservations.my.loadMore'),
      );
    },
  );

  it('F9 T045 «Сверка с main»: RS-4 без ответа — активные показаны, role="status" один и пустой к концу загрузки активных, «подаренных нет» не сказано', async () => {
    const pending = deferredResponse();
    renderPage([() => list([KETTLE])], { [GIFTED_ROUTE]: () => pending.promise });
    await screen.findByText('Чайник');
    await settle();

    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.queryByText(text('ru', 'history.my.empty'))).toBeNull();

    pending.resolve(list([TOY]));
    await screen.findByText('Кубики');
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(status()).toBe('');
  });

  it('F9 T045 FR-036: ошибка одного списка другой не скрывает и пустотой не названа', async () => {
    const failed = () => errorResponse(500, 'INTERNAL_ERROR');
    const { unmount } = renderPage([() => list([KETTLE])], { [GIFTED_ROUTE]: failed });
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByText('Чайник')).toBeDefined();
    expect(screen.queryByText(text('ru', 'history.my.empty'))).toBeNull();
    unmount();

    renderPage([failed], { [GIFTED_ROUTE]: () => list([TOY]) });
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(await screen.findByText('Кубики')).toBeDefined();
    expect(screen.queryByText(text('ru', 'reservations.my.empty'))).toBeNull();
  });

  it.each(LANGUAGES)(
    'F9 T045 AC-6, US5.2, FR-032, FR-047: «Не подарил(а)» — диалог history.notGifted.*, один RS-3; брони нет, history.notGifted.done в role="status", фокус на h1 (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderPage([() => list([KETTLE]), () => list([KETTLE])], {
        [GIFTED_ROUTE]: respondInOrder(
          () => list([TOY]),
          () => list([]),
        ),
        [cancelRoute(TOY.id)]: noContentResponse,
      });

      const dialog = await openNotGifted('Кубики', language);
      expect(within(dialog).getByRole('heading').textContent).toBe(
        text(language, 'history.notGifted.title'),
      );
      expect(within(dialog).getByText('Кубики').tagName).toBe('BDI');
      expect(within(dialog).getByText(text(language, 'history.notGifted.text'))).toBeDefined();
      expect(within(dialog).queryByText(text(language, 'reservations.confirm.text'))).toBeNull();
      expect(names(within(dialog).getAllByRole('button'))).toEqual([
        text(language, 'history.notGifted.back'),
        text(language, 'history.notGifted.submit'),
      ]);
      expect(writeRequests(fetchMock)).toEqual([]);
      submitNotGifted(dialog, language);

      await expectFocusOn(heading);
      expect(queryDialog()).toBeNull();
      expect(await screen.findByText(text(language, 'history.my.empty'))).toBeDefined();
      expect(titlesIn(split('listitem', language).above)).toEqual(['Чайник']);
      expect(split('listitem', language).below).toEqual([]);
      expect(status()).toBe(text(language, 'history.notGifted.done'));
      expect(writeRequests(fetchMock)).toEqual([cancelRoute(TOY.id)]);
      expect(requestsTo(fetchMock, 'GET', GIFTED_PATH)).toHaveLength(2);
    },
  );

  it('F9 T045 Edge Cases: повтор из второй вкладки, 404 — список перечитан, без ошибки и без history.notGifted.done, фокус на h1', async () => {
    renderPage([() => list([]), () => list([])], {
      [GIFTED_ROUTE]: respondInOrder(
        () => list([TOY, GONE]),
        () => list([GONE]),
      ),
      [cancelRoute(TOY.id)]: () => errorResponse(404, 'NOT_FOUND'),
    });

    submitNotGifted(await openNotGifted('Кубики'));

    await expectFocusOn(heading);
    expect(titlesIn(split('listitem').below)).toEqual(['Самокат']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(status()).toBe('');
  });

  it('F9 T045 N-UX-02: 500 — сообщение, бронь остаётся, итога нет', async () => {
    renderPage([() => list([]), () => list([])], {
      [GIFTED_ROUTE]: () => list([TOY]),
      [cancelRoute(TOY.id)]: () => errorResponse(500, 'INTERNAL_ERROR'),
    });

    submitNotGifted(await openNotGifted('Кубики'));

    expect(await screen.findByRole('alert')).toBeDefined();
    expect(titlesIn(split('listitem').below)).toEqual(['Кубики']);
    expect(status()).toBe('');
  });

  it('F9 T045 FR-032: «Не снимать» — запроса нет, бронь остаётся, фокус на «Не подарил(а)»', async () => {
    const { fetchMock } = renderPage([() => list([])], { [GIFTED_ROUTE]: () => list([TOY]) });
    const dialog = await openNotGifted('Кубики');

    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'history.notGifted.back') }),
    );

    await expectFocusOn(() => screen.getByRole('button', { name: notGiftedLabel('Кубики') }));
    expect(queryDialog()).toBeNull();
    expect(writeRequests(fetchMock)).toEqual([]);
  });
});
