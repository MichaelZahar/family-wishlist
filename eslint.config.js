import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const OUTBOUND_ONLY =
  'Исходящий доступ к сети — только в apps/api/src/outbound/ (конституция V, F3 R-23, L-1).';

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/node_modules/',
    '**/coverage/',
    'docs/',
    'playwright-report/',
    'test-results/',
  ]),

  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
    },
  },

  // JS-конфиги не входят ни в один tsconfig — правила с типами для них отключены.
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },

  // F11: service worker и страница «Нет подключения» — без сборки, выполняются в браузере.
  {
    files: ['apps/web/public/**/*.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.serviceworker } },
  },

  {
    files: ['apps/api/**/*.ts', 'scripts/**/*.ts', 'e2e/**/*.ts', '*.ts'],
    languageOptions: { globals: globals.node },
  },

  // F3 L-1 (R-23): сетевые модули и глобалы в API — только в `apps/api/src/outbound/`.
  // Основной рубеж — статический тест `apps/api/src/outbound/outbound-only.test.ts`.
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/outbound/**', '**/*.test.ts', 'apps/api/src/test/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...['http', 'https', 'http2', 'tls', 'dns', 'dgram', 'child_process', 'undici'].flatMap(
              (name) =>
                [name, `node:${name}`].map((path) => ({ name: path, message: OUTBOUND_ONLY })),
            ),
            ...['net', 'node:net'].map((name) => ({
              name,
              allowImportNames: ['isIP', 'isIPv4', 'isIPv6', 'BlockList'],
              allowTypeImports: true,
              message: OUTBOUND_ONLY,
            })),
            // ADR-020: Claude — только через `outbound/page-reader.ts`, иначе запрос минует пределы.
            { name: '@anthropic-ai/sdk', message: OUTBOUND_ONLY },
            // L-5: `createRequire` обходит запрет импортов.
            ...['module', 'node:module'].map((name) => ({
              name,
              importNames: ['createRequire'],
              message: OUTBOUND_ONLY,
            })),
          ],
          patterns: [
            {
              regex: '^(node:)?(http|https|http2|net|tls|dns|dgram|child_process)/|^undici/',
              message: OUTBOUND_ONLY,
            },
            { group: ['**/test/**'], message: 'Рабочий код не импортирует src/test.' },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...['fetch', 'WebSocket', 'EventSource'].map((name) => ({ name, message: OUTBOUND_ONLY })),
      ],
      // L-5: обходы запрета через `process.getBuiltinModule` и свойства глобального объекта.
      'no-restricted-properties': [
        'error',
        { object: 'process', property: 'getBuiltinModule', message: OUTBOUND_ONLY },
        ...['globalThis', 'global'].flatMap((object) =>
          ['fetch', 'WebSocket', 'EventSource'].map((property) => ({
            object,
            property,
            message: OUTBOUND_ONLY,
          })),
        ),
      ],
    },
  },

  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
    languageOptions: { globals: globals.browser },
  },

  prettier,
);
