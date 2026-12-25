import { createFeedMaintenance, type FeedMaintenance } from '../modules/feed/maintenance.js';
import { buildLoggerOptions } from '../plugins/errors.js';
import { createTestApp, type TestApp } from './app.js';
import { createTestDb } from './db.js';
import { memoryLog } from './feed-cleanup.js';

// Приложение с настоящей очисткой ленты F14 (specs/009-updates-feed/research.md, R-11). У очистки свой
// пул: `pauseTransaction(cleanupDb, …)` останавливает только её пачки, запросы приложения идут без
// изменений. Журнал — общий, в памяти, как его пишет приложение.
export type MaintainedApp = TestApp & {
  maintenance: FeedMaintenance;
  cleanupDb: TestApp['db'];
  log: ReturnType<typeof memoryLog>;
};

export async function createMaintainedApp(): Promise<MaintainedApp> {
  const cleanup = createTestDb();
  const log = memoryLog();
  // Журнал создаёт приложение, которому уже нужна очистка: обращение — в момент записи, как в server.ts.
  const target: { app?: TestApp['app'] } = {};
  const maintenance = createFeedMaintenance({
    db: cleanup.db,
    log: {
      error: (details, message) => {
        target.app?.log.error(details, message);
      },
    },
  });
  const ctx = await createTestApp(
    { logger: { ...buildLoggerOptions(), stream: log.stream } },
    { feedMaintenance: maintenance },
  );
  target.app = ctx.app;

  return {
    ...ctx,
    maintenance,
    cleanupDb: cleanup.db,
    log,
    close: async () => {
      await maintenance.stop();
      await ctx.close();
      await cleanup.pool.end();
    },
  };
}
