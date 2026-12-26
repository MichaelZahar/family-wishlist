import { z } from 'zod';

// Контракт F13: specs/014-google-sign-in/contracts/api.md, GO-1…GO-4, B-5.

// `available` — вход через Google настроен на сервере; `linked` — Google привязан к аккаунту
// сессии, без сессии — `false`.
export const googleStatusSchema = z.object({
  available: z.boolean(),
  linked: z.boolean(),
});
export type GoogleStatus = z.infer<typeof googleStatusSchema>;

// Адрес страницы входа Google: web переходит по нему сам.
export const googleRedirectSchema = z.object({ url: z.url({ protocol: /^https$/ }) });
export type GoogleRedirect = z.infer<typeof googleRedirectSchema>;

// Итог возврата из Google — параметр `google` адреса страницы web.
export const GOOGLE_RESULT_PARAM = 'google';
export const GOOGLE_SIGNED_IN = 'signed_in';
export const googleErrorSchema = z.enum(['not_linked', 'other_email', 'failed']);
export type GoogleError = z.infer<typeof googleErrorSchema>;
