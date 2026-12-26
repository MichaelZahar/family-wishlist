import { recipientWishlistPageSchema } from '@family-wishlist/shared';
import * as Sentry from '@sentry/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createQueryClient } from '../api/query-client';
import { AppRoutes } from '../App';
import i18n from '../i18n';
import {
  availableView,
  GUEST_CANCEL_ROUTE,
  GUEST_RESERVATION_ROUTE,
  GUEST_RESERVE_ROUTE,
  record,
  RESERVED_ROUTE,
  reservedResponse,
  seedRecords,
  STORAGE_KEY,
  storedRecords,
  viewResponse,
} from '../test/guest-reservations';
import { findDialog, resetWindowLocation, setWindowLocation, text } from '../test/page';
import { CHILDREN_ROUTE, childrenHandler } from '../test/profiles';
import { REMINDERS_ROUTE, remindersHandler, settle } from '../test/reminders';
import { errorResponse, jsonResponse, makeMe, type FetchHandlers } from '../test/render';
import {
  cancelRoute,
  GUEST_RESERVATION_ID,
  noContentResponse,
  reservationsHandler,
  sharedReservationsRoute,
  takenByGuest,
} from '../test/reservations';
import { buildSentryOptions } from './sentry-options';

// F6 T053 · AC-19, US3.10, SC-009, FR-031 (specs/010-reservations/research.md, R-14, S-3): настоящий
// `@sentry/react` с опциями проекта и интеграциями по умолчанию, в том числе `Breadcrumbs`; вместо
// сети — свой транспорт. Действия гостя на `/s`, затем ошибка: в событии нет названия желания,
// имени гостя, токена ссылки и токена брони. Данные фиктивные (C14).

const LINK_TOKEN = 'fake-guest-token-AAAAAAAAAAAAAAAAAAAAAAAAAA';
const WISH_ID = '00000000-0000-4000-8000-000000000f21';
// Название ломает разбор пути по атрибутам: `"]` и `>`.
const TITLE = 'Книга"] > a';
const TITLE_WORD = 'Книга';
const GUEST_NAME = 'Гость-образец';

let handlers: FetchHandlers = {};
const requests: string[] = [];
const events: string[] = [];
const originalFetch = globalThis.fetch;

// `Breadcrumbs` оборачивает `fetch` один раз, при первом `init`: заглушка ставится до него и не через
// `vi.stubGlobal` — его отмена после каждого теста сняла бы обёртку.
const dispatch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString(), 'http://localhost');
  const key = `${init?.method ?? 'GET'} ${url.pathname}`;
  requests.push(key);
  const handler = handlers[key];
  if (!handler) throw new Error(`Нет заглушки для запроса: ${key}`);
  return handler(init, url);
};

beforeAll(() => {
  globalThis.fetch = dispatch;
  const options = buildSentryOptions({
    VITE_SENTRY_DSN: 'https://public@sentry.example.test/1',
    MODE: 'test',
  });
  if (!options) throw new Error('Опции Sentry не построены');
  Sentry.init({
    ...options,
    transport: (transport) =>
      Sentry.createTransport(transport, ({ body }) => {
        events.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
        return Promise.resolve({ statusCode: 200 });
      }),
  });
});

afterAll(async () => {
  await Sentry.close();
  globalThis.fetch = originalFetch;
});

interface SentEvent {
  exception?: { values?: { value?: string }[] };
  breadcrumbs?: { category?: string; message?: string; data?: { url?: string } }[];
}

// Конверт Sentry — строки JSON; событие с ошибкой — строка с `exception`.
function sentEvents(): SentEvent[] {
  return events
    .flatMap((envelope) => envelope.split('\n'))
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as SentEvent)
    .filter((item) => item.exception);
}

let captured = 0;

async function captureEvent(): Promise<SentEvent> {
  // Текст каждый раз новый: интеграция `Dedupe` отбрасывает повтор предыдущей ошибки.
  captured += 1;
  Sentry.captureException(new Error(`проверка сбора ошибок ${String(captured)}`));
  await Sentry.flush(2000);
  const sent = sentEvents();
  expect(sent).toHaveLength(1);
  return sent[0] as SentEvent;
}

function label(key: string): string {
  return text('ru', `reservations.${key}`);
}

// Вишлист с одним желанием: G-1 и SH-2 отвечают одинаково.
function wishlistPage(): Response {
  return jsonResponse(
    200,
    recipientWishlistPageSchema.parse({
      wishlist: { title: 'Для дома', ownerDisplayName: 'Анна', event: null, archived: false },
      wishes: [
        {
          id: WISH_ID,
          title: TITLE,
          description: null,
          url: null,
          price: null,
          currency: null,
          imageUrl: null,
          store: null,
        },
      ],
      nextCursor: null,
    }),
  );
}

function renderPage(answers: FetchHandlers, route = `/s#${LINK_TOKEN}`): void {
  handlers = {
    'GET /api/me': () => errorResponse(401, 'UNAUTHENTICATED'),
    'GET /api/public/wishlist': wishlistPage,
    ...answers,
  };
  setWindowLocation(route);
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[route]}>
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function wishRow(): HTMLElement {
  const row = screen.getByText(TITLE).closest('li');
  if (!row) throw new Error('Нет строки желания');
  return row;
}

