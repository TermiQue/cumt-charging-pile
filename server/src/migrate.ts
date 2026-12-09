import { database } from './db/database';
import { pileRepository } from './db/pileRepository';
import { createLogger } from './logger';

const log = createLogger('Migrate');

async function run(): Promise<void> {
  await database.init();
  await pileRepository.init();
  log.info('数据库迁移、索引升级与种子数据同步执行完成', {
    mode: database.getStorageMode(),
  });
  await database.close();
}

run().catch((err) => {
  log.fatal('数据库迁移失败', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
