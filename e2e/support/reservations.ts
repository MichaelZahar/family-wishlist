import { expect, type BrowserContext, type Page } from '@playwright/test';

import { t } from './app.ts';

// Брони F6 (specs/010-reservations/contracts/api.md, SH-3, RS-1, RS-3).

// Доступные имена кнопок строки: «Забронировать: {название}», «Отменить бронь: {название}».
export function reserveLabel(title: string): string {
  return t('reservations.reserveLabel').replace('{{title}}', title);
}

export function cancelLabel(title: string): string {
  return t('reservations.cancelLabel').replace('{{title}}', title);
}

// Очистка в конце сценария: SH-3 → RS-3 своих броней вишлиста. Вызывается до удаления вишлиста:
// бронь переживает и вишлист, и желание (D-03) и осталась бы в «Мои брони» участника. `404` SH-3 —
// вишлист не создан или не открыт, `404` RS-3 — бронь уже отменена. Страница открыта на адресе
// приложения: без `Origin` RS-3 отвечает `403`.
export async function cancelOwnReservationsViaApi(page: Page, wishlistId: string) {
  const statuses = await page.evaluate(async (id) => {
    const response = await fetch(`/api/shared-wishlists/${encodeURIComponent(id)}/reservations`, {
      credentials: 'include',
    });
    if (response.status !== 200) return { list: response.status, cancelled: [] };
    const body = (await response.json()) as {
      reservations: { state: string; reservationId?: string }[];
    };
    const cancelled: number[] = [];
    for (const { state, reservationId } of body.reservations) {
      if (state !== 'mine' || reservationId === undefined) continue;
      const result = await fetch(`/api/reservations/${encodeURIComponent(reservationId)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      cancelled.push(result.status);
    }
    return { list: 200, cancelled };
  }, wishlistId);
  expect([200, 404], 'ответ SH-3').toContain(statuses.list);
  for (const status of statuses.cancelled) {
    expect([204, 404], 'ответ RS-3 `DELETE /api/reservations/:reservationId`').toContain(status);
  }
}

// Очистка броней, которых SH-3 уже не показывает (доступ отозван): RS-2 → RS-3 по части названия,
// уникальной для запуска. Брони других сценариев того же участника не затрагиваются.
export async function cancelMyReservationsViaApi(page: Page, titlePart: string) {
  const statuses = await page.evaluate(async (part) => {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string =
        cursor === null
          ? '/api/reservations'
          : `/api/reservations?cursor=${encodeURIComponent(cursor)}`;
      const response = await fetch(url, { credentials: 'include' });
      if (response.status !== 200) return { list: response.status, cancelled: [] };
      const body = (await response.json()) as {
        reservations: { id: string; title: string }[];
        nextCursor: string | null;
      };
      ids.push(
        ...body.reservations.filter(({ title }) => title.includes(part)).map(({ id }) => id),
      );
      cursor = body.nextCursor;
    } while (cursor !== null);
    const cancelled: number[] = [];
    for (const id of ids) {
      const result = await fetch(`/api/reservations/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      cancelled.push(result.status);
    }
    return { list: 200, cancelled };
  }, titlePart);
  expect(statuses.list, 'ответ RS-2 `GET /api/reservations`').toBe(200);
  for (const status of statuses.cancelled) {
    expect([204, 404], 'ответ RS-3 `DELETE /api/reservations/:reservationId`').toContain(status);
  }
}

// Запросы G-1…G-5 контекста по порядку (research.md, R-16): общий лимит — 60 в минуту на IP.
// Токенов в списке нет: адрес их не содержит, заголовки не читаются (C14).
const GUEST_REQUESTS: Record<string, string> = {
  'GET /api/public/wishlist': 'G-1',
  'GET /api/public/wishlist/reserved': 'G-2',
  'POST /api/public/reservations': 'G-3',
  'GET /api/public/reservation': 'G-4',
  'DELETE /api/public/reservation': 'G-5',
};

export function recordGuestRequests(context: BrowserContext): string[] {
  const requests: string[] = [];
  context.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith('/api/public/')) return;
    const key = `${request.method()} ${pathname}`;
    requests.push(GUEST_REQUESTS[key] ?? key);
  });
  return requests;
}
