import { useEffect } from 'react';

import i18n, { detectLanguage } from '../i18n';
import { useMe } from './use-me';

// FR-028, FR-029: язык интерфейса следует за профилем, без сессии — за браузером.
// Пока `Me` загружается или запрос завершился ошибкой, язык не меняется.
export function useLanguageSync(): void {
  const { status, data } = useMe();
  const target =
    status === 'success' ? (data ? data.profile.language : detectLanguage()) : undefined;

  useEffect(() => {
    if (target !== undefined && i18n.language !== target) void i18n.changeLanguage(target);
  }, [target]);
}
