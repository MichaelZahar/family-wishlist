import { z } from 'zod';

import { displayNameSchema, displayNameValueSchema } from '../auth/schemas.js';
import {
  wishDescriptionSchema,
  wishImageUrlSchema,
  wishTitleSchema,
  wishUrlSchema,
} from '../wishes/schemas.js';

// Контракт F16: specs/016-gift-notes/contracts/api.md.

// D-64: идей и запомненных имён у профиля.
export const GIFT_NOTE_LIMIT = 200;
export const GIFT_NOTE_NAMES_MAX = 200;
export const GIFT_NOTE_RECIPIENTS_MAX = 20;

/** Ключ сравнения имён без учёта регистра (specs/016-gift-notes/plan.md, R-2; Q-151). */
export function giftNoteNameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase();
}

// Член семьи или введённое имя.
export const giftNoteRecipientInputSchema = z.union([
  z.object({ profileId: z.uuid() }),
  z.object({ name: displayNameSchema }),
]);
export type GiftNoteRecipientInput = z.infer<typeof giftNoteRecipientInputSchema>;

// GN-2 · POST /gift-notes, GN-3 · PUT /gift-notes/:noteId. Поля идеи — правила желания F2 (FR-002).
// Картинка — только вместе со ссылкой, по которой найдена (Q-156).
export const giftNoteInputSchema = z
  .object({
    title: wishTitleSchema,
    description: wishDescriptionSchema,
    url: wishUrlSchema,
    imageUrl: wishImageUrlSchema.nullish().transform((value) => value ?? null),
    recipients: z.array(giftNoteRecipientInputSchema).min(1).max(GIFT_NOTE_RECIPIENTS_MAX),
  })
  .superRefine(({ url, imageUrl }, ctx) => {
    if (url === null && imageUrl !== null) {
      ctx.addIssue({ code: 'custom', path: ['imageUrl'], message: 'Image requires a link' });
    }
  });
export type GiftNoteInput = z.input<typeof giftNoteInputSchema>;

// `profileId: null` — введённое имя.
export const giftNoteRecipientSchema = z.object({
  profileId: z.uuid().nullable(),
  name: displayNameValueSchema,
});
export type GiftNoteRecipient = z.infer<typeof giftNoteRecipientSchema>;

export const giftNoteSchema = z.object({
  id: z.uuid(),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(2000).nullable(),
  url: z.string().min(1).max(2048).nullable(),
  imageUrl: wishImageUrlSchema.nullable(),
  // Пусто — получателя больше нет в семье (Q-153).
  recipients: z.array(giftNoteRecipientSchema).max(GIFT_NOTE_RECIPIENTS_MAX),
  createdAt: z.iso.datetime({ precision: 3 }),
});
export type GiftNote = z.infer<typeof giftNoteSchema>;

// GN-1, GN-7: новые первыми.
export const giftNotesResponseSchema = z.object({
  notes: z.array(giftNoteSchema).max(GIFT_NOTE_LIMIT),
});
export type GiftNotesResponse = z.infer<typeof giftNotesResponseSchema>;

// GN-5: подсказки поля «Кому». Автора среди `members` нет (Q-152).
export const giftNoteRecipientsResponseSchema = z.object({
  members: z.array(z.object({ profileId: z.uuid(), displayName: displayNameValueSchema })),
  names: z.array(z.object({ id: z.uuid(), name: displayNameValueSchema })).max(GIFT_NOTE_NAMES_MAX),
});
export type GiftNoteRecipientsResponse = z.infer<typeof giftNoteRecipientsResponseSchema>;
