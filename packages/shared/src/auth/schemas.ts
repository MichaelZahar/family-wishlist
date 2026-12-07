import { z } from 'zod';

import { stripInvisible } from '../text/invisible.js';

// Контракт F1: specs/001-auth-family/contracts/api.md, «Типы» и «Собственные роуты».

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

// Тела E-1, E-3, E-10. F5 R-16, FR-043…FR-045: удаление символов FR-043 → обрезка → 1…80.
export const displayNameSchema = z.string().overwrite(stripInvisible).trim().min(1).max(80);
export type DisplayName = z.infer<typeof displayNameSchema>;

// Поле ответов (meSchema, memberSchema): без обрезки и удаления — строки до F5 отдаются
// как есть, проверки при .encode значение не меняют (F5 R-16).
export const displayNameValueSchema = z.string().min(1).max(80);

export const familyNameSchema = z.string().trim().min(1).max(80);
export type FamilyName = z.infer<typeof familyNameSchema>;

const idSchema = z.uuid();
const dateTimeSchema = z.iso.datetime();
const invitationTokenSchema = z.string().min(1).max(128);

export const meSchema = z.object({
  user: z.object({ id: idSchema, email: emailSchema }),
  profile: z.object({
    id: idSchema,
    displayName: displayNameValueSchema,
    language: languageSchema,
  }),
  family: z.object({ id: idSchema, name: familyNameSchema }),
  role: roleSchema,
});
export type Me = z.infer<typeof meSchema>;

export const memberSchema = z.object({
  profileId: idSchema,
  displayName: displayNameValueSchema,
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

// --- Тела запросов ---

// E-1 · POST /register
export const registerBodySchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  displayName: displayNameSchema,
  familyName: familyNameSchema,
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

// --- Ответы ---

// E-4 · GET /family/members
export const membersResponseSchema = z.object({
  members: z.array(memberSchema),
});
export type MembersResponse = z.infer<typeof membersResponseSchema>;

// E-6 · GET /invitations
export const invitationsResponseSchema = z.object({
  invitations: z.array(invitationSchema),
});
export type InvitationsResponse = z.infer<typeof invitationsResponseSchema>;

// E-9 · POST /invitations/lookup
export const invitationLookupResponseSchema = z.object({
  familyName: familyNameSchema,
});
export type InvitationLookupResponse = z.infer<typeof invitationLookupResponseSchema>;
