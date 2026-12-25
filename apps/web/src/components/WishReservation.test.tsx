import { sharedWishSchema, type SharedReservation, type SharedWish } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { focusManager } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useSharedReservations } from '../api/reservations';
import i18n from '../i18n';
import { expectNotInAttributes } from '../test/guest-reservations';
import {
  deferredResponse,
  expectBidiIsolated,
  findAlert,
  findDialog,
  jsonBody,
  queryDialog,
  requestsTo,
  respondInOrder,
  text,
  writeRequests,
  type Language,
} from '../test/page';
import { refocusWindow, settle } from '../test/reminders';
import { errorResponse, renderWithProviders, type FetchHandlers } from '../test/render';
import {
  cancelRoute,
  gifted,
  GUEST_RESERVATION_ID,
  mine,
  noContentResponse,
  RESERVATION_ID,
  RESERVE_PATH,
  RESERVE_ROUTE,
  reservationsResponse,
  sharedReservationsPath,
  sharedReservationsRoute,
  taken,
  takenByGuest,
  takenByMember,
} from '../test/reservations';
import { SharedWishRow } from './SharedWishRow';
import { WishReservation } from './WishReservation';

// F6 T028 · состояние и действие брони в строке желания (specs/010-reservations/spec.md US1.1, US1.3,
// US1.4, US1.7, FR-004, FR-006, FR-007, FR-052; contracts/api.md, «Страницы web», «Итог действия и
// фокус»; research.md, R-12, S-8). Данные вымышленные (C14).
//
// Интерфейс (реализует T032): `<WishReservation wish={{ id, title }} reservation onAnnounce />`.
//   `reservation: SharedReservation | undefined` — элемент SH-3, `undefined` — желание свободно;
//   загрузку и ошибку SH-3 показывает страница, до ответа компонент не рендерится;
//   `onAnnounce(message: string)` — переведённый итог для `role="status"` страницы: элемент не
//   исчезает вместе со строкой. Перед новым действием — пустая строка.
// Запросы — `useReserveWish`, `useCancelReservation` (T031).

const WISHLIST_ID = '00000000-0000-4000-8000-000000000e11';
const WISH = { id: '00000000-0000-4000-8000-000000000e21', title: 'Настольная игра' };
const LANGUAGES = ['ru', 'en'] as const;

function Harness({ wish }: { wish: typeof WISH }) {
  const { data } = useSharedReservations(WISHLIST_ID);
  const [message, setMessage] = useState('');
  return (
    <>
      <p role="status">{message}</p>
      <div data-testid="row">
        {data && (
          <WishReservation
            wish={wish}
            reservation={data.reservations.find((item) => item.wishId === wish.id)}
            onAnnounce={setMessage}
          />
        )}
      </div>
    </>
  );
}

type Answer = Response | Promise<Response>;

// `states` — ответы SH-3 по порядку: до действия и после него.
function renderRow(states: (() => Answer)[], handlers: FetchHandlers = {}, wish = WISH) {
  const result = renderWithProviders(<Harness wish={wish} />, {
    handlers: { [sharedReservationsRoute(WISHLIST_ID)]: respondInOrder(...states), ...handlers },
  });
  const stateRequests = () =>
    requestsTo(result.fetchMock, 'GET', sharedReservationsPath(WISHLIST_ID)).length;
  return { ...result, stateRequests };
}

const shows =
  (...reservations: SharedReservation[]) =>
  () =>
    reservationsResponse(...reservations);
const FREE = shows();
const MINE = shows(mine(WISH.id));
const TAKEN = shows(taken(WISH.id));

function row(): HTMLElement {
  return screen.getByTestId('row');
}

function status(): string {
  return screen.getByRole('status').textContent;
}

// Доступное имя кнопки: `reservations.reserveLabel` или `reservations.cancelLabel` с названием.
function label(key: 'reserveLabel' | 'cancelLabel', language: Language = 'ru', wish = WISH) {
  return text(language, `reservations.${key}`).replace('{{title}}', wish.title);
}

function findRowButton(key: 'reserveLabel' | 'cancelLabel', language: Language = 'ru') {
  return within(row()).findByRole('button', { name: label(key, language) });
}

function rowButtons(): (string | null)[] {
  return within(row())
    .queryAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? button.textContent);
}

async function openCancelDialog(language: Language = 'ru') {
  const button = await findRowButton('cancelLabel', language);
  button.focus();
  fireEvent.click(button);
  return findDialog(text(language, 'reservations.confirm.title'));
}

function confirmCancel(dialog: HTMLElement, language: Language = 'ru') {
  fireEvent.click(
    within(dialog).getByRole('button', { name: text(language, 'reservations.confirm.submit') }),
  );
}

async function reserve(language: Language = 'ru') {
  const button = await findRowButton('reserveLabel', language);
  button.focus();
  fireEvent.click(button);
}

