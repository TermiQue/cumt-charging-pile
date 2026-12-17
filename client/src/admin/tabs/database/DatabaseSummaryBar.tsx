import React from 'react';
import { AdminDatabaseSchemaResponse } from '../../adminTypes';
import { formatBytes } from '../../components/adminUtils';

interface DatabaseSummaryBarProps {
  data: AdminDatabaseSchemaResponse;
  dbSummary: {
    totalDataBytes: number;
    totalIndexBytes: number;
    totalColumns: number;
    totalRowsEst: number;
  };
  loading: boolean;
  copiedAll: boolean;
  onCopyAllDdl: () => void;
  onDownloadSql: () => void;
  onRefresh: () => void;
}

export const DatabaseSummaryBar: React.FC<DatabaseSummaryBarProps> = React.memo(
  ({ data, dbSummary, loading, copiedAll, onCopyAllDdl, onDownloadSql, onRefresh }) => (
    <section className="rounded-xl border border-black/[0.08] bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold text-[#161617]">
              数据库原始表结构与内容直览
            </h2>
            <span className="px-2 py-0.5 rounded bg-[#161617] text-white font-mono text-[11px]">
              {data.serverInfo?.databaseName || 'seed_fallback'}
            </span>
            {data.serverInfo?.mysqlVersion && (
              <span className="px-2 py-0.5 rounded bg-[#428675]/10 text-[#428675] font-mono text-[11px] font-medium">
                MySQL {data.serverInfo.mysqlVersion}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-[#8E8E93]">
            实时执行原生 <code className="font-mono text-[#161617]">SELECT *</code>、
            <code className="font-mono text-[#161617]">SHOW CREATE TABLE</code>、
            <code className="font-mono text-[#161617]">INFORMATION_SCHEMA</code> 与{' '}
            <code className="font-mono text-[#161617]">SHOW TABLE STATUS</code>，零封装直读底层数据与物理结构
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onCopyAllDdl}
            className="px-3 h-8 rounded-lg border border-black/10 hover:border-black/25 text-xs font-medium text-[#161617] transition-colors"
          >
            {copiedAll ? '已复制整库 DDL' : '复制整库原始 DDL'}
          </button>
          <button
            type="button"
            onClick={onDownloadSql}
            className="px-3 h-8 rounded-lg border border-black/10 hover:border-black/25 text-xs font-medium text-[#161617] transition-colors"
          >
            导出 .sql
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="px-3 h-8 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-xs font-medium text-white transition-colors"
          >
            {loading ? '刷新中...' : '刷新数据'}
          </button>
        </div>
      </div>

      {data.serverInfo && (
        <div className="mt-3.5 pt-3.5 border-t border-black/[0.06] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <div>
            <div className="text-[#8E8E93]">物理表 / 总字段</div>
            <div className="mt-0.5 font-mono font-semibold text-[#161617]">
              {data.tables.length} 张 / {dbSummary.totalColumns} 列
            </div>
          </div>
          <div>
            <div className="text-[#8E8E93]">InnoDB 预估总行数</div>
            <div className="mt-0.5 font-mono font-semibold text-[#161617]">
              {dbSummary.totalRowsEst.toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-[#8E8E93]">数据 / 索引占用</div>
            <div className="mt-0.5 font-mono font-semibold text-[#161617]">
              {formatBytes(dbSummary.totalDataBytes)} / {formatBytes(dbSummary.totalIndexBytes)}
            </div>
          </div>
          <div>
            <div className="text-[#8E8E93]">默认字符集</div>
            <div className="mt-0.5 font-mono text-[#161617]">{data.serverInfo.charset}</div>
          </div>
          <div>
            <div className="text-[#8E8E93]">默认排序规则 (Collation)</div>
            <div
              className="mt-0.5 font-mono text-[#161617] truncate"
              title={data.serverInfo.collation}
            >
              {data.serverInfo.collation}
            </div>
          </div>
          <div>
            <div className="text-[#8E8E93]">会话时区 (time_zone)</div>
            <div className="mt-0.5 font-mono text-[#161617]">
              {data.serverInfo.timeZone} ({data.serverInfo.systemTimeZone})
            </div>
          </div>
        </div>
      )}
    </section>
  )
);
DatabaseSummaryBar.displayName = 'DatabaseSummaryBar';
