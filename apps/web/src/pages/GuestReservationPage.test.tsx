import { focusManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createRef, useImperativeHandle, type Ref } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppRoutes } from '../App';
import i18n from '../i18n';
import {
  availableView,
  bearerOf,
  closedView,
  dateTimeText,
  giftedGuestView,
  GUEST_CANCEL_ROUTE,
  GUEST_RESERVATION_PATH,
  GUEST_RESERVATION_ROUTE,
  guestReservationHandler,
  OWN_TOKEN,
  record,
  SECOND_OWN_TOKEN,
  seedRecords,
  storedRecords,
  TOKEN_FORMAT,
  viewResponse,
} from '../test/guest-reservations';
import {
  allRequests,
  deferredResponse,
  expectBidiIsolated,
  expectNoBody,
  expectNotInMarkup,
  expectNotPersisted,
  findAlert,
  findDialog,
  queryDialog,
  requestsTo,
  resetWindowLocation,
  respondInOrder,
  setWindowLocation,
  text,
  visibleText,
  writeRequests,
  type Language,
} from '../test/page';
import { refocusWindow, settle } from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  type FetchHandlers,
  type FetchMock,
} from '../test/render';
import { noContentResponse } from '../test/reservations';

// F6 T076 · страница личной ссылки `/s/reservation#<токен>`, G-4 и G-5 (specs/010-reservations/spec.md
// US3.11, US6.2, US6.3, US6.5, FR-032…FR-034, FR-040, SC-010; contracts/api.md, «Страницы web»,
// «Итог действия и фокус»; research.md, R-11, R-12, S-5, S-8). Реализует T080: маршрут в `App.tsx`,
// `pages/GuestReservationPage.tsx`, ключ `['guest-reservations', 'link']`. Регистр пути — `App.test.tsx`;
// запись браузера после отмены — `GuestWishlistPage.test.tsx`. Токены и данные фиктивные (C14).

const LANGUAGES = ['ru', 'en'] as const;
const LINK_KEY = ['guest-reservations', 'link'];
const TITLE = 'Чайник';
const KETTLE = '00000000-0000-4000-8000-000000000e01';
const BLANKET = '00000000-0000-4000-8000-000000000e02';

const navigateInApp = createRef<NavigateFunction>();

function Navigator({ ref }: { ref: Ref<NavigateFunction> }) {
  const navigate = useNavigate();
  useImperativeHandle(ref, () => navigate, [navigate]);
  return null;
}

function renderPage(handlers: FetchHandlers = {}, route = `/s/reservation#${OWN_TOKEN}`) {
  expect(OWN_TOKEN).toMatch(TOKEN_FORMAT);
  expect(SECOND_OWN_TOKEN).toMatch(TOKEN_FORMAT);
  // Фрагмент задан и роутеру, и окну: страница читает `hash` любым из двух способов.
  setWindowLocation(route);
  return renderWithProviders(
    <>
      <AppRoutes />
      <Navigator ref={navigateInApp} />
    </>,
    { route, handlers: { [GUEST_RESERVATION_ROUTE]: () => viewResponse(), ...handlers } },
  );
}

function t(key: string): string {
  return text(i18n.language as Language, key);
}

async function setLanguage(language: Language): Promise<void> {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue([language === 'ru' ? 'ru-RU' : 'en-US']);
  await i18n.changeLanguage(language);
}

function main(): HTMLElement {
  return screen.getByRole('main');
}

function heading(): HTMLElement {
  return screen.getByRole('heading', { level: 1 });
}

function status(): string {
  return within(main())
    .getAllByRole('status')
    .map((element) => element.textContent)
    .join('');
}

function cancelLabel(title = TITLE): string {
  return t('reservations.cancelLabel').replace('{{title}}', title);
}

function buttonNames(): string[] {
  return screen
    .queryAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? button.textContent);
}

function reads(fetchMock: FetchMock) {
  return requestsTo(fetchMock, 'GET', GUEST_RESERVATION_PATH);
}

function cancels(fetchMock: FetchMock) {
  return requestsTo(fetchMock, 'DELETE', GUEST_RESERVATION_PATH);
}

async function openCancel(title = TITLE): Promise<HTMLElement> {
  const button = await screen.findByRole('button', { name: cancelLabel(title) });
  button.focus();
  fireEvent.click(button);
  return findDialog(t('reservations.confirm.title'));
}

