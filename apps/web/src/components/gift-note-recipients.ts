import {
  displayNameSchema,
  GIFT_NOTE_RECIPIENTS_MAX,
  giftNoteNameKey,
  type GiftNoteRecipient,
  type GiftNoteRecipientInput,
  type GiftNoteRecipientsResponse,
} from '@family-wishlist/shared';

// Поле «Кому» (specs/016-gift-notes/spec.md, US2): состав получателей и подсказки. Чистые функции.

export type RecipientErrorKey =
  | 'giftNotes.recipients.errors.required'
  | 'giftNotes.recipients.errors.name'
  | 'giftNotes.recipients.errors.tooMany'
  | 'giftNotes.recipients.errors.unavailable';

export const NO_SUGGESTIONS: GiftNoteRecipientsResponse = { members: [], names: [] };

export function recipientKey({ profileId, name }: GiftNoteRecipient): string {
  return profileId === null ? `name:${giftNoteNameKey(name)}` : `profile:${profileId}`;
}

export function toRecipientInput({ profileId, name }: GiftNoteRecipient): GiftNoteRecipientInput {
  return profileId === null ? { name } : { profileId };
}

export interface AddResult {
  recipients: GiftNoteRecipient[];
  // Текст, который остался в поле: недописанный или с ошибкой.
  rest: string;
  error: RecipientErrorKey | null;
}

export function addRecipient(
  recipients: GiftNoteRecipient[],
  recipient: GiftNoteRecipient,
): AddResult {
  const key = recipientKey(recipient);
  if (recipients.some((item) => recipientKey(item) === key)) {
    return { recipients, rest: '', error: null };
  }
  if (recipients.length >= GIFT_NOTE_RECIPIENTS_MAX) {
    return { recipients, rest: '', error: 'giftNotes.recipients.errors.tooMany' };
  }
  return { recipients: [...recipients, recipient], rest: '', error: null };
}

// Введённое имя: единственный член семьи с таким именем — он сам, иначе текст (US2, сценарий 4).
function typedRecipient(name: string, { members }: GiftNoteRecipientsResponse): GiftNoteRecipient {
  const key = giftNoteNameKey(name);
  const [member, another] = members.filter((item) => giftNoteNameKey(item.displayName) === key);
  return member && !another
    ? { profileId: member.profileId, name: member.displayName }
    : { profileId: null, name };
}

// Имена через запятую; пустые пропускаются. На первой ошибке остаток возвращается в поле.
export function addTyped(
  recipients: GiftNoteRecipient[],
  text: string,
  suggestions: GiftNoteRecipientsResponse,
): AddResult {
  const parts = text.split(',');
  let current = recipients;
  for (const [index, part] of parts.entries()) {
    if (part.trim() === '') continue;
    const name = displayNameSchema.safeParse(part);
    const result: AddResult = name.success
      ? addRecipient(current, typedRecipient(name.data, suggestions))
      : { recipients: current, rest: '', error: 'giftNotes.recipients.errors.name' };
    if (result.error) {
      return { ...result, rest: parts.slice(index).join(',').trim() };
    }
    current = result.recipients;
  }
  return { recipients: current, rest: '', error: null };
}

// Подсказки без выбранных: члены семьи, затем прежние имена. Имя, как у члена семьи, — он сам.
export function filterSuggestions(
  { members, names }: GiftNoteRecipientsResponse,
  recipients: readonly GiftNoteRecipient[],
  text: string,
): GiftNoteRecipient[] {
  const selected = new Set(recipients.map(recipientKey));
  const memberNames = new Set(members.map(({ displayName }) => giftNoteNameKey(displayName)));
  const query = giftNoteNameKey(text.trim());
  return [
    ...members.map(({ profileId, displayName }) => ({ profileId, name: displayName })),
    ...names
      .filter(({ name }) => !memberNames.has(giftNoteNameKey(name)))
      .map(({ name }) => ({ profileId: null, name })),
  ].filter(
    (item) => !selected.has(recipientKey(item)) && giftNoteNameKey(item.name).includes(query),
  );
}