// Фокус пришёл на элемент и остался: возврат фокуса закрытым диалогом его не перебил.
async function expectFocusOn(find: () => HTMLElement) {
  await waitFor(() => {
    expect(document.activeElement).toBe(find());
  });
  await settle();
  expect(document.activeElement).toBe(find());
}

const button =
  (key: 'reserveLabel' | 'cancelLabel', language: Language = 'ru') =>
  () =>
    within(row()).getByRole('button', { name: label(key, language) });

// Действия в строке нет — фокус на тексте состояния (`tabIndex={-1}`).
async function expectFocusOnTaken() {
  await expectFocusOn(() => within(row()).getByText(text('ru', 'reservations.taken')));
  expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
}

describe('F6 T028 WishReservation', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  describe('состояния', () => {
    it.each(LANGUAGES)(
      'F6 T028 US1.1, FR-052: свободно — одна кнопка «Забронировать: {название}», текста состояния нет (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderRow([FREE]);

        const reserveButton = await findRowButton('reserveLabel', language);
        // Видимая подпись — короткая.
        expect(reserveButton.textContent).toBe(text(language, 'reservations.reserve'));
        expect(rowButtons()).toEqual([label('reserveLabel', language)]);
        expect(within(row()).queryByText(text(language, 'reservations.mine'))).toBeNull();
        expect(within(row()).queryByText(text(language, 'reservations.taken'))).toBeNull();
        expect(status()).toBe('');
      },
    );

    it.each(LANGUAGES)(
      'F6 T028 US1.1, FR-006: mine — «Вы забронировали» и одна кнопка отмены, «Занято» нет (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderRow([MINE]);

        const cancelButton = await findRowButton('cancelLabel', language);
        expect(cancelButton.textContent).toBe(text(language, 'reservations.cancel'));
        expect(rowButtons()).toEqual([label('cancelLabel', language)]);
        expect(within(row()).getByText(text(language, 'reservations.mine'))).toBeDefined();
        expect(within(row()).queryByText(text(language, 'reservations.taken'))).toBeNull();
        expect(status()).toBe('');
      },
    );

    it.each(LANGUAGES)(
      'F6 T028 US1.1, FR-004: taken — только «Занято», действий нет (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderRow([TAKEN]);

        expect(await within(row()).findByText(text(language, 'reservations.taken'))).toBeDefined();
        expect(row().textContent.trim()).toBe(text(language, 'reservations.taken'));
        expect(rowButtons()).toEqual([]);
        expect(status()).toBe('');
      },
    );
  });

  describe('бронь (RS-1)', () => {
    it.each(LANGUAGES)(
      'F6 T028 US1.1, FR-007, FR-052: без диалога — один RS-1; «Вы забронировали» в строке и в role="status", фокус на «Отменить» (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderRow([FREE, MINE], { [RESERVE_ROUTE]: noContentResponse });

        await reserve(language);
        expect(queryDialog()).toBeNull();

        await expectFocusOn(button('cancelLabel', language));
        expect(within(row()).getByText(text(language, 'reservations.mine'))).toBeDefined();
        expect(status()).toBe(text(language, 'reservations.mine'));
        expect(screen.queryByRole('alert')).toBeNull();
        expect(writeRequests(fetchMock)).toEqual([RESERVE_ROUTE]);
        expect(jsonBody(requestsTo(fetchMock, 'POST', RESERVE_PATH)[0])).toEqual({
          wishId: WISH.id,
        });
      },
    );

    it('F6 T028, tasks.md: двойное нажатие — один запрос, в том числе после 204 до ответа SH-3', async () => {
      const reserved = deferredResponse();
      const refreshed = deferredResponse();
      const { fetchMock, stateRequests } = renderRow([FREE, () => refreshed.promise], {
        [RESERVE_ROUTE]: () => reserved.promise,
      });
      const press = () => {
        const current = within(row()).queryByRole('button', { name: label('reserveLabel') });
        if (current) fireEvent.click(current);
      };

      await reserve();
      press();
      await settle();
      expect(requestsTo(fetchMock, 'POST', RESERVE_PATH)).toHaveLength(1);

      reserved.resolve(noContentResponse());
      await waitFor(() => {
        expect(stateRequests()).toBe(2);
      });
      press();
      await settle();
      expect(requestsTo(fetchMock, 'POST', RESERVE_PATH)).toHaveLength(1);

      refreshed.resolve(MINE());
      expect(await findRowButton('cancelLabel')).toBeDefined();
      expect(requestsTo(fetchMock, 'POST', RESERVE_PATH)).toHaveLength(1);
    });

    it.each(LANGUAGES)(
      'F6 T028 US1.2, FR-004: 409 — «Желание уже занято.» в строке, состояние перечитано (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { stateRequests } = renderRow([FREE, TAKEN], {
          [RESERVE_ROUTE]: () => errorResponse(409, 'WISH_ALREADY_RESERVED'),
        });

        await reserve(language);

        const alert = await findAlert(text(language, 'errors.wishAlreadyReserved'));
        expect(row().contains(alert)).toBe(true);
        expect(await within(row()).findByText(text(language, 'reservations.taken'))).toBeDefined();
        await settle();
        // Сообщение остаётся и после ответа SH-3.
        expect(within(row()).getByText(text(language, 'errors.wishAlreadyReserved'))).toBeDefined();
        expect(rowButtons()).toEqual([]);
        expect(stateRequests()).toBe(2);
        expect(status()).toBe('');
      },
    );

    it('F6 T100 R-2: 409, затем бронь снята и состояние перечитано — «уже занято» убрано', async () => {
      renderRow([FREE, TAKEN, FREE], {
        [RESERVE_ROUTE]: () => errorResponse(409, 'WISH_ALREADY_RESERVED'),
      });
      await reserve();
      await findAlert(text('ru', 'errors.wishAlreadyReserved'));
      await settle();

      refocusWindow();

      expect(await findRowButton('reserveLabel')).toBeDefined();
      await waitFor(() => {
        expect(screen.queryByText(text('ru', 'errors.wishAlreadyReserved'))).toBeNull();
      });
    });

    it('F6 T028 FR-052: 409, действия больше нет — фокус на тексте состояния', async () => {
      renderRow([FREE, TAKEN], {
        [RESERVE_ROUTE]: () => errorResponse(409, 'WISH_ALREADY_RESERVED'),
      });

      await reserve();

      await expectFocusOnTaken();
    });

    it('F6 T028 FR-052: 409, бронь тем временем снята — фокус на «Забронировать»', async () => {
      const { stateRequests } = renderRow([FREE, FREE], {
        [RESERVE_ROUTE]: () => errorResponse(409, 'WISH_ALREADY_RESERVED'),
      });

      await reserve();

      await findAlert(text('ru', 'errors.wishAlreadyReserved'));
      await waitFor(() => {
        expect(stateRequests()).toBe(2);
      });
      await expectFocusOn(button('reserveLabel'));
    });

    it.each(LANGUAGES)(
      'F6 T028 «Страницы web», FR-010: 404 — «Желание недоступно.» в строке, не errors.notFound; фокус на «Забронировать» (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { stateRequests } = renderRow([FREE, FREE], {
          [RESERVE_ROUTE]: () => errorResponse(404, 'NOT_FOUND'),
        });

        await reserve(language);

        const alert = await findAlert(text(language, 'reservations.wishUnavailable'));
        expect(row().contains(alert)).toBe(true);
        expect(screen.queryByText(text(language, 'errors.notFound'))).toBeNull();
        await waitFor(() => {
          expect(stateRequests()).toBe(2);
        });
        await expectFocusOn(button('reserveLabel', language));
        expect(status()).toBe('');
      },
    );

    it('F6 T028 N-UX-02: прочая ошибка RS-1 — сообщение в строке; повтор проходит, сообщение исчезает', async () => {
      let reserved = false;
      renderRow(
        // Перечитывание после 500 документ не задаёт: ответ зависит от того, создана ли бронь.
        Array.from({ length: 3 }, () => () => (reserved ? MINE() : FREE())),
        {
          [RESERVE_ROUTE]: respondInOrder(
            () => errorResponse(500, 'INTERNAL_ERROR'),
            () => {
              reserved = true;
              return noContentResponse();
            },
          ),
        },
      );

      await reserve();
      const alert = await findAlert(text('ru', 'errors.generic'));
      expect(row().contains(alert)).toBe(true);
      expect(status()).toBe('');
      await settle();

      await reserve();
      expect(await findRowButton('cancelLabel')).toBeDefined();
      expect(screen.queryByText(text('ru', 'errors.generic'))).toBeNull();
      await waitFor(() => {
        expect(status()).toBe(text('ru', 'reservations.mine'));
      });
    });
  });

  describe('отмена (RS-3)', () => {
    it.each(LANGUAGES)(
      'F6 T028 US1.3, FR-007, FR-052: подтверждение → один RS-3; «Забронировать», reservations.cancelled в role="status", фокус на «Забронировать» (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderRow([MINE, FREE], {
          [cancelRoute(RESERVATION_ID)]: noContentResponse,
        });

        const dialog = await openCancelDialog(language);
        // До подтверждения запроса нет.
        expect(writeRequests(fetchMock)).toEqual([]);
        confirmCancel(dialog, language);

        await expectFocusOn(button('reserveLabel', language));
        expect(queryDialog()).toBeNull();
        expect(within(row()).queryByText(text(language, 'reservations.mine'))).toBeNull();
        expect(status()).toBe(text(language, 'reservations.cancelled'));
        expect(writeRequests(fetchMock)).toEqual([cancelRoute(RESERVATION_ID)]);
      },
    );

    it.each(LANGUAGES)(
      'F6 T028 FR-007, S-8: диалог — заголовок без названия; в теле название и reservations.confirm.text (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderRow([MINE]);

        const dialog = await openCancelDialog(language);

        expect(within(dialog).getByRole('heading').textContent).toBe(
          text(language, 'reservations.confirm.title'),
        );
        expect(dialog.textContent).toContain(text(language, 'reservations.confirm.text'));
        expect(within(dialog).getByText(WISH.title)).toBeDefined();
        expect(
          within(dialog)
            .getAllByRole('button')
            .map((item) => item.textContent),
        ).toEqual([
          text(language, 'reservations.confirm.back'),
          text(language, 'reservations.confirm.submit'),
        ]);
      },
    );

    it('F6 T028 S-8, R-12: название с U+202E в диалоге — в <bdi>', async () => {
      const wish = { ...WISH, title: '\u202EНастольная игра' };
      renderRow([MINE], {}, wish);
      const name = label('cancelLabel', 'ru', wish);
      fireEvent.click(await within(row()).findByRole('button', { name }));

      const dialog = await findDialog(text('ru', 'reservations.confirm.title'));

      expectBidiIsolated(wish.title, dialog);
      // `<p>` в браузере тоже изолирует; документ требует `<bdi>`.
      expect(within(dialog).getByText(wish.title).tagName).toBe('BDI');
    });

    it.each(['reservations.confirm.back', 'Escape'])(
      'F6 T028 US1.4: %s — запроса нет, бронь прежняя, фокус вернулся на «Отменить»',
      async (way) => {
        const { fetchMock, stateRequests } = renderRow([MINE]);
        const dialog = await openCancelDialog();

        if (way === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
        else fireEvent.click(within(dialog).getByRole('button', { name: text('ru', way) }));

        await expectFocusOn(button('cancelLabel'));
        expect(queryDialog()).toBeNull();
        expect(within(row()).getByText(text('ru', 'reservations.mine'))).toBeDefined();
        expect(writeRequests(fetchMock)).toEqual([]);
        expect(stateRequests()).toBe(1);
        expect(status()).toBe('');
      },
    );

    it('F6 T028, tasks.md: двойное подтверждение — один RS-3', async () => {
      const cancelled = deferredResponse();
      const { fetchMock } = renderRow([MINE, FREE], {
        [cancelRoute(RESERVATION_ID)]: () => cancelled.promise,
      });
      const dialog = await openCancelDialog();
      const submit = within(dialog).getByRole('button', {
        name: text('ru', 'reservations.confirm.submit'),
      });

      fireEvent.click(submit);
      if (submit.isConnected) fireEvent.click(submit);
      await settle();
      cancelled.resolve(noContentResponse());

      expect(await findRowButton('reserveLabel')).toBeDefined();
      expect(writeRequests(fetchMock)).toEqual([cancelRoute(RESERVATION_ID)]);
    });

    it.each<[string, () => Response, () => Promise<void>]>([
      ['желание свободно → «Забронировать»', FREE, () => expectFocusOn(button('reserveLabel'))],
      ['желание занял другой → текст состояния', TAKEN, expectFocusOnTaken],
    ])(
      'F6 T028 FR-008, FR-052, Edge Cases: 404 — без ошибки и без reservations.cancelled; %s',
      async (_title, after, expectFocus) => {
        const { stateRequests } = renderRow([MINE, after], {
          [cancelRoute(RESERVATION_ID)]: () => errorResponse(404, 'NOT_FOUND'),
        });

        confirmCancel(await openCancelDialog());

        await expectFocus();
        expect(queryDialog()).toBeNull();
        expect(stateRequests()).toBe(2);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(status()).toBe('');
      },
    );

    it('F6 T028 N-UX-02: прочая ошибка RS-3 — сообщение, бронь остаётся, reservations.cancelled нет', async () => {
      renderRow([MINE, MINE], {
        [cancelRoute(RESERVATION_ID)]: () => errorResponse(500, 'INTERNAL_ERROR'),
      });

      confirmCancel(await openCancelDialog());

      await findAlert(text('ru', 'errors.generic'));
      expect(within(row()).getByText(text('ru', 'reservations.mine'))).toBeDefined();
      expect(status()).toBe('');
    });
  });

  it('F6 T028 FR-052: бронь после отмены — прежний итог очищен до ответа RS-1, затем новый', async () => {
    const reserved = deferredResponse();
    renderRow([MINE, FREE, MINE], {
      [cancelRoute(RESERVATION_ID)]: noContentResponse,
      [RESERVE_ROUTE]: () => reserved.promise,
    });
    confirmCancel(await openCancelDialog());
    await expectFocusOn(button('reserveLabel'));
    expect(status()).toBe(text('ru', 'reservations.cancelled'));

    await reserve();
    await waitFor(() => {
      expect(status()).toBe('');
    });

    reserved.resolve(noContentResponse());
    await waitFor(() => {
      expect(status()).toBe(text('ru', 'reservations.mine'));
    });
  });
});

