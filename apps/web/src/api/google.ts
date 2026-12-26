import {
  GOOGLE_RESULT_PARAM,
  GOOGLE_SIGNED_IN,
  googleErrorSchema,
  googleRedirectSchema,
  googleStatusSchema,
  type GoogleError,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { notifySessionChanged } from '../auth/session-channel';
import { apiFetch } from './client';
import { leaveTo } from './leave';
import { googleStatusQueryKey } from './query-keys';

// Вход через Google (specs/014-google-sign-in/contracts/api.md, GO-1…GO-4).

export function useGoogleStatus() {
  return useQuery({
    queryKey: googleStatusQueryKey,
    queryFn: async () => googleStatusSchema.parse(await apiFetch<unknown>('/api/google')),
  });
}

// GO-2, GO-3: сервер отдаёт адрес страницы Google, браузер уходит на неё целиком.
// Второй запрос до ухода заменил бы cookie состояния, и возврат по первому адресу не прошёл бы:
// двойное нажатие отсекает `inFlight`, раньше перерисовки кнопки.
export function useGoToGoogle(action: 'sign-in' | 'link') {
  const inFlight = useRef(false);
  const mutation = useMutation({
    mutationFn: async () => {
      const response = await apiFetch<unknown>(`/api/google/${action}`, { method: 'POST' });
      leaveTo(googleRedirectSchema.parse(response).url);
    },
    onError: () => {
      inFlight.current = false;
    },
  });

  return {
    error: mutation.error,
    reset: mutation.reset,
    busy: mutation.isPending || mutation.isSuccess,
    go: () => {
      if (inFlight.current) return;
      inFlight.current = true;
      mutation.mutate();
    },
  };
}

export function useUnlinkGoogle() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => apiFetch<undefined>('/api/google/link', { method: 'DELETE' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: googleStatusQueryKey }),
  });
}

// Отказ из адреса возврата. Параметр убирается из адреса: обновление страницы отказ не повторяет.
export function useGoogleError(): GoogleError | undefined {
  const [params, setParams] = useSearchParams();
  const [error] = useState(() => googleErrorSchema.safeParse(params.get(GOOGLE_RESULT_PARAM)).data);
  const present = params.has(GOOGLE_RESULT_PARAM);

  useEffect(() => {
    if (!present) return;
    setParams(
      (current) => {
        current.delete(GOOGLE_RESULT_PARAM);
        return current;
      },
      { replace: true },
    );
  }, [present, setParams]);

  return error;
}

// Вход через Google завершается загрузкой страницы, а не ответом на запрос: сигнал соседним
// вкладкам (F6 R-13) уходит при её старте, до рендера.
export function announceGoogleSignIn(): void {
  const url = new URL(window.location.href);
  if (url.searchParams.get(GOOGLE_RESULT_PARAM) !== GOOGLE_SIGNED_IN) return;

  url.searchParams.delete(GOOGLE_RESULT_PARAM);
  window.history.replaceState(window.history.state, '', url);
  notifySessionChanged();
}
