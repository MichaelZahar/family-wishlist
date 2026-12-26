import { init } from '@sentry/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { announceGoogleSignIn } from './api/google';
import { App } from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import './i18n';
import { buildSentryOptions } from './observability/sentry-options';
import { listenForInstallPrompt } from './pwa/install';
import { registerServiceWorker } from './pwa/register';
import '@fontsource-variable/nunito/wght.css';
import './styles.css';

// D5: Sentry — до рендера и только при заданном `VITE_SENTRY_DSN`.
const sentryOptions = buildSentryOptions(import.meta.env);
if (sentryOptions) init(sentryOptions);

// F11 (specs/013-pwa/plan.md, R-7): событие установки приходит один раз, до открытия настроек.
listenForInstallPrompt();
registerServiceWorker();

const root = document.getElementById('root');

if (!root) {
  throw new Error('Не найден элемент #root');
}

announceGoogleSignIn();

createRoot(root).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