// F6 T070 · имя дарящего (specs/010-reservations/spec.md US5.1–US5.3, US5.8, FR-017, FR-019…FR-021;
// contracts/api.md, «Типы», «Страницы web»; research.md, R-6, R-12, S-8). Реализует T072.
// Имя с U+202E: без изоляции оно меняет порядок соседнего текста.
describe('F6 T070 WishReservation: имя дарящего', () => {
  const NAME = '\u202EБорис-образец';
  const BY_MEMBER = shows(takenByMember(WISH.id, NAME));
  const BY_GUEST = shows(takenByGuest(WISH.id, NAME));

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  function stateText(): string {
    const name = within(row()).getByText(NAME);
    return (name.closest('p')?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  it.each(LANGUAGES)(
    'F6 T070 US5.1, US5.2, FR-017, FR-036, S-8: takenByMember — «Занято:» и имя в <bdi>, без метки «гость»; действий нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderRow([BY_MEMBER]);

      const name = await within(row()).findByText(NAME);
      expectBidiIsolated(NAME, row());
      expect(name.tagName).toBe('BDI');
      expect(stateText()).toBe(`${text(language, 'reservations.takenBy')} ${NAME}`);
      expect(row().textContent.replace(/\s+/g, ' ').trim()).toBe(stateText());
      expect(rowButtons()).toEqual([]);
      expect(status()).toBe('');
    },
  );

  it.each(LANGUAGES)(
    'F6 T070 US5.3, FR-020, S-8: takenByGuest — имя в <bdi>, метка «гость» — отдельный элемент после имени (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderRow([BY_GUEST]);

      const name = await within(row()).findByText(NAME);
      expectBidiIsolated(NAME, row());
      expect(name.tagName).toBe('BDI');
      const mark = within(row()).getByText(text(language, 'reservations.guestLabel'));
      expect(mark.textContent).toBe(text(language, 'reservations.guestLabel'));
      expect(mark.contains(name) || name.contains(mark)).toBe(false);
      expect(name.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(stateText()).toBe(
        `${text(language, 'reservations.takenBy')} ${NAME} ${text(language, 'reservations.guestLabel')}`,
      );
    },
  );

  it.each([
    ['takenByMember', BY_MEMBER],
    ['takenByGuest', BY_GUEST],
  ])('F6 T070 R-14: %s — имени нет ни в одном атрибуте', async (_title, state) => {
    renderRow([state]);
    await within(row()).findByText(NAME);

    expectNotInAttributes(NAME);
  });

  it.each([
    ['takenByMember', BY_MEMBER],
    ['takenByGuest', BY_GUEST],
  ])(
    'F6 T070 US5.8, FR-021: %s, роль admin снята — после перечитывания SH-3 «Занято» без имени и действий, имени нет в кэше',
    async (_title, state) => {
      const { queryClient } = renderRow([state, TAKEN]);
      await within(row()).findByText(NAME);

      refocusWindow();

      expect(await within(row()).findByText(text('ru', 'reservations.taken'))).toBeDefined();
      expect(document.body.textContent).not.toContain(NAME);
      expect(within(row()).queryByText(text('ru', 'reservations.guestLabel'))).toBeNull();
      expect(rowButtons()).toEqual([]);
      const cached = queryClient
        .getQueryCache()
        .getAll()
        .map(({ state: { data } }) => JSON.stringify(data ?? null));
      expect(cached.join()).not.toContain(NAME);
    },
  );

  it('F6 T070 FR-004, FR-052: 409, желание занял участник — сообщение, имя и фокус на тексте состояния', async () => {
    renderRow([FREE, BY_MEMBER], {
      [RESERVE_ROUTE]: () => errorResponse(409, 'WISH_ALREADY_RESERVED'),
    });

    await reserve();

    await findAlert(text('ru', 'errors.wishAlreadyReserved'));
    await expectFocusOn(() => within(row()).getByText(NAME).closest('p') as HTMLElement);
    expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
  });
});

// F6 T077 · отмена гостевой брони admin или управляющим, RS-3 (spec.md US6.5, US6.7, FR-035, FR-036;
// contracts/api.md, «Ключи i18n»: тело диалога; S-8). Реализует T081.
describe('F6 T077 WishReservation: отмена гостевой брони', () => {
  const NAME = '\u202EГость-образец';
  const BY_GUEST = shows(takenByGuest(WISH.id, NAME));
  const CANCEL_ROUTE = cancelRoute(GUEST_RESERVATION_ID);

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(LANGUAGES)(
    'F6 T077 AC-21, US6.5, FR-035, S-8: диалог — название, имя, метка, confirm.guestText; подтверждение → один RS-3, «Забронировать», reservations.cancelled, фокус (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRow([BY_GUEST, FREE], { [CANCEL_ROUTE]: noContentResponse });

      const cancelButton = await findRowButton('cancelLabel', language);
      expect(cancelButton.textContent).toBe(text(language, 'reservations.cancel'));
      expect(rowButtons()).toEqual([label('cancelLabel', language)]);

      const dialog = await openCancelDialog(language);
      expect(within(dialog).getByRole('heading').textContent).toBe(
        text(language, 'reservations.confirm.title'),
      );
      for (const value of [WISH.title, NAME]) {
        expectBidiIsolated(value, dialog);
        expect(within(dialog).getByText(value).tagName).toBe('BDI');
      }
      const parts = [
        WISH.title,
        NAME,
        text(language, 'reservations.guestLabel'),
        text(language, 'reservations.confirm.guestText'),
      ].map((value) => within(dialog).getByText(value));
      parts.slice(1).forEach((part, index) => {
        expect(
          (parts[index] as HTMLElement).compareDocumentPosition(part) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });
      expect(within(dialog).queryByText(text(language, 'reservations.confirm.text'))).toBeNull();
      expectNotInAttributes(NAME);
      expect(writeRequests(fetchMock)).toEqual([]);

      confirmCancel(dialog, language);

      await expectFocusOn(button('reserveLabel', language));
      expect(queryDialog()).toBeNull();
      expect(document.body.textContent).not.toContain(NAME);
      expect(status()).toBe(text(language, 'reservations.cancelled'));
      expect(writeRequests(fetchMock)).toEqual([CANCEL_ROUTE]);
    },
  );

  it('F6 T077 FR-007: диалог своей брони — прежний текст, без метки «гость»', async () => {
    renderRow([MINE]);

    const dialog = await openCancelDialog();

    expect(within(dialog).getByText(text('ru', 'reservations.confirm.text'))).toBeDefined();
    expect(within(dialog).queryByText(text('ru', 'reservations.confirm.guestText'))).toBeNull();
    expect(within(dialog).queryByText(text('ru', 'reservations.guestLabel'))).toBeNull();
  });

  it('F6 T077 FR-035: «Не отменять» — запроса нет, бронь гостя и имя остаются, фокус на «Отменить»', async () => {
    const { fetchMock } = renderRow([BY_GUEST]);
    const dialog = await openCancelDialog();

    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'reservations.confirm.back') }),
    );

    await expectFocusOn(button('cancelLabel'));
    expect(within(row()).getByText(NAME)).toBeDefined();
    expect(writeRequests(fetchMock)).toEqual([]);
  });

  it('F6 T077 «Итог действия и фокус»: 404 — гость уже отменил: без ошибки и без reservations.cancelled, фокус на «Забронировать»', async () => {
    renderRow([BY_GUEST, FREE], { [CANCEL_ROUTE]: () => errorResponse(404, 'NOT_FOUND') });

    confirmCancel(await openCancelDialog());

    await expectFocusOn(button('reserveLabel'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(status()).toBe('');
  });

  it('F6 T077 N-UX-02: 500 — сообщение в строке, бронь гостя остаётся', async () => {
    renderRow([BY_GUEST, BY_GUEST], {
      [CANCEL_ROUTE]: () => errorResponse(500, 'INTERNAL_ERROR'),
    });

    confirmCancel(await openCancelDialog());

    expect(row().contains(await findAlert(text('ru', 'errors.generic')))).toBe(true);
    expect(within(row()).getByText(NAME)).toBeDefined();
    expect(status()).toBe('');
  });

  it('F6 T077 «Итог действия и фокус»: 409, желание занял гость — фокус на действии строки «Отменить»', async () => {
    renderRow([FREE, BY_GUEST], {
      [RESERVE_ROUTE]: () => errorResponse(409, 'WISH_ALREADY_RESERVED'),
    });

    await reserve();

    await findAlert(text('ru', 'errors.wishAlreadyReserved'));
    await expectFocusOn(button('cancelLabel'));
  });
});

