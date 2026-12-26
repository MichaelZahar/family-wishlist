import { z } from 'zod';

import { emailSchema } from '../auth/schemas.js';

// Контракт F10: specs/012-emails/contracts/api.md, EM-1…EM-4, E-14.

export const EMAIL_STATUSES = ['off', 'pending', 'active'] as const;

// `available` — отправка настроена на сервере; `pending` — ждёт подтверждения адреса (FR-001).
export const emailSettingsSchema = z.object({
  available: z.boolean(),
  status: z.enum(EMAIL_STATUSES),
});
export type EmailSettings = z.infer<typeof emailSettingsSchema>;

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

// Часовой пояс устройства (IANA): по нему выбираются дата и час письма (R-MAIL-03).
export const timeZoneSchema = z.string().min(1).max(64).refine(isTimeZone);

export const enableEmailsBodySchema = z.object({ timeZone: timeZoneSchema });
export type EnableEmailsBody = z.infer<typeof enableEmailsBodySchema>;

export const confirmEmailsBodySchema = z.object({ token: z.string().min(1).max(128) });
export type ConfirmEmailsBody = z.infer<typeof confirmEmailsBodySchema>;

export const requestPasswordResetBodySchema = z.object({ email: emailSchema });
export type RequestPasswordResetBody = z.infer<typeof requestPasswordResetBodySchema>;
