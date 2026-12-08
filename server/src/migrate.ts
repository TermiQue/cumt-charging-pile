import { pileRepository } from './db/pileRepository';
import { createLogger } from './logger';

const log = createLogger('Migrate');

async function run(): Promise<void> {
  await pileRepository.init();
  log.info('数据库迁移与种子数据写入执行完成', { mode: pileRepository.getStorageMode() });
  await pileRepository.close();
}

run().catch((err) => {
  log.fatal('数据库迁移失败', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
