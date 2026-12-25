import { sharedWishlistPageSchema } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppRoutes } from '../App';
import i18n from '../i18n';
import {
  GUEST_RESERVATION_PATH,
  GUEST_RESERVE_PATH,
  GUEST_RESERVE_ROUTE,
  TOKEN_FORMAT,
} from '../test/guest-reservations';
import { jsonBody, requestsTo, resetWindowLocation, setWindowLocation, text } from '../test/page';
import { settle } from '../test/reminders';
import { jsonResponse, renderWithProviders } from '../test/render';
import { noContentResponse } from '../test/reservations';

// F6 T052 · `/s` без `localStorage` (specs/010-reservations/research.md, R-12: «бронь создаётся,
// токен — в памяти страницы, личная ссылка показана сразу»). Отдельный файл: память модуля
// `guest/reservation-store.ts` живёт до конца файла и попала бы в другие тесты. Данные фиктивные.

const LINK_TOKEN = 'fake-guest-token-AAAAAAAAAAAAAAAAAAAAAAAAAA';
const WISH_ID = '00000000-0000-4000-8000-000000000f21';

describe('GuestWishlistPage /s F6 T052: localStorage недоступен', () => {
  beforeEach(async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ru-RU']);
    await i18n.changeLanguage('ru');
    for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException('denied', 'SecurityError');
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetWindowLocation();
  });

  it('F6 T052 R-12, FR-030: бронь создана; ссылка показана сразу и открывается снова на этой странице', async () => {
    const route = `/s#${LINK_TOKEN}`;
    setWindowLocation(route);
    const page = sharedWishlistPageSchema.parse({
      wishlist: { title: 'Для дома', ownerDisplayName: 'Анна', event: null },
      wishes: [
        {
          id: WISH_ID,
          title: 'Чайник',
          description: null,
          url: null,
          price: null,
          currency: null,
          imageUrl: null,
          store: null,
        },
      ],
      nextCursor: null,
    });
    const { fetchMock } = renderWithProviders(<AppRoutes />, {
      route,
      handlers: {
        'GET /api/public/wishlist': () => jsonResponse(200, page),
        [GUEST_RESERVE_ROUTE]: noContentResponse,
      },
    });
    const button = (name: string) =>
      within(screen.getByRole('main')).findByRole('button', { name });

    fireEvent.click(
      await button(text('ru', 'reservations.reserveLabel').replace('{{title}}', 'Чайник')),
    );
    const input = screen.getByLabelText(text('ru', 'reservations.guest.name'));
    fireEvent.change(input, { target: { value: 'Гость-образец' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);

    const label = text('ru', 'reservations.guest.linkLabel');
    const shown = await screen.findByLabelText<HTMLInputElement>(label);
    const { reservationToken } = jsonBody(requestsTo(fetchMock, 'POST', GUEST_RESERVE_PATH)[0]);
    expect(reservationToken).toMatch(TOKEN_FORMAT);
    const url = `${window.location.origin}/s/reservation#${String(reservationToken)}`;
    expect(shown.value).toBe(url);

    fireEvent.click(await button(text('ru', 'reservations.guest.hideLink')));
    fireEvent.click(await button(text('ru', 'reservations.guest.showLink')));
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe(url);
    });
    await settle();
    expect(requestsTo(fetchMock, 'GET', GUEST_RESERVATION_PATH)).toEqual([]);
  });
});
