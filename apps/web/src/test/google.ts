import type { GoogleStatus } from '@family-wishlist/shared';

import { jsonResponse, type FetchHandler } from './render';

// Заглушка GO-1 (F13): тест, который рендерит `LoginPage` или `SettingsPage`, ДОЛЖЕН её задать.
export const GOOGLE_STATUS_ROUTE = 'GET /api/google';

export function googleStatusHandler(
  status: GoogleStatus = { available: false, linked: false },
): FetchHandler {
  return () => jsonResponse(200, status);
}
