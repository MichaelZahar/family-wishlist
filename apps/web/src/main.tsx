import { init } from '@sentry/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { announceGoogleSignIn } from './api/google';
import { App } from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import './i18n';
import { buildSentryOptions } from './observability/sentry-options';
import './styles.css';

// D5: Sentry — до рендера и только при заданном `VITE_SENTRY_DSN`.
const sentryOptions = buildSentryOptions(import.meta.env);
if (sentryOptions) init(sentryOptions);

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
