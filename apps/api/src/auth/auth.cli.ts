// Конфигурация только для CLI Better Auth (`pnpm auth:generate`, T007, R-13).
// Генератор читает из неё состав плагинов и тип идентификаторов; к БД не подключается,
// поэтому значения окружения здесь — заглушки, а не настоящие адрес и секрет.
// Логгер не передаётся: Better Auth в этом экземпляре ничего не пишет (R-21). Запросов к API
// генератор не выполняет, поэтому хук `afterAddMember` без контекста профиля здесь не вызывается.
import { createDb } from '../db/client.js';
import { createAuth } from './auth.js';

const { db } = createDb('postgres://cli.invalid/unused');

export const auth = createAuth({
  db,
  config: {
    databaseUrl: 'postgres://cli.invalid/unused',
    appUrl: 'http://localhost',
    betterAuthSecret: 'placeholder-for-schema-generation-only',
    apiPort: 0,
    apiHost: '127.0.0.1',
    trustProxy: false,
    clientIpHeader: undefined,
    webDistDir: undefined,
    sentryWebDsn: undefined,
    isProduction: false,
    linkParseAllowLoopback: false,
    mail: undefined,
    google: undefined,
    anthropicApiKey: undefined,
  },
});
