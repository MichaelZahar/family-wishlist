import { z } from 'zod';

import { CONTROL_CHAR_PATTERN, rejectPattern } from '../wishes/rules.js';

// Контракт F1: specs/001-auth-family/contracts/api.md, «Типы» и «Собственные роуты».
// F7: specs/005-admin-panel/contracts/api.md, «Типы» и «Схемы `packages/shared`».

// --- Типы ---

export const languageSchema = z.enum(['ru', 'en']);
export type Language = z.infer<typeof languageSchema>;

export const roleSchema = z.enum(['admin', 'member']);
export type Role = z.infer<typeof roleSchema>;

// Пробелы по краям обрезаются, регистр приводится к нижнему (FR-005); длина — после обрезки.
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
export type Email = z.infer<typeof emailSchema>;

// Пробелы не обрезаются, состав не проверяется (FR-004).
export const passwordSchema = z.string().min(10).max(128);
export type Password = z.infer<typeof passwordSchema>;

export const displayNameSchema = z.string().trim().min(1).max(80);
export type DisplayName = z.infer<typeof displayNameSchema>;

// Схема ответов (E-2, E-9, F7 Family): без проверки управляющих символов (F7 R-17).
export const familyNameSchema = z.string().trim().min(1).max(80);
export type FamilyName = z.infer<typeof familyNameSchema>;

// Вход E-1 F1 и E-13 F7: + управляющие символы ASCII после обрезки — `invalid_format` (F7 R-17).
export const familyNameInputSchema = familyNameSchema.superRefine(
  rejectPattern(CONTROL_CHAR_PATTERN),
);
export type FamilyNameInput = z.infer<typeof familyNameInputSchema>;

const idSchema = z.uuid();
const dateTimeSchema = z.iso.datetime();
const invitationTokenSchema = z.string().min(1).max(128);
// F7: ISO 8601, UTC, с миллисекундами и `Z` (контракт F7, «Типы», InvitationHistoryItem).
const historyDateTimeSchema = z.iso.datetime({ precision: 3 });
const cursorSchema = z.string().min(1).max(128);

// F7 E-13 — ответ; форма `Me.family`.
export const familySchema = z.object({
  id: idSchema,
  name: familyNameSchema,
});
export type Family = z.infer<typeof familySchema>;

export const meSchema = z.object({
  user: z.object({ id: idSchema, email: emailSchema }),
  profile: z.object({ id: idSchema, displayName: displayNameSchema, language: languageSchema }),
  family: familySchema,
  role: roleSchema,
});
export type Me = z.infer<typeof meSchema>;

export const memberSchema = z.object({
  profileId: idSchema,
  displayName: displayNameSchema,
  role: roleSchema,
});
export type Member = z.infer<typeof memberSchema>;

// Без токена и ссылки (FR-038).
export const invitationSchema = z.object({
  id: idSchema,
  createdAt: dateTimeSchema,
  expiresAt: dateTimeSchema,
});
export type Invitation = z.infer<typeof invitationSchema>;

export const invitationCreatedSchema = invitationSchema.extend({
  url: z.url(),
});
export type InvitationCreated = z.infer<typeof invitationCreatedSchema>;

export const passwordResetLinkSchema = z.object({
  url: z.url(),
  expiresAt: dateTimeSchema,
});
export type PasswordResetLink = z.infer<typeof passwordResetLinkSchema>;

// F7: история приглашений (R-8).
export const INVITATION_STATUSES = ['active', 'used', 'revoked', 'expired'] as const;
export const invitationStatusSchema = z.enum(INVITATION_STATUSES);
export type InvitationStatus = z.infer<typeof invitationStatusSchema>;

export const INVITATION_HISTORY_PAGE_SIZE = 50;

// Без токена, хеша, ссылки, familyId, идентификаторов профилей и email (FR-024).
// `createdByName`, `usedByName` — `null`: профиль удалён (FR-023).
const invitationHistoryBaseSchema = z.object({
  id: idSchema,
  createdAt: historyDateTimeSchema,
  expiresAt: historyDateTimeSchema,
  createdByName: displayNameSchema.nullable(),
});

