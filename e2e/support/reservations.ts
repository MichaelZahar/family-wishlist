import { expect, type Page } from '@playwright/test';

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