function confirm(dialog: HTMLElement): void {
  const submit = within(dialog).getByRole('button', { name: t('reservations.confirm.submit') });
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

// «Брони нет» — одно сообщение и ничего о брони.
async function expectNotFound(): Promise<void> {
  expect(await screen.findAllByText(t('reservations.link.notFound'))).toHaveLength(1);
  expect(heading().textContent).toBe(t('reservations.link.title'));
  expect(buttonNames()).toEqual([]);
  expect(screen.queryByRole('alert')).toBeNull();
}

describe('F6 T076 GuestReservationPage /s/reservation', () => {
  beforeEach(async () => {
    await setLanguage('ru');
  });

  afterEach(() => {
    resetWindowLocation();
    vi.restoreAllMocks();
    focusManager.setFocused(undefined);
  });

  describe('бронь (G-4)', () => {
    it.each(LANGUAGES)(
      'F6 T076 US6.2, FR-033, FR-040, SC-010: одна бронь — поля «Мои брони», «Отменить»; картинки нет; один G-4 без cookie (%s)',
      async (language) => {
        await setLanguage(language);
        const view = availableView({ changed: true });
        const { fetchMock } = renderPage({
          // Лишние поля ответа на экран не попадают.
          [GUEST_RESERVATION_ROUTE]: () =>
            jsonResponse(200, {
              ...view,
              guestName: 'Гость-образец',
              imageUrl: 'https://img.example.test/kettle.jpg',
            }),
        });

        await screen.findByText(TITLE);
        expect(heading().textContent).toBe(t('reservations.link.title'));
        const shown = visibleText(main().textContent);
        expect(shown).toContain(t('shared.owner').replace('{{name}}', view.ownerDisplayName));
        expect(shown).toContain('Посудная лавка');
        expect(shown).toContain(t('reservations.mark.changed'));
        expect(shown).toContain(
          t('reservations.reservedAt').replace(
            '{{date}}',
            dateTimeText(language === 'ru' ? 'ru-RU' : 'en-US', view.reservedAt),
          ),
        );
        expect(document.querySelector('a[href="https://shop.example.test/item/7"]')).not.toBeNull();
        expect(shown).not.toContain('Гость-образец');
        expect(document.querySelector('img')).toBeNull();
        expect(document.body.innerHTML).not.toContain('img.example.test');
        expect(buttonNames()).toEqual([cancelLabel()]);
        expect(screen.getByRole('button').textContent).toBe(t('reservations.cancel'));
        expect(screen.queryByText(t('reservations.link.notFound'))).toBeNull();
        expect(status()).toBe('');

        refocusWindow();
        await settle();
        const [request, ...rest] = reads(fetchMock);
        expect(rest).toEqual([]);
        expect(bearerOf(request)).toBe(`Bearer ${OWN_TOKEN}`);
        expect(request?.init.credentials).toBe('omit');
        expect(request?.init.cache).toBe('no-store');
        expect(writeRequests(fetchMock)).toEqual([]);
      },
    );

    it.each(['unavailable', 'deleted'] as const)(
      'F6 T076 US6.3, FR-033, FR-040: %s — название на момент брони, владелец, пометка; отмена доступна',
      async (state) => {
        renderPage({
          [GUEST_RESERVATION_ROUTE]: () => viewResponse(closedView(state, 'Чайник прежний')),
        });

        await screen.findByText('Чайник прежний');
        expect(screen.getByText(t(`reservations.mark.${state}`))).toBeDefined();
        expect(visibleText(main().textContent)).toContain(
          t('shared.owner').replace('{{name}}', 'Галина'),
        );
        expect(buttonNames()).toEqual([cancelLabel('Чайник прежний')]);
      },
    );

    it('F6 T076 S-8: название и имя владельца с U+202E — в <bdi>, в диалоге — тоже', async () => {
      const view = availableView({ title: '\u202EЧайник', ownerDisplayName: '\u202EГалина' });
      renderPage({ [GUEST_RESERVATION_ROUTE]: () => viewResponse(view) });

      await screen.findByText(view.title);
      expectBidiIsolated(view.title, main());
      expectBidiIsolated(view.ownerDisplayName, main());
      const dialog = await openCancel(view.title);
      expect(within(dialog).getByText(view.title).tagName).toBe('BDI');
      expect(within(dialog).getByRole('heading').textContent).toBe(t('reservations.confirm.title'));
      expect(within(dialog).getByText(t('reservations.confirm.text'))).toBeDefined();
    });

    it('F6 T076 US3.11, N-UX-05, R-12: navigator.languages de-DE, профиль ru — интерфейс en, дата и цена по de-DE', async () => {
      vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE', 'de']);
      const view = availableView();
      renderPage({ 'GET /api/me': () => jsonResponse(200, makeMe()) });

      await screen.findByText(TITLE);
      await waitFor(() => {
        expect(heading().textContent).toBe(text('en', 'reservations.link.title'));
      });
      await settle();
      expect(i18n.language).toBe('en');
      const shown = visibleText(main().textContent);
      expect(shown).toContain(
        text('en', 'reservations.reservedAt').replace(
          '{{date}}',
          dateTimeText('de-DE', view.reservedAt),
        ),
      );
      expect(shown).not.toContain(dateTimeText('en', view.reservedAt));
      expect(shown).toContain('1.234,50 RUB');
    });

    it('F6 T076 FR-031, S-5: токена нет в адресах, ключах, кэше, хранилищах и разметке', async () => {
      const { fetchMock, queryClient } = renderPage();
      await screen.findByText(TITLE);

      expect(queryClient.getQueryData(LINK_KEY)).toBeDefined();
      expectNotPersisted(OWN_TOKEN, queryClient);
      expectNotInMarkup(OWN_TOKEN);
      for (const { method, url, init } of allRequests(fetchMock)) {
        expect(url.href).not.toContain(OWN_TOKEN);
        if (url.pathname === GUEST_RESERVATION_PATH) continue;
        expect(
          new Headers(init.headers).get('Authorization'),
          `${method} ${url.pathname}`,
        ).toBeNull();
      }
    });
  });

  describe('F6 T100 R-3, R-12: запись этого браузера', () => {
    beforeEach(() => {
      window.localStorage.clear();
    });
    afterEach(() => {
      window.localStorage.clear();
    });

    it('404 G-4 — запись с этим токеном удалена, другая цела', async () => {
      seedRecords({ [KETTLE]: record(), [BLANKET]: record({ token: SECOND_OWN_TOKEN }) });
      renderPage({ [GUEST_RESERVATION_ROUTE]: () => errorResponse(404, 'NOT_FOUND') });

      await expectNotFound();
      expect(Object.keys(storedRecords())).toEqual([BLANKET]);
    });

    it('200 G-4 — неподтверждённая запись подтверждена', async () => {
      seedRecords({ [KETTLE]: record({ confirmed: false }) });
      renderPage();

      await screen.findByText(TITLE);
      await waitFor(() => {
        expect(storedRecords()[KETTLE]?.confirmed).toBe(true);
      });
    });
  });

  describe('брони нет', () => {
    it.each(LANGUAGES)(
      'F6 T076 US6.5, FR-034: 404 G-4 — одно сообщение reservations.link.notFound, повтора нет (%s)',
      async (language) => {
        await setLanguage(language);
        const { fetchMock } = renderPage({
          [GUEST_RESERVATION_ROUTE]: () => errorResponse(404, 'NOT_FOUND'),
        });

        await expectNotFound();
        await settle(50);
        expect(reads(fetchMock)).toHaveLength(1);
      },
    );

    it.each([
      ['без фрагмента', '/s/reservation'],
      ['42 символа', `/s/reservation#${OWN_TOKEN.slice(1)}`],
      ['44 символа', `/s/reservation#${OWN_TOKEN}A`],
      ['символ .', `/s/reservation#${OWN_TOKEN.slice(1)}.`],
      ['%-последовательность', '/s/reservation#%E0%A4%A'],
    ])(
      'F6 T076 FR-034, SC-010: неверный фрагмент (%s) — та же страница, что при 404; G-4 нет',
      async (_title, route) => {
        // Значения `useId` не сравниваются: счётчик React общий для рендеров файла.
        const markup = () => main().outerHTML.replace(/_r_[0-9a-z]+_/g, 'id');
        const missing = renderPage({
          [GUEST_RESERVATION_ROUTE]: () => errorResponse(404, 'NOT_FOUND'),
        });
        await expectNotFound();
        await settle();
        const expected = markup();
        missing.unmount();

        const { fetchMock } = renderPage({}, route);
        await expectNotFound();
        await settle();
        expect(markup()).toBe(expected);
        expect(reads(fetchMock)).toEqual([]);
      },
    );

    it.each<[string, () => Response, string]>([
      ['429', () => errorResponse(429, 'RATE_LIMITED'), 'errors.rateLimited'],
      ['500', () => errorResponse(500, 'INTERNAL_ERROR'), 'errors.generic'],
      [
        'сбой сети',
        () => {
          throw new TypeError('Failed to fetch');
        },
        'errors.generic',
      ],
    ])(
      'F6 T076 FR-034, R-12: G-4 %s — сообщение об ошибке, не «брони нет»; повтора нет',
      async (_title, answer, message) => {
        const { fetchMock } = renderPage({ [GUEST_RESERVATION_ROUTE]: answer });

        await findAlert(t(message));
        await settle(50);
        expect(screen.queryByText(t('reservations.link.notFound'))).toBeNull();
        expect(buttonNames()).not.toContain(cancelLabel());
        expect(reads(fetchMock)).toHaveLength(1);
      },
    );
  });

  describe('смена фрагмента (S-5)', () => {
    it('F6 T076 S-5: другой токен — прежняя бронь исчезает до ответа G-4, новый G-4 — с новым токеном; поздний ответ прежнего не показан', async () => {
      const second = deferredResponse();
      const { fetchMock, queryClient } = renderPage({
        [GUEST_RESERVATION_ROUTE]: guestReservationHandler({
          [OWN_TOKEN]: () => viewResponse(),
          [SECOND_OWN_TOKEN]: () => second.promise,
        }),
      });
      await screen.findByText(TITLE);
      await openCancel();

      await act(async () => {
        await navigateInApp.current?.(`/s/reservation#${SECOND_OWN_TOKEN}`);
      });

      expect(screen.queryByText(TITLE)).toBeNull();
      expect(queryDialog()).toBeNull();
      expect(queryClient.getQueryData(LINK_KEY)).toBeUndefined();
      await waitFor(() => {
        expect(reads(fetchMock).map(bearerOf)).toEqual([
          `Bearer ${OWN_TOKEN}`,
          `Bearer ${SECOND_OWN_TOKEN}`,
        ]);
      });
      expect(screen.queryByText(TITLE)).toBeNull();

      second.resolve(viewResponse(availableView({ title: 'Лампа' })));
      expect(await screen.findByText('Лампа')).toBeDefined();
      expect(buttonNames()).toEqual([cancelLabel('Лампа')]);
    });

    it('F6 T076 S-5: фрагмент сменился до ответа G-4 — поздний ответ прежнего токена не показан', async () => {
      const first = deferredResponse();
      renderPage({
        [GUEST_RESERVATION_ROUTE]: guestReservationHandler({
          [OWN_TOKEN]: () => first.promise,
          [SECOND_OWN_TOKEN]: () => viewResponse(availableView({ title: 'Лампа' })),
        }),
      });
      await settle();

      await act(async () => {
        await navigateInApp.current?.(`/s/reservation#${SECOND_OWN_TOKEN}`);
      });
      await screen.findByText('Лампа');
      first.resolve(viewResponse());
      await settle(50);

      expect(screen.queryByText(TITLE)).toBeNull();
      expect(screen.getByText('Лампа')).toBeDefined();
    });

    it('F6 T076 S-5, FR-034: неверный фрагмент после брони — «брони нет», данных прежней нет ни на экране, ни в кэше', async () => {
      const { queryClient } = renderPage();
      await screen.findByText(TITLE);

      await act(async () => {
        await navigateInApp.current?.('/s/reservation#abc');
      });

      await expectNotFound();
      expect(screen.queryByText(TITLE)).toBeNull();
      expect(queryClient.getQueryData(LINK_KEY)).toBeUndefined();
    });

    it('F6 T076 S-5: другой токен после отмены — прежний итог сброшен', async () => {
      renderPage({
        [GUEST_RESERVATION_ROUTE]: guestReservationHandler({
          [OWN_TOKEN]: () => viewResponse(),
          [SECOND_OWN_TOKEN]: () => viewResponse(availableView({ title: 'Лампа' })),
        }),
        [GUEST_CANCEL_ROUTE]: noContentResponse,
      });
      confirm(await openCancel());
      await waitFor(() => {
        expect(status()).toBe(t('reservations.cancelled'));
      });

      await act(async () => {
        await navigateInApp.current?.(`/s/reservation#${SECOND_OWN_TOKEN}`);
      });

      await screen.findByText('Лампа');
      expect(status()).toBe('');
    });
  });

  describe('отмена (G-5)', () => {
    it.each(LANGUAGES)(
      'F6 T076 AC-11, US6.2, US3.11, FR-032, FR-052: подтверждение → один G-5 с токеном брони; брони нет, reservations.cancelled в role="status", фокус на h1 (%s)',
      async (language) => {
        await setLanguage(language);
        const { fetchMock } = renderPage({ [GUEST_CANCEL_ROUTE]: noContentResponse });
        await screen.findByText(TITLE);
        const before = within(main()).getAllByRole('status');

        const dialog = await openCancel();
        expect(cancels(fetchMock)).toEqual([]);
        confirm(dialog);

        await expectFocusOn(heading);
        expect(heading().getAttribute('tabindex')).toBe('-1');
        expect(queryDialog()).toBeNull();
        expect(status()).toBe(t('reservations.cancelled'));
        // Элемент был на странице до действия.
        expect(before).toContain(
          within(main())
            .getAllByRole('status')
            .find(({ textContent }) => textContent !== '') ?? null,
        );
        expect(screen.queryByText(TITLE)).toBeNull();
        expect(buttonNames()).toEqual([]);
        expect(screen.queryByRole('alert')).toBeNull();

        const [request, ...rest] = cancels(fetchMock);
        expect(rest).toEqual([]);
        expect(bearerOf(request)).toBe(`Bearer ${OWN_TOKEN}`);
        expect(request?.init.credentials).toBe('omit');
        expect(request?.init.cache).toBe('no-store');
        expectNoBody(request);
        // Бюджет R-16: личная ссылка — один G-4 и один G-5.
        await settle(50);
        expect(reads(fetchMock)).toHaveLength(1);
      },
    );

    it('F6 T076 FR-008, FR-034, «Итог действия и фокус»: 404 G-5 — «брони нет» без ошибки и без reservations.cancelled; фокус на h1', async () => {
      const { fetchMock } = renderPage({
        [GUEST_RESERVATION_ROUTE]: respondInOrder(
          () => viewResponse(),
          () => errorResponse(404, 'NOT_FOUND'),
        ),
        [GUEST_CANCEL_ROUTE]: () => errorResponse(404, 'NOT_FOUND'),
      });

      confirm(await openCancel());

      await expectNotFound();
      await expectFocusOn(heading);
      expect(screen.queryByText(TITLE)).toBeNull();
      expect(status()).not.toContain(t('reservations.cancelled'));
      expect(cancels(fetchMock)).toHaveLength(1);
    });

    it.each<[string, () => Response, string]>([
      ['429', () => errorResponse(429, 'RATE_LIMITED'), 'errors.rateLimited'],
      ['500', () => errorResponse(500, 'INTERNAL_ERROR'), 'errors.generic'],
    ])(
      'F6 T076 N-UX-02: G-5 %s — сообщение, бронь остаётся, reservations.cancelled нет; повтор отменяет',
      async (_title, answer, message) => {
        renderPage({ [GUEST_CANCEL_ROUTE]: respondInOrder(answer, noContentResponse) });

        confirm(await openCancel());
        await findAlert(t(message));
        expect(screen.getByText(TITLE)).toBeDefined();
        expect(status()).toBe('');

        confirm(await openCancel());
        await waitFor(() => {
          expect(status()).toBe(t('reservations.cancelled'));
        });
        expect(screen.queryByRole('alert')).toBeNull();
      },
    );

    it.each(['reservations.confirm.back', 'Escape'])(
      'F6 T076 FR-007: %s — запроса нет, бронь остаётся, фокус на «Отменить»',
      async (way) => {
        const { fetchMock } = renderPage();
        const dialog = await openCancel();

        if (way === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
        else fireEvent.click(within(dialog).getByRole('button', { name: t(way) }));

        await expectFocusOn(() => screen.getByRole('button', { name: cancelLabel() }));
        expect(queryDialog()).toBeNull();
        expect(cancels(fetchMock)).toEqual([]);
        expect(screen.getByText(TITLE)).toBeDefined();
      },
    );

    it('F6 T076 FR-008: двойное подтверждение — один G-5', async () => {
      const answer = deferredResponse();
      const { fetchMock } = renderPage({ [GUEST_CANCEL_ROUTE]: () => answer.promise });
      const dialog = await openCancel();
      const submit = within(dialog).getByRole('button', { name: t('reservations.confirm.submit') });

      fireEvent.click(submit);
      if (submit.isConnected) fireEvent.click(submit);
      await settle();
      answer.resolve(noContentResponse());

      await waitFor(() => {
        expect(status()).toBe(t('reservations.cancelled'));
      });
      expect(cancels(fetchMock)).toHaveLength(1);
    });

    it('F6 T076 R-14: после G-5 токена нет в кэше запросов и мутаций', async () => {
      const { queryClient } = renderPage({ [GUEST_CANCEL_ROUTE]: noContentResponse });
      confirm(await openCancel());
      await waitFor(() => {
        expect(status()).toBe(t('reservations.cancelled'));
      });
      await settle();

      const cache = JSON.stringify([
        queryClient
          .getQueryCache()
          .getAll()
          .map(({ queryKey, state }) => [queryKey, state]),
        queryClient
          .getMutationCache()
          .getAll()
          .map(({ options, state }) => [options.mutationKey, state]),
      ]);
      expect(cache).not.toContain(OWN_TOKEN);
    });
  });
});

// F9 T030 · предупреждение по личной ссылке (specs/011-gift-history/spec.md US2.8, FR-021;
// research.md, R-14). Реализует T032.
describe('F9 T030 GuestReservationPage: history.ownerNotice', () => {
  afterEach(() => {
    resetWindowLocation();
    vi.restoreAllMocks();
  });

  it.each(LANGUAGES)(
    'F9 T030 US2.8, FR-021, FR-047: активная бронь — history.ownerNotice один раз, текстом, без действий гостя; кнопка одна (%s)',
    async (language) => {
      await setLanguage(language);
      const { fetchMock } = renderPage();

      await screen.findByText(TITLE);
      const notices = screen.getAllByText(t('history.ownerNotice'));
      expect(notices).toHaveLength(1);
      expect(notices[0]?.closest('a, button, [role="status"], [role="alert"]')).toBeNull();
      expect(buttonNames()).toEqual([cancelLabel()]);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );
});

// F9 T045 · подаренная бронь по личной ссылке, G-4 и G-5 (specs/011-gift-history/spec.md US5.3, FR-033,
// FR-037, FR-047, D-43; contracts/api.md, G-4, G-5, «Страницы web»; research.md, R-11, S-3). Ссылка на
// вишлист к этому времени отозвана архивом. Реализует T047. Токены и данные фиктивные (C14).
describe('F9 T045 GuestReservationPage: «Вы подарили»', () => {
  const NAME = 'Чайник на момент брони';

  beforeEach(async () => {
    window.localStorage.clear();
    await setLanguage('ru');
  });

  afterEach(() => {
    window.localStorage.clear();
    resetWindowLocation();
    vi.restoreAllMocks();
  });

  function renderGifted(handlers: FetchHandlers = {}) {
    return renderPage({
      [GUEST_RESERVATION_ROUTE]: () => viewResponse(giftedGuestView()),
      ...handlers,
    });
  }

  function notGiftedLabel(): string {
    return t('history.notGifted.label').replace('{{title}}', NAME);
  }

  async function openNotGifted(): Promise<HTMLElement> {
    const button = await screen.findByRole('button', { name: notGiftedLabel() });
    button.focus();
    fireEvent.click(button);
    return findDialog(t('history.notGifted.title'));
  }

  function submit(dialog: HTMLElement): void {
    const button = within(dialog).getByRole('button', { name: t('history.notGifted.submit') });
    button.focus();
    fireEvent.click(button);
  }

  it.each(LANGUAGES)(
    'F9 T045 US5.3, FR-037, S-3: «Вы подарили», название на момент брони, владелец, дата; без «недоступно», цены, магазина, ссылки и предупреждения; одна кнопка «Не подарил(а)» (%s)',
    async (language) => {
      await setLanguage(language);
      const { fetchMock } = renderPage({
        // Лишние поля ответа на экран не попадают.
        [GUEST_RESERVATION_ROUTE]: () =>
          jsonResponse(200, {
            ...giftedGuestView(),
            price: '1234.50',
            currency: 'RUB',
            store: 'Посудная лавка',
            url: 'https://shop.example.test/item/7',
            imageUrl: 'https://img.example.test/kettle.jpg',
          }),
      });

      await screen.findByText(NAME);
      expect(screen.getAllByText(t('history.giftedByYou'))).toHaveLength(1);
      const shown = visibleText(main().textContent);
      expect(shown).toContain(t('shared.owner').replace('{{name}}', 'Галина'));
      expect(shown).toContain(
        t('reservations.reservedAt').replace(
          '{{date}}',
          dateTimeText(language === 'ru' ? 'ru-RU' : 'en-US', giftedGuestView().reservedAt),
        ),
      );
      for (const hidden of [
        t('reservations.mark.unavailable'),
        t('history.ownerNotice'),
        'Посудная лавка',
        'shop.example.test',
      ]) {
        expect(shown, hidden).not.toContain(hidden);
      }
      expect(main().querySelector('a, img')).toBeNull();
      expect(buttonNames()).toEqual([notGiftedLabel()]);
      expect(screen.getByRole('button').textContent).toBe(t('history.notGifted.action'));
      expect(status()).toBe('');
      expect(reads(fetchMock)).toHaveLength(1);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it.each(LANGUAGES)(
    'F9 T045 AC-6, US5.3, FR-033, FR-047: подтверждение → один G-5 с токеном брони; history.notGifted.done, фокус на h1, запись браузера удалена (%s)',
    async (language) => {
      await setLanguage(language);
      seedRecords({ [KETTLE]: record() });
      const { fetchMock } = renderGifted({ [GUEST_CANCEL_ROUTE]: noContentResponse });

      const dialog = await openNotGifted();
      expect(within(dialog).getByText(NAME).tagName).toBe('BDI');
      expect(within(dialog).getByText(t('history.notGifted.text'))).toBeDefined();
      expect(within(dialog).queryByText(t('reservations.confirm.text'))).toBeNull();
      expect(cancels(fetchMock)).toEqual([]);
      submit(dialog);

      await expectFocusOn(heading);
      expect(status()).toBe(t('history.notGifted.done'));
      expect(screen.queryByText(NAME)).toBeNull();
      expect(buttonNames()).toEqual([]);
      expect(screen.queryByText(t('reservations.link.notFound'))).toBeNull();
      expect(cancels(fetchMock).map(bearerOf)).toEqual([`Bearer ${OWN_TOKEN}`]);
      expect(storedRecords()).toEqual({});
    },
  );

  it('F9 T045 Edge Cases: 404 G-5 — «брони нет» без ошибки и без history.notGifted.done, фокус на h1', async () => {
    renderGifted({ [GUEST_CANCEL_ROUTE]: () => errorResponse(404, 'NOT_FOUND') });

    submit(await openNotGifted());

    await expectNotFound();
    await expectFocusOn(heading);
    expect(status()).toBe('');
  });

  it('F9 T045 N-UX-02: 500 G-5 — сообщение, «Вы подарили» остаётся; «Не снимать» закрывает диалог без запроса', async () => {
    const { fetchMock } = renderGifted({
      [GUEST_CANCEL_ROUTE]: () => errorResponse(500, 'INTERNAL_ERROR'),
    });
    submit(await openNotGifted());
    await findAlert(t('errors.generic'));
    expect(screen.getByText(t('history.giftedByYou'))).toBeDefined();
    expect(status()).toBe('');

    const dialog = await openNotGifted();
    fireEvent.click(within(dialog).getByRole('button', { name: t('history.notGifted.back') }));

    await expectFocusOn(() => screen.getByRole('button', { name: notGiftedLabel() }));
    expect(cancels(fetchMock)).toHaveLength(1);
  });
});
