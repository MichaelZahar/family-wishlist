import { z } from 'zod';

import { displayNameSchema, familyNameInputSchema, familySchema } from '../auth/schemas.js';

// Контракт F12: specs/015-multiple-families/contracts/api.md.

// R-FAM-07: семей на аккаунт.
export const FAMILIES_MAX = 10;

// FM-1 · GET /families. Верхней границы в схеме нет: ответ не должен падать на лишней строке.
export const familiesResponseSchema = z.object({
  families: z.array(familySchema),
});
export type FamiliesResponse = z.infer<typeof familiesResponseSchema>;

// FM-2 · POST /families
export const familyCreateInputSchema = z.object({
  name: familyNameInputSchema,
  displayName: displayNameSchema,
});
export type FamilyCreateInput = z.infer<typeof familyCreateInputSchema>;

// FM-3 · PUT /families/open
export const familyOpenInputSchema = z.object({
  familyId: z.uuid(),
});
export type FamilyOpenInput = z.infer<typeof familyOpenInputSchema>;

// FM-4 · POST /families/join
export const familyJoinInputSchema = z.object({
  token: z.string().min(1).max(128),
  displayName: displayNameSchema,
});
export type FamilyJoinInput = z.infer<typeof familyJoinInputSchema>;
