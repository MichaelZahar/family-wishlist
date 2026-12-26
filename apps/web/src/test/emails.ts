import type { EmailSettings } from '@family-wishlist/shared';

import { jsonResponse, type FetchHandler } from './render';

// Заглушка EM-1 (F10): тест, который рендерит `SettingsPage`, ДОЛЖЕН её задать.
export const EMAIL_SETTINGS_ROUTE = 'GET /api/email-settings';

export function emailSettingsHandler(
  settings: EmailSettings = { available: true, status: 'off' },
): FetchHandler {
  return () => jsonResponse(200, settings);
}
