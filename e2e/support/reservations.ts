import { expect, type BrowserContext, type Page } from '@playwright/test';

import { LANGUAGE } from './app.ts';
import { translate, type Language } from './i18n.ts';

// Брони F6 (specs/010-reservations/contracts/api.md, SH-3, RS-1, RS-3).

// Доступные имена кнопок строки: «Забронировать: {название}», «Отменить бронь: {название}».
export function reserveLabel(title: string, language: Language = LANGUAGE): string {
  return translate(language, 'reservations.reserveLabel').replace('{{title}}', title);
}

export function cancelLabel(title: string, language: Language = LANGUAGE): string {
  return translate(language, 'reservations.cancelLabel').replace('{{title}}', title);
}

// RS-1 `POST /api/reservations`: бронь участника как подготовка; страница открыта на адресе
// приложения. Бронь через UI проверяют US1 и US4.
export async function reserveViaApi(page: Page, wishId: string) {
  const status = await page.evaluate(async (id) => {
    const response = await fetch('/api/reservations', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wishId: id }),
    });
    return response.status;
  }, wishId);
  expect(status, 'ответ RS-1 `POST /api/reservations`').toBe(204);
}

// Идентификатор своей брони желания — из SH-3: RS-1 его не отдаёт.
export async function ownReservationIdViaApi(
  page: Page,
  wishlistId: string,
  wishId: string,
): Promise<string> {
  const result = await page.evaluate(async (id) => {
    const response = await fetch(`/api/shared-wishlists/${encodeURIComponent(id)}/reservations`, {
      credentials: 'include',
    });
    const body: unknown = await response.json();
    return { status: response.status, body };
  }, wishlistId);
  expect(result.status, 'ответ SH-3').toBe(200);
  const { reservations } = result.body as {
    reservations: { wishId: string; state: string; reservationId?: string }[];
  };
  const own = reservations.find((item) => item.wishId === wishId && item.state === 'mine');
  if (own?.reservationId === undefined) throw new Error('SH-3: своей брони желания нет');
  return own.reservationId;
}

// RS-3 по идентификатору: очистка брони в любом состоянии, в том числе подаренной (F9, FR-032), когда
// вишлист уже удалён или закрыт. `404` — бронь уже снята.
export async function cancelReservationsViaApi(page: Page, reservationIds: readonly string[]) {
  for (const reservationId of reservationIds) {
    const status = await page.evaluate(
      async (path) => (await fetch(path, { method: 'DELETE', credentials: 'include' })).status,
      `/api/reservations/${encodeURIComponent(reservationId)}`,
    );
    expect([204, 404], 'ответ RS-3 `DELETE /api/reservations/:reservationId`').toContain(status);
  }
}

// Очистка в конце сценария: SH-3 → RS-3 своих броней вишлиста. Вызывается до удаления вишлиста:
// бронь переживает удаление вишлиста (D-41) и осталась бы в «Мои брони» участника. `404` SH-3 —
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
