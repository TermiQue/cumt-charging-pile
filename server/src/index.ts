import cors from 'cors';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { config } from './config';
import { pileRepository } from './db/pileRepository';
import { createLogger } from './logger';
import { apiRouter } from './routes/api';

const log = createLogger('Server');

async function bootstrap(): Promise<void> {
  await pileRepository.init();

  const app = express();
  app.disable('x-powered-by');
  app.use(cors());
  app.use(express.json({ limit: '64kb' }));

  app.use((req, res, next) => {
    const t0 = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - t0;
      if (req.path.startsWith('/api')) {
        log.debug(`${req.method} ${req.path} -> ${res.statusCode}`, { durationMs: ms });
      }
    });
    next();
  });

  app.use('/api', apiRouter);

  if (fs.existsSync(config.staticClientDir)) {
    app.use(express.static(config.staticClientDir, { maxAge: '1h', index: 'index.html' }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.join(config.staticClientDir, 'index.html'));
    });
  }

  const server = app.listen(config.port, config.host, () => {
    log.info('拉煤车主 Tool 后端服务启动成功', {
      url: `http://${config.host}:${config.port}`,
      storage: pileRepository.getStorageMode(),
      maxUpstreamConcurrency: config.upstream.maxConcurrency,
      maxLazyBatchSize: config.upstream.maxLazyBatchSize,
    });
  });

  const shutdown = async (signal: string) => {
    log.info(`收到 ${signal} 信号，准备优雅关闭服务`);
    server.close(async () => {
      await pileRepository.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  log.fatal('服务启动崩溃', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