// R-15: счёт кнопок строки — точный, по имени: раскрытие описания и действие брони отдельно.
describe('F6 T028 WishReservation в SharedWishRow', () => {
  const BARE: SharedWish = sharedWishSchema.parse({
    ...WISH,
    description: null,
    url: null,
    price: null,
    currency: null,
    imageUrl: 'https://img.example.test/1.jpg',
    store: 'Магазин игр',
  });
  const FULL: SharedWish = { ...BARE, description: 'Для четверых' };
  const DESCRIPTION = text('ru', 'shared.wish.showDescription');
  const RESERVE = label('reserveLabel');
  const CANCEL = label('cancelLabel');

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each<[string, SharedWish, SharedReservation | undefined, string[]]>([
    ['без описания, свободно', BARE, undefined, [RESERVE]],
    ['без описания, mine', BARE, mine(WISH.id), [CANCEL]],
    ['без описания, taken', BARE, taken(WISH.id), []],
    ['с описанием, свободно', FULL, undefined, [DESCRIPTION, RESERVE]],
    ['с описанием, mine', FULL, mine(WISH.id), [DESCRIPTION, CANCEL]],
    ['с описанием, taken', FULL, taken(WISH.id), [DESCRIPTION]],
    ['без описания, takenByMember', BARE, takenByMember(WISH.id, 'Борис'), []],
    ['с описанием, takenByMember', FULL, takenByMember(WISH.id, 'Борис'), [DESCRIPTION]],
    ['без описания, takenByGuest', BARE, takenByGuest(WISH.id, 'Оля'), [CANCEL]],
    ['с описанием, takenByGuest', FULL, takenByGuest(WISH.id, 'Оля'), [DESCRIPTION, CANCEL]],
  ])(
    'F6 T028 R-15, FR-006: %s — кнопки точно по имени, поля желания прежние',
    (_title, wish, reservation, names) => {
      renderWithProviders(
        <ul>
          <SharedWishRow
            wish={wish}
            reservation={
              <WishReservation wish={wish} reservation={reservation} onAnnounce={() => {}} />
            }
          />
        </ul>,
      );
      const item = screen.getByRole('listitem');

      expect(within(item).queryAllByRole('button')).toHaveLength(names.length);
      for (const name of names) {
        expect(within(item).getAllByRole('button', { name })).toHaveLength(1);
      }
      expect(within(item).getByText(wish.title)).toBeDefined();
      expect(within(item).getByText('Магазин игр')).toBeDefined();
      expect(item.querySelectorAll('img')).toHaveLength(1);
    },
  );
});