export const invitationHistoryItemSchema = z.discriminatedUnion('status', [
  invitationHistoryBaseSchema.extend({
    status: z.literal('active'),
    usedAt: z.null(),
    revokedAt: z.null(),
    usedByName: z.null(),
  }),
  invitationHistoryBaseSchema.extend({
    status: z.literal('used'),
    usedAt: historyDateTimeSchema,
    revokedAt: z.null(),
    usedByName: displayNameSchema.nullable(),
  }),
  invitationHistoryBaseSchema.extend({
    status: z.literal('revoked'),
    usedAt: z.null(),
    revokedAt: historyDateTimeSchema,
    usedByName: z.null(),
  }),
  invitationHistoryBaseSchema.extend({
    status: z.literal('expired'),
    usedAt: z.null(),
    revokedAt: z.null(),
    usedByName: z.null(),
  }),
]);
export type InvitationHistoryItem = z.infer<typeof invitationHistoryItemSchema>;

// --- Тела запросов ---

// E-1 · POST /register
export const registerBodySchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  displayName: displayNameSchema,
  familyName: familyNameInputSchema,
  language: languageSchema,
});
export type RegisterBody = z.infer<typeof registerBodySchema>;

// E-3 · PATCH /me — хотя бы одно поле.
export const updateMeBodySchema = z
  .object({
    displayName: displayNameSchema.optional(),
    language: languageSchema.optional(),
  })
  .refine((body) => body.displayName !== undefined || body.language !== undefined, {
    message: 'At least one of displayName, language is required',
  });
export type UpdateMeBody = z.infer<typeof updateMeBodySchema>;

// E-9 · POST /invitations/lookup
export const invitationLookupBodySchema = z.object({
  token: invitationTokenSchema,
});
export type InvitationLookupBody = z.infer<typeof invitationLookupBodySchema>;

// E-10 · POST /invitations/accept
export const invitationAcceptBodySchema = z.object({
  token: invitationTokenSchema,
  email: emailSchema,
  password: passwordSchema,
  displayName: displayNameSchema,
  language: languageSchema,
});
export type InvitationAcceptBody = z.infer<typeof invitationAcceptBodySchema>;

// F7 E-11 · PUT /family/members/:profileId/role
// z.string() перед roleSchema: без поля — `invalid_type`, иное значение — `invalid_value`
// (контракт F7, «Примеры ошибок валидации»); z.enum сам даёт `invalid_value` и на отсутствие.
export const roleInputSchema = z.object({
  role: z.string().pipe(roleSchema),
});
export type RoleInput = z.infer<typeof roleInputSchema>;

// F7 E-13 · PATCH /family
export const familyRenameInputSchema = z.object({
  name: familyNameInputSchema,
});
export type FamilyRenameInput = z.infer<typeof familyRenameInputSchema>;

// F7 E-6 · GET /invitations — query; содержимое курсора проверяет API.
export const invitationHistoryQuerySchema = z.object({
  cursor: cursorSchema.optional(),
});
export type InvitationHistoryQuery = z.infer<typeof invitationHistoryQuerySchema>;

// --- Ответы ---

// E-4 · GET /family/members
export const membersResponseSchema = z.object({
  members: z.array(memberSchema),
});
export type MembersResponse = z.infer<typeof membersResponseSchema>;

// E-6 · GET /invitations — F1; удаляется после перехода API и web на историю (F7 R-10, T042).
export const invitationsResponseSchema = z.object({
  invitations: z.array(invitationSchema),
});
export type InvitationsResponse = z.infer<typeof invitationsResponseSchema>;

// F7 E-6 · GET /invitations — история; `nextCursor: null` — следующей страницы нет.
export const invitationHistoryResponseSchema = z.object({
  invitations: z.array(invitationHistoryItemSchema).max(INVITATION_HISTORY_PAGE_SIZE),
  nextCursor: cursorSchema.nullable(),
});
export type InvitationHistoryResponse = z.infer<typeof invitationHistoryResponseSchema>;

// E-9 · POST /invitations/lookup
export const invitationLookupResponseSchema = z.object({
  familyName: familyNameSchema,
});
export type InvitationLookupResponse = z.infer<typeof invitationLookupResponseSchema>;
