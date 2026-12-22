import { z } from 'zod';

import { displayNameSchema, displayNameValueSchema } from '../auth/schemas.js';

// Контракт F8: specs/007-child-profiles/contracts/api.md, «Типы» и «Схемы `packages/shared`»;
// research.md, R-1, R-4, R-10. Имена входа — displayNameSchema F1 без копии; имена ответов —
// displayNameValueSchema без .transform() и .overwrite() (F5 R-16). Схемы ответов — z.object:
// поля вне схемы сериализатор отбрасывает (FR-035, C13).

// R-CHD-07, FR-005: детских профилей в семье.
export const CHILD_PROFILES_MAX = 20;

// Управляющий детского профиля, текущее имя (R-10).
export const childProfileManagerSchema = z.object({
  profileId: z.uuid(),
  displayName: displayNameValueSchema,
});
export type ChildProfileManager = z.infer<typeof childProfileManagerSchema>;

// Ответ CH-2, CH-3, CH-4. `manager` не бывает null (R-CHD-06).
export const childProfileSchema = z.object({
  id: z.uuid(),
  displayName: displayNameValueSchema,
  manager: childProfileManagerSchema,
});
export type ChildProfile = z.infer<typeof childProfileSchema>;

// Ответ CH-1.
export const childProfilesResponseSchema = z.object({
  children: z.array(childProfileSchema).max(CHILD_PROFILES_MAX),
});
export type ChildProfilesResponse = z.infer<typeof childProfilesResponseSchema>;

// Тело CH-2.
export const childProfileCreateInputSchema = z.object({
  displayName: displayNameSchema,
  managerProfileId: z.uuid(),
});
export type ChildProfileCreateInput = z.infer<typeof childProfileCreateInputSchema>;

// Тело CH-3.
export const childProfileRenameInputSchema = z.object({
  displayName: displayNameSchema,
});
export type ChildProfileRenameInput = z.infer<typeof childProfileRenameInputSchema>;

// Тело CH-4.
export const childProfileManagerInputSchema = z.object({
  managerProfileId: z.uuid(),
});
export type ChildProfileManagerInput = z.infer<typeof childProfileManagerInputSchema>;
