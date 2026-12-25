import { useEffect } from 'react';

import i18n, { detectLanguage } from './index';

// Язык интерфейса гостевых страниц — браузера (F5 FR-031): `ru`, `en`, иначе `en`.
export function useBrowserLanguage(): void {
  useEffect(() => {
    const language = detectLanguage();
    if (i18n.language !== language) void i18n.changeLanguage(language);
  }, []);
}