// Клик по «Забронировать», ввод имени с клавиатуры, отправка кнопкой.
async function reserve(): Promise<void> {
  await screen.findByText(TITLE);
  fireEvent.click(
    await within(wishRow()).findByRole('button', {
      name: label('reserveLabel').replace('{{title}}', TITLE),
    }),
  );
  const input = within(wishRow()).getByLabelText(label('guest.name'));
  fireEvent.click(input);
  fireEvent.keyPress(input, { key: 'Г', charCode: 1043 });
  fireEvent.change(input, { target: { value: GUEST_NAME } });
  const submit = input.closest('form')?.querySelector('[type="submit"]');
  if (!submit) throw new Error('В форме нет кнопки отправки');
  fireEvent.click(submit);
}

// «Отменить» и подтверждение в диалоге.
async function cancelReservation(container: HTMLElement): Promise<void> {
  fireEvent.click(
    await within(container).findByRole('button', {
      name: label('cancelLabel').replace('{{title}}', TITLE),
    }),
  );
  const dialog = await findDialog(label('confirm.title'));
  // Название в тексте диалога — тоже цель клика.
  fireEvent.click(within(dialog).getByText(TITLE));
  fireEvent.click(within(dialog).getByRole('button', { name: label('confirm.submit') }));
}

function expectClean(event: SentEvent, tokens: string[]): void {
  const dump = JSON.stringify(event);
  // Весь отправленный поток, в том числе сессии.
  const sent = events.join('\n');
  for (const secret of [TITLE_WORD, GUEST_NAME, LINK_TOKEN, ...tokens]) {
    expect(secret).not.toBe('');
    expect(dump).not.toContain(secret);
    expect(sent).not.toContain(secret);
  }
}

function categories(event: SentEvent): string[] {
  return (event.breadcrumbs ?? []).map(({ category }) => category ?? '');
}

function fetchUrls(event: SentEvent): string[] {
  return (event.breadcrumbs ?? [])
    .filter(({ category }) => category === 'fetch')
    .map(({ data }) => data?.url ?? '');
}

