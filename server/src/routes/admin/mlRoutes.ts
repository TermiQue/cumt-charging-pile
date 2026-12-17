import { Response, Router } from 'express';
import { RowDataPacket } from 'mysql2/promise';
import { adminRepository } from '../../db/adminRepository';
import { database } from '../../db/database';
import { createLogger } from '../../logger';
import { AdminAuthenticatedRequest } from '../../middleware/adminAuthMiddleware';
import { mlTelemetryService } from '../../services/mlTelemetryService';
import { sendHttpError } from '../../utils/http';
import { csvEscapeCell } from './helpers';

const log = createLogger('AdminAPI');
export const adminMlRoutes = Router();

const ML_EXPORT_TABLES: Record<string, { sqlTable: string; timeColumn: string }> = {
  sessions: { sqlTable: 'ml_visit_sessions', timeColumn: 'started_at' },
  requests: { sqlTable: 'ml_request_traces', timeColumn: 'created_at' },
  events: { sqlTable: 'ml_behavior_events', timeColumn: 'created_at' },
  supply: { sqlTable: 'ml_pile_supply_snapshots', timeColumn: 'sampled_at' },
};

function waitForDrainOrClose(res: Response): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve(true);
    };
    const onClose = () => {
      cleanup();
      resolve(false);
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onClose);
  });
}

adminMlRoutes.get('/ml/summary', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    await mlTelemetryService.flushAll();
    const pending = mlTelemetryService.getPendingQueueStatus();
    const analytics = await adminRepository.getMlSummaryAnalytics();

    if (!analytics) {
      res.json({
        counts: {
          visitSessions: 0,
          requestTraces: 0,
          behaviorEvents: 0,
          miniprogramLaunches: 0,
          supplySnapshots: 0,
        },
        pending,
        eventBreakdown: [],
        envBreakdown: { clientEnv: [], osFamily: [], geoRatePct: 0 },
        hourlyDemand: Array.from({ length: 24 }, (_, h) => ({ hour: h, events: 0, requests: 0 })),
        recentEvents: [],
      });
      return;
    }

    res.json({
      ...analytics,
      pending,
    });
  } catch (err) {
    sendHttpError(res, err, '获取推荐模型数据集统计失败', log);
  }
});

adminMlRoutes.post('/ml/flush', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    await mlTelemetryService.flushAll();
    const counts = await mlTelemetryService.getDatasetCounts(true);
    res.json({ ok: true, counts });
  } catch (err) {
    sendHttpError(res, err, '刷写内存遥测队列失败', log);
  }
});

adminMlRoutes.get('/ml/export', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const pool = database.getPool();
    if (!pool) {
      res.status(503).json({ error: '当前处于无数据库模式，无训练数据可导出' });
      return;
    }

    const tableKey = typeof req.query.table === 'string' ? req.query.table.trim() : 'events';
    const meta = ML_EXPORT_TABLES[tableKey];
    if (!meta) {
      res.status(400).json({ error: '无效的数据表标识，可选: sessions, requests, events, supply' });
      return;
    }

    const format =
      typeof req.query.format === 'string' && req.query.format.toLowerCase() === 'ndjson'
        ? 'ndjson'
        : 'csv';
    const daysRaw = typeof req.query.days === 'string' ? req.query.days.trim() : 'all';
    const daysNum = daysRaw === '7' ? 7 : daysRaw === '30' ? 30 : 0;

    await mlTelemetryService.flushAll();

    const dateTag = new Date().toISOString().slice(0, 10);
    const filename = `${meta.sqlTable}_${daysNum > 0 ? `${daysNum}d_` : ''}${dateTag}.${format}`;

    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader(
      'Content-Type',
      format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8'
    );

    log.info('管理员导出推荐模型训练特征数据表', {
      admin: req.adminUser?.username,
      table: meta.sqlTable,
      format,
      days: daysNum || 'all',
    });

    let aborted = false;
    req.on('close', () => {
      if (!res.writableEnded) aborted = true;
    });

    const chunkSize = 1000;
    const maxExportRows = 200000;
    let lastId = 0;
    let exportedRows = 0;
    let headerWritten = false;
    let columns: string[] = [];

    if (format === 'csv') {
      res.write('\uFEFF');
    }

    while (exportedRows < maxExportRows && !aborted && !res.destroyed) {
      const timeClause =
        daysNum > 0
          ? `AND \`${meta.timeColumn}\` >= DATE_SUB(NOW(), INTERVAL ${daysNum} DAY)`
          : '';
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM \`${meta.sqlTable}\`
         WHERE id > ? ${timeClause}
         ORDER BY id ASC
         LIMIT ?`,
        [lastId, chunkSize]
      );

      if (rows.length === 0 || aborted || res.destroyed) {
        break;
      }

      if (format === 'csv' && !headerWritten) {
        columns = Object.keys(rows[0]);
        res.write(columns.map(csvEscapeCell).join(',') + '\n');
        headerWritten = true;
      }

      let outChunk = '';
      for (const row of rows) {
        lastId = Number(row.id);
        exportedRows += 1;
        if (format === 'csv') {
          outChunk += columns.map((col) => csvEscapeCell(row[col])).join(',') + '\n';
        } else {
          outChunk += JSON.stringify(row) + '\n';
        }
        if (exportedRows >= maxExportRows) break;
      }

      const canContinue = res.write(outChunk);
      if (!canContinue) {
        const alive = await waitForDrainOrClose(res);
        if (!alive) {
          aborted = true;
          break;
        }
      }

      if (rows.length < chunkSize) {
        break;
      }
    }

    if (!aborted && !res.destroyed) {
      if (format === 'csv' && !headerWritten) {
        const [colRows] = await pool.query<RowDataPacket[]>(
          `SHOW COLUMNS FROM \`${meta.sqlTable}\``
        );
        res.write(colRows.map((c) => csvEscapeCell(c.Field)).join(',') + '\n');
      }
      res.end();
    }
  } catch (err) {
    if (!res.headersSent) {
      sendHttpError(res, err, '导出训练数据集失败', log);
    } else {
      log.error('流式导出训练数据集过程中断异常', { err });
      if (!res.writableEnded) res.end();
    }
  }
});