// F9 T030 · предупреждение у «Забронировать» (specs/011-gift-history/spec.md US2.8, FR-021;
// contracts/api.md, «Ключи i18n»; research.md, R-14). Реализует T032.
describe('F9 T030 WishReservation: history.ownerNotice', () => {
  it.each(LANGUAGES)(
    'F9 T030 US2.8, FR-021, FR-047: свободно — предупреждение рядом с «Забронировать» до нажатия, текстом, один раз; занято — нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const notice = text(language, 'history.ownerNotice');
      const { fetchMock, unmount } = renderRow([FREE]);
      await findRowButton('reserveLabel', language);

      const notices = within(row()).getAllByText(notice);
      expect(notices).toHaveLength(1);
      expect(notices[0]?.closest('a, button, [role="status"], [role="alert"]')).toBeNull();
      expect(rowButtons()).toEqual([label('reserveLabel', language)]);
      expect(writeRequests(fetchMock)).toEqual([]);
      unmount();

      renderRow([TAKEN]);
      await within(row()).findByText(text(language, 'reservations.taken'));
      expect(screen.queryByText(notice)).toBeNull();
    },
  );
});

// F9 T044, T045 · подаренное желание в строке (specs/011-gift-history/spec.md US4.4, US4.5, US5.2, US5.4,
// FR-017, FR-032, FR-034, FR-047; contracts/api.md, «Типы», «Страницы web», «Ключи i18n»; research.md,
// R-14). Реализуют T046 и T047. Строка архивного вишлиста — `SharedWishlistPage.test.tsx`,
// `WishlistPage.test.tsx`.
describe('F9 T044 WishReservation: подарено', () => {
  const NAME = '\u202EБорис-образец';

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function notGiftedLabel(language: Language = 'ru'): string {
    return text(language, 'history.notGifted.label').replace('{{title}}', WISH.title);
  }

  function notGiftedButton(language: Language = 'ru'): Promise<HTMLElement> {
    return within(row()).findByRole('button', { name: notGiftedLabel(language) });
  }

  async function openDialog(language: Language = 'ru'): Promise<HTMLElement> {
    const action = await notGiftedButton(language);
    action.focus();
    fireEvent.click(action);
    return findDialog(text(language, 'history.notGifted.title'));
  }

  function submit(dialog: HTMLElement, language: Language = 'ru'): void {
    fireEvent.click(
      within(dialog).getByRole('button', { name: text(language, 'history.notGifted.submit') }),
    );
  }

  // Состояние строки — весь её текст без подписи кнопки.
  function stateText(language: Language): string {
    const shown = row().textContent.replace(/\s+/g, ' ').trim();
    const action = within(row()).queryByRole('button')?.textContent ?? '';
    if (action) expect(action).toBe(text(language, 'history.notGifted.action'));
    return shown.slice(0, shown.length - action.length).trim();
  }

  // [состояние SH-3 или L-16, текст, есть ли «Не подарил(а)»]
  const STATES: [string, SharedReservation, (language: Language) => string, boolean][] = [
    ['mine', mine(WISH.id), (language) => text(language, 'history.giftedByYou'), true],
    ['taken', taken(WISH.id), (language) => text(language, 'history.gifted'), false],
    [
      'takenByMember',
      takenByMember(WISH.id, NAME),
      (language) => `${text(language, 'history.giftedBy')} ${NAME}`,
      false,
    ],
    [
      'takenByGuest',
      takenByGuest(WISH.id, NAME),
      (language) =>
        `${text(language, 'history.giftedBy')} ${NAME} ${text(language, 'reservations.guestLabel')}`,
      true,
    ],
  ];

  it.each(LANGUAGES.flatMap((language) => STATES.map((state) => [language, ...state] as const)))(
    'F9 T044 US4.4, US4.5, FR-017, FR-034, FR-047 (%s): %s — точный текст, имя в <bdi> и не в атрибутах, «Не подарил(а): {название}» только при reservationId',
    async (language, _state, reservation, expected, removable) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRow([shows(gifted(reservation))]);

      await waitFor(() => {
        expect(stateText(language)).toBe(expected(language));
      });
      expect(rowButtons()).toEqual(removable ? [notGiftedLabel(language)] : []);
      // Состояние — текст, доступный программам чтения с экрана.
      expect(row().querySelector('[aria-hidden="true"]')).toBeNull();
      if ('reserverName' in reservation) {
        expectBidiIsolated(NAME, row());
        expect(within(row()).getByText(NAME).tagName).toBe('BDI');
        expectNotInAttributes(NAME);
      }
      expect(status()).toBe('');
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it.each(
    LANGUAGES.flatMap((language) => [
      [language, 'свою', mine(WISH.id), RESERVATION_ID] as const,
      [language, 'гостя', takenByGuest(WISH.id, NAME), GUEST_RESERVATION_ID] as const,
    ]),
  )(
    'F9 T045 US5.2, US5.4, FR-032, FR-034, FR-047 (%s): «Не подарил(а)» %s — тексты history.notGifted.*, один RS-3, «Забронировать», history.notGifted.done, фокус на «Забронировать»',
    async (language, _title, reservation, reservationId) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderRow([shows(gifted(reservation)), FREE], {
        [cancelRoute(reservationId)]: noContentResponse,
      });

      const dialog = await openDialog(language);
      expect(within(dialog).getByRole('heading').textContent).toBe(
        text(language, 'history.notGifted.title'),
      );
      expect(within(dialog).getByText(WISH.title).tagName).toBe('BDI');
      expect(within(dialog).getByText(text(language, 'history.notGifted.text'))).toBeDefined();
      // Точное совпадение: `reservations.confirm.text` — начало текста `history.notGifted.text`.
      for (const key of ['title', 'text', 'guestText', 'submit']) {
        const previous = text(language, `reservations.confirm.${key}`);
        expect(within(dialog).queryByText(previous), key).toBeNull();
      }
      expect(
        within(dialog)
          .getAllByRole('button')
          .map((item) => item.textContent),
      ).toEqual([
        text(language, 'history.notGifted.back'),
        text(language, 'history.notGifted.submit'),
      ]);
      expect(writeRequests(fetchMock)).toEqual([]);
      submit(dialog, language);

      await expectFocusOn(button('reserveLabel', language));
      expect(queryDialog()).toBeNull();
      expect(status()).toBe(text(language, 'history.notGifted.done'));
      expect(rowButtons()).toEqual([label('reserveLabel', language)]);
      expect(writeRequests(fetchMock)).toEqual([cancelRoute(reservationId)]);
    },
  );

  it.each(['history.notGifted.back', 'Escape'])(
    'F9 T045 FR-032: %s — запроса нет, «Вы подарили» остаётся, фокус вернулся на «Не подарил(а)»',
    async (way) => {
      const { fetchMock } = renderRow([shows(gifted(mine(WISH.id)))]);
      const dialog = await openDialog();

      if (way === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
      else fireEvent.click(within(dialog).getByRole('button', { name: text('ru', way) }));

      await expectFocusOn(() => within(row()).getByRole('button', { name: notGiftedLabel() }));
      expect(queryDialog()).toBeNull();
      expect(within(row()).getByText(text('ru', 'history.giftedByYou'))).toBeDefined();
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(status()).toBe('');
    },
  );

  it('F9 T045 Edge Cases, «Страницы web»: 404 — отметку сняла вторая вкладка: перечитано, без ошибки и без history.notGifted.done, фокус на «Забронировать»', async () => {
    const { stateRequests } = renderRow([shows(gifted(mine(WISH.id))), FREE], {
      [cancelRoute(RESERVATION_ID)]: () => errorResponse(404, 'NOT_FOUND'),
    });

    submit(await openDialog());

    await expectFocusOn(button('reserveLabel'));
    expect(stateRequests()).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(status()).toBe('');
  });

  it('F9 T045 N-UX-02: 500 — сообщение в строке, «Вы подарили» и действие остаются, итога нет', async () => {
    const GIFTED = shows(gifted(mine(WISH.id)));
    renderRow([GIFTED, GIFTED], {
      [cancelRoute(RESERVATION_ID)]: () => errorResponse(500, 'INTERNAL_ERROR'),
    });

    submit(await openDialog());

    expect(row().contains(await findAlert(text('ru', 'errors.generic')))).toBe(true);
    expect(within(row()).getByText(text('ru', 'history.giftedByYou'))).toBeDefined();
    expect(rowButtons()).toEqual([notGiftedLabel()]);
    expect(status()).toBe('');
  });
});
