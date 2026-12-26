import {
  emailSettingsSchema,
  type EmailSettings,
  type RequestPasswordResetBody,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiFetch } from './client';
import { emailSettingsQueryKey } from './query-keys';

// Письма (specs/012-emails/contracts/api.md, EM-1…EM-4, E-14).

const SETTINGS_PATH = '/api/email-settings';

export function useEmailSettings() {
  return useQuery({
    queryKey: emailSettingsQueryKey,
    queryFn: async () => emailSettingsSchema.parse(await apiFetch<unknown>(SETTINGS_PATH)),
  });
}

// EM-2: часовой пояс — устройства, по нему выбирается время письма (R-MAIL-03).
async function enableEmails(): Promise<EmailSettings> {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  return emailSettingsSchema.parse(
    await apiFetch<unknown>(SETTINGS_PATH, { method: 'PUT', body: { timeZone } }),
  );
}

async function disableEmails(): Promise<void> {
  await apiFetch<undefined>(SETTINGS_PATH, { method: 'DELETE' });
}

export function useSetEmails() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (enabled: boolean) => {
      if (enabled) await enableEmails();
      else await disableEmails();
    },
    // И при ошибке: сервер мог сохранить «ждёт подтверждения» до сбоя отправки.
    onSettled: () => queryClient.invalidateQueries({ queryKey: emailSettingsQueryKey }),
  });
}

export async function confirmEmails(token: string): Promise<void> {
  await apiFetch<undefined>(`${SETTINGS_PATH}/confirm`, { method: 'POST', body: { token } });
}

export async function requestPasswordReset(body: RequestPasswordResetBody): Promise<void> {
  await apiFetch<undefined>('/api/password-reset', { method: 'POST', body });
}
