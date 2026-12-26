import {
  giftNoteRecipientsResponseSchema,
  giftNoteSchema,
  giftNotesResponseSchema,
  type GiftNote,
  type GiftNoteInput,
  type GiftNoteRecipientsResponse,
  type GiftNotesResponse,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { apiFetch, isNotFoundError } from './client';
import {
  giftNoteListQueryKey,
  giftNoteRecipientsQueryKey,
  giftNotesQueryKey,
  wishlistGiftNotesQueryKey,
} from './query-keys';

// Идеи подарков (specs/016-gift-notes/contracts/api.md, GN-1…GN-7). Всегда вошедшего взрослого:
// выбранный профиль в запрос не передаётся (Q-150).

const NOTES_PATH = '/api/gift-notes';

function notePath(noteId: string): string {
  return `${NOTES_PATH}/${encodeURIComponent(noteId)}`;
}

async function fetchNotes(path: string): Promise<GiftNotesResponse> {
  return giftNotesResponseSchema.parse(await apiFetch<unknown>(path));
}

async function fetchRecipients(): Promise<GiftNoteRecipientsResponse> {
  return giftNoteRecipientsResponseSchema.parse(
    await apiFetch<unknown>(`${NOTES_PATH}/recipients`),
  );
}

function invalidateGiftNotes(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: giftNotesQueryKey });
}

// GN-1: новые первыми.
export function useGiftNotes() {
  return useQuery({ queryKey: giftNoteListQueryKey, queryFn: () => fetchNotes(NOTES_PATH) });
}

// GN-5: подсказки поля «Кому».
export function useGiftNoteRecipients() {
  return useQuery({ queryKey: giftNoteRecipientsQueryKey, queryFn: fetchRecipients });
}

// GN-7: идеи для владельца вишлиста.
export function useWishlistGiftNotes(wishlistId: string) {
  return useQuery({
    queryKey: wishlistGiftNotesQueryKey(wishlistId),
    queryFn: () => fetchNotes(`${NOTES_PATH}/for-wishlist/${encodeURIComponent(wishlistId)}`),
  });
}

// GN-2 без `noteId`, GN-3 с ним. Ответ сразу попадает в список: форма изменения берёт идею из него.
export function useSaveGiftNote(noteId?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: GiftNoteInput): Promise<GiftNote> =>
      giftNoteSchema.parse(
        noteId === undefined
          ? await apiFetch<unknown>(NOTES_PATH, { method: 'POST', body })
          : await apiFetch<unknown>(notePath(noteId), { method: 'PUT', body }),
      ),
    onSuccess: (saved) => {
      queryClient.setQueryData<GiftNotesResponse>(
        giftNoteListQueryKey,
        (current) =>
          current && {
            notes:
              noteId === undefined
                ? [saved, ...current.notes]
                : current.notes.map((note) => (note.id === noteId ? saved : note)),
          },
      );
      invalidateGiftNotes(queryClient);
    },
    // Получателя удалили из семьи: подсказки устарели.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: giftNoteRecipientsQueryKey });
    },
  });
}

// GN-4. `404` — идея уже удалена в другой вкладке: итог тот же.
export function useDeleteGiftNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (noteId: string) => deleteQuietly(notePath(noteId)),
    onSuccess: (_data, noteId) => {
      queryClient.setQueryData<GiftNotesResponse>(
        giftNoteListQueryKey,
        (current) => current && { notes: current.notes.filter((note) => note.id !== noteId) },
      );
      invalidateGiftNotes(queryClient);
    },
  });
}

// GN-6. Идеи с этим именем не меняются.
export function useForgetGiftNoteName() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (nameId: string) =>
      deleteQuietly(`${NOTES_PATH}/names/${encodeURIComponent(nameId)}`),
    onSuccess: (_data, nameId) => {
      queryClient.setQueryData<GiftNoteRecipientsResponse>(
        giftNoteRecipientsQueryKey,
        (current) =>
          current && { ...current, names: current.names.filter((name) => name.id !== nameId) },
      );
      void queryClient.invalidateQueries({ queryKey: giftNoteRecipientsQueryKey });
    },
  });
}

async function deleteQuietly(path: string): Promise<void> {
  try {
    await apiFetch<undefined>(path, { method: 'DELETE' });
  } catch (error) {
    if (!isNotFoundError(error)) throw error;
  }
}
