import type { QueryClient } from '@tanstack/react-query';

import i18n, { detectLanguage } from '../i18n';
import { notifySessionChanged } from './session-channel';
import { meQueryKey } from './use-me';

// Смена сессии в той же вкладке (вход, регистрация, принятие приглашения): кэш всех запросов,
// кроме `me`, удаляется, а не помечается устаревшим — данные прежней сессии новый участник
// не видит даже до ответа нового запроса (FR-031, N-SEC-02). F8: в том числе `['profile', …]`
// своего и детских профилей (specs/007-child-profiles/research.md, R-11).
export function removePreviousSessionCache(queryClient: QueryClient): void {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== meQueryKey[0] });
}

// Сессия завершена действием участника: выход B-2 F1 или удаление себя E-12 F7
// (specs/005-admin-panel/research.md, R-11; AC-9). Данные семьи не остаются гостю, `me` —
// «сессии нет». FR-029 F1: гостю — язык браузера; страницы с сессией размонтируются раньше, чем
// `useLanguageSync` увидит выход, поэтому язык переключается здесь. Переход на `/login` — у
// вызывающего. `clear()` удаляет и данные выбранных профилей `['profile', …]` (F8, R-11, S-5).
// Соседние вкладки узнают о завершении по сигналу (F6, R-13).
export async function endSession(queryClient: QueryClient): Promise<void> {
  notifySessionChanged();
  queryClient.clear();
  queryClient.setQueryData(meQueryKey, null);
  await i18n.changeLanguage(detectLanguage());
}