describe('F6 T053 Sentry web: действия гостя', () => {
  beforeEach(async () => {
    window.localStorage.removeItem(STORAGE_KEY);
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ru-RU']);
    await i18n.changeLanguage('ru');
    Sentry.getIsolationScope().clearBreadcrumbs();
    Sentry.getCurrentScope().clearBreadcrumbs();
    events.length = 0;
    requests.length = 0;
  });

  afterEach(() => {
    window.localStorage.removeItem(STORAGE_KEY);
    vi.restoreAllMocks();
    resetWindowLocation();
  });

  it.each<[string, () => Response]>([
    ['204', noContentResponse],
    ['400', () => errorResponse(400, 'VALIDATION_ERROR', [{ path: 'guestName', code: 'too_big' }])],
    ['404', () => errorResponse(404, 'NOT_FOUND')],
    ['409', () => errorResponse(409, 'WISH_ALREADY_RESERVED')],
    ['429', () => errorResponse(429, 'RATE_LIMITED')],
    ['500', () => errorResponse(500, 'INTERNAL_ERROR')],
    [
      'сбой сети',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])(
    'F6 T053 AC-19, US3.10, SC-009, FR-031: G-3 %s — в событии нет названия, имени и токенов',
    async (_title, answer) => {
      let token = '';
      renderPage({
        [GUEST_RESERVE_ROUTE]: (init) => {
          const body = JSON.parse(init?.body as string) as { reservationToken: string };
          token = body.reservationToken;
          return answer();
        },
      });

      await reserve();
      await waitFor(() => {
        expect(requests).toContain(GUEST_RESERVE_ROUTE);
      });
      await settle(50);

      const event = await captureEvent();
      // Интеграция работает: клики, ввод и запрос записаны — иначе проверка пустая.
      expect(categories(event)).toEqual(expect.arrayContaining(['ui.click', 'ui.input', 'fetch']));
      expect(fetchUrls(event)).toContain('/api/public/reservations');
      expectClean(event, [token]);
    },
  );

  it.each<[string, () => Response]>([
    ['200', () => viewResponse(availableView({ title: TITLE }))],
    ['404', () => errorResponse(404, 'NOT_FOUND')],
    ['429', () => errorResponse(429, 'RATE_LIMITED')],
    ['500', () => errorResponse(500, 'INTERNAL_ERROR')],
    [
      'сбой сети',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])(
    'F6 T053 AC-19, US3.10, SC-009: G-4 %s при открытии и после раскрытия блока — в событии нет названия и токенов',
    async (_title, answer) => {
      const own = record();
      seedRecords({ [WISH_ID]: own });
      renderPage({
        [GUEST_RESERVATION_ROUTE]: answer,
        [RESERVED_ROUTE]: () => reservedResponse(WISH_ID),
      });
      await screen.findByText(TITLE);
      await waitFor(() => {
        expect(requests).toContain(GUEST_RESERVATION_ROUTE);
      });

      fireEvent.click(await screen.findByRole('button', { name: label('guest.showTaken') }));
      await settle();
      fireEvent.click(screen.getByRole('button', { name: label('guest.browserList') }));
      await settle(50);

      const event = await captureEvent();
      expect(categories(event)).toEqual(expect.arrayContaining(['ui.click', 'fetch']));
      expect(fetchUrls(event)).toContain('/api/public/reservation');
      expectClean(event, [own.token]);
    },
  );

  it('F6 T053 R-14, S-3: личная ссылка — копирование и скрытие; токена брони в событии нет', async () => {
    renderPage({ [GUEST_RESERVE_ROUTE]: noContentResponse });
    await reserve();
    const field = await screen.findByLabelText<HTMLInputElement>(label('guest.linkLabel'));
    const token = storedRecords()[WISH_ID]?.token ?? '';
    expect(field.value).toContain(token);

    fireEvent.click(field);
    fireEvent.click(screen.getByRole('button', { name: label('guest.copyLink') }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: label('guest.hideLink') }));
    await settle();

    const event = await captureEvent();
    expect(categories(event)).toContain('ui.click');
    expectClean(event, [token]);
  });

  // F6 T077 · отмена G-5 и отмена гостевой брони RS-3 (SC-009, FR-031, R-14, S-3).
  const CANCEL_OUTCOMES: [string, () => Response][] = [
    ['204', noContentResponse],
    ['404', () => errorResponse(404, 'NOT_FOUND')],
    ['429', () => errorResponse(429, 'RATE_LIMITED')],
    ['500', () => errorResponse(500, 'INTERNAL_ERROR')],
    [
      'сбой сети',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ];

  it.each(CANCEL_OUTCOMES)(
    'F6 T077 SC-009, FR-031: «Отменить» на /s после брони, G-5 %s — в событии нет названия, имени и токенов',
    async (_title, answer) => {
      renderPage({ [GUEST_RESERVE_ROUTE]: noContentResponse, [GUEST_CANCEL_ROUTE]: answer });
      await reserve();
      await screen.findByLabelText(label('guest.linkLabel'));
      const token = storedRecords()[WISH_ID]?.token ?? '';

      await cancelReservation(wishRow());
      await waitFor(() => {
        expect(requests).toContain(GUEST_CANCEL_ROUTE);
      });
      await settle(50);

      const event = await captureEvent();
      expect(categories(event)).toEqual(expect.arrayContaining(['ui.click', 'ui.input', 'fetch']));
      expect(fetchUrls(event)).toContain('/api/public/reservation');
      expectClean(event, [token]);
    },
  );

  it.each(CANCEL_OUTCOMES)(
    'F6 T077 SC-009, FR-031: личная ссылка /s/reservation, «Отменить», G-5 %s — в событии нет названия и токена',
    async (_title, answer) => {
      const { token } = record();
      renderPage(
        {
          [GUEST_RESERVATION_ROUTE]: () => viewResponse(availableView({ title: TITLE })),
          [GUEST_CANCEL_ROUTE]: answer,
        },
        `/s/reservation#${token}`,
      );
      await screen.findByText(TITLE);

      await cancelReservation(screen.getByRole('main'));
      await waitFor(() => {
        expect(requests).toContain(GUEST_CANCEL_ROUTE);
      });
      await settle(50);

      const event = await captureEvent();
      expect(categories(event)).toEqual(expect.arrayContaining(['ui.click', 'fetch']));
      expectClean(event, [token]);
    },
  );

  it.each<[string, () => Response]>([
    ['204', noContentResponse],
    ['500', () => errorResponse(500, 'INTERNAL_ERROR')],
  ])(
    'F6 T077 SC-009, R-14: admin отменяет гостевую бронь, RS-3 %s — в событии нет названия и имени гостя',
    async (_title, answer) => {
      const wishlistId = '00000000-0000-4000-8000-000000000f11';
      const route = cancelRoute(GUEST_RESERVATION_ID);
      renderPage(
        {
          'GET /api/me': () => jsonResponse(200, makeMe()),
          [REMINDERS_ROUTE]: remindersHandler(),
          [CHILDREN_ROUTE]: childrenHandler(),
          [`GET /api/shared-wishlists/${wishlistId}`]: wishlistPage,
          [sharedReservationsRoute(wishlistId)]: reservationsHandler(
            takenByGuest(WISH_ID, GUEST_NAME),
          ),
          [route]: answer,
        },
        `/shared/${wishlistId}`,
      );
      fireEvent.click(await screen.findByText(GUEST_NAME));

      await cancelReservation(wishRow());
      await waitFor(() => {
        expect(requests).toContain(route);
      });
      await settle(50);

      const event = await captureEvent();
      expect(categories(event)).toEqual(expect.arrayContaining(['ui.click', 'fetch']));
      expectClean(event, []);
    },
  );
});
