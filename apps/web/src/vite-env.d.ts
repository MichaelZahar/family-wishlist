/// <reference types="vite/client" />

interface ImportMetaEnv {
  // D5: Sentry web; без DSN Sentry выключен.
  readonly VITE_SENTRY_DSN?: string;
  readonly VITE_SENTRY_RELEASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
