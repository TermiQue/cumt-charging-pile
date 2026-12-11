import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchAdminDatabaseSchemaApi } from '../adminApi';
import { AdminDatabaseSchemaResponse, RawDatabaseTableSchema } from '../adminTypes';

type SchemaViewSection = 'all' | 'ddl' | 'columns' | 'indexes' | 'status';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildFullDatabaseDdl(data: AdminDatabaseSchemaResponse): string {
  if (data.fallbackSchemaSql && data.tables.length === 0) {
    return data.fallbackSchemaSql;
  }
  const headerLines = [
    `-- Database: ${data.serverInfo?.databaseName || 'cumt_charging'}`,
    `-- MySQL Version: ${data.serverInfo?.mysqlVersion || 'unknown'}`,
    `-- Charset / Collation: ${data.serverInfo?.charset || 'utf8mb4'} / ${data.serverInfo?.collation || 'utf8mb4_unicode_ci'}`,
    `-- Introspected At: ${data.queriedAt}`,
    '',
  ];

  const blocks = data.tables.map((t) => {
    const ddl = t.createDdl.trim().endsWith(';') ? t.createDdl.trim() : `${t.createDdl.trim()};`;
    return `-- ============================================================================\n-- SHOW CREATE TABLE \`${t.name}\`\n-- ============================================================================\n${ddl}\n`;
  });

  return `${headerLines.join('\n')}${blocks.join('\n')}`;
}

export const DatabaseTab: React.FC = () => {
  const [data, setData] = useState<AdminDatabaseSchemaResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedTableName, setSelectedTableName] = useState<string>('');
  const [filterKeyword, setFilterKeyword] = useState('');
  const [viewSection, setViewSection] = useState<SchemaViewSection>('all');
  const [copiedFlag, setCopiedFlag] = useState<'all' | 'table' | 'name' | null>(null);

  const loadSchema = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminDatabaseSchemaApi();
      setData(res);
      setSelectedTableName((prev) => {
        if (prev && res.tables.some((t) => t.name === prev)) return prev;
        return res.tables[0]?.name || '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载数据库原始表结构失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSchema();
  }, [loadSchema]);

  const normalizedKw = filterKeyword.trim().toLowerCase();

  const filteredTables = useMemo(() => {
    if (!data) return [];
    if (!normalizedKw) {
      return data.tables.map((table) => ({ table, matchReason: null as string | null }));
    }

    const result: Array<{ table: RawDatabaseTableSchema; matchReason: string | null }> = [];
    for (const table of data.tables) {
      if (table.name.toLowerCase().includes(normalizedKw)) {
        result.push({ table, matchReason: null });
        continue;
      }
      const matchedCol = table.columns.find(
        (c) =>
          c.Field.toLowerCase().includes(normalizedKw) ||
          c.Type.toLowerCase().includes(normalizedKw)
      );
      if (matchedCol) {
        result.push({ table, matchReason: `字段 ${matchedCol.Field}` });
        continue;
      }
      const matchedIdx = table.indexes.find((idx) =>
        idx.Key_name.toLowerCase().includes(normalizedKw)
      );
      if (matchedIdx) {
        result.push({ table, matchReason: `索引 ${matchedIdx.Key_name}` });
      }
    }
    return result;
  }, [data, normalizedKw]);

  const activeTable = useMemo(() => {
    if (!data || data.tables.length === 0) return null;
    const exact = data.tables.find((t) => t.name === selectedTableName);
    if (exact) return exact;
    return filteredTables[0]?.table || data.tables[0] || null;
  }, [data, selectedTableName, filteredTables]);

  const dbSummary = useMemo(() => {
    if (!data) {
      return { totalDataBytes: 0, totalIndexBytes: 0, totalColumns: 0, totalRowsEst: 0 };
    }
    let totalDataBytes = 0;
    let totalIndexBytes = 0;
    let totalColumns = 0;
    let totalRowsEst = 0;
    for (const t of data.tables) {
      totalDataBytes += t.dataLength;
      totalIndexBytes += t.indexLength;
      totalColumns += t.columns.length;
      totalRowsEst += t.tableRows;
    }
    return { totalDataBytes, totalIndexBytes, totalColumns, totalRowsEst };
  }, [data]);

  const copyTextWithFeedback = async (text: string, flag: 'all' | 'table' | 'name') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFlag(flag);
      window.setTimeout(() => {
        setCopiedFlag((curr) => (curr === flag ? null : curr));
      }, 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadFullSql = () => {
    if (!data) return;
    const sqlText = buildFullDatabaseDdl(data);
    const dbName = data.serverInfo?.databaseName || 'cumt_charging';
    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const blob = new Blob([sqlText], { type: 'application/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${dbName}_raw_schema_${dateTag}.sql`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  };

  if (loading && !data) {
    return (
      <div className="py-16 text-center text-sm text-[#8E8E93]">
        正在从 MySQL 实例实时自省原始表结构...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-xl border border-[#AB372F]/25 bg-[#AB372F]/[0.04] p-5 text-sm text-[#AB372F] flex items-center justify-between">
        <span>{error}</span>
        <button
          type="button"
          onClick={() => void loadSchema()}
          className="px-3 h-8 rounded-lg bg-[#AB372F] text-white text-xs font-medium"
        >
          重试
        </button>
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-5">
      {/* 1. 整库底层实例信息与全局 DDL 导出栏 */}
      <section className="rounded-xl border border-[#E5E5EA] bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold text-[#161617]">
                数据库原始表结构自省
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
              实时执行原生 <code className="font-mono text-[#161617]">SHOW CREATE TABLE</code>、
              <code className="font-mono text-[#161617]">SHOW FULL COLUMNS</code>、
              <code className="font-mono text-[#161617]">SHOW INDEX</code> 与{' '}
              <code className="font-mono text-[#161617]">SHOW TABLE STATUS</code>，零封装还原底层物理结构
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void copyTextWithFeedback(buildFullDatabaseDdl(data), 'all')}
              className="px-3 h-8 rounded-lg border border-[#E5E5EA] hover:border-[#161617]/30 text-xs font-medium text-[#161617] transition-colors"
            >
              {copiedFlag === 'all' ? '已复制整库 DDL' : '复制整库原始 DDL'}
            </button>
            <button
              type="button"
              onClick={handleDownloadFullSql}
              className="px-3 h-8 rounded-lg border border-[#E5E5EA] hover:border-[#161617]/30 text-xs font-medium text-[#161617] transition-colors"
            >
              导出 .sql
            </button>
            <button
              type="button"
              onClick={() => void loadSchema()}
              disabled={loading}
              className="px-3 h-8 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-xs font-medium text-white transition-colors"
            >
              {loading ? '刷新中...' : '刷新元数据'}
            </button>
          </div>
        </div>

        {data.serverInfo && (
          <div className="mt-3.5 pt-3.5 border-t border-[#F2F2F7] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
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
              <div className="mt-0.5 font-mono text-[#161617]">
                {data.serverInfo.charset}
              </div>
            </div>
            <div>
              <div className="text-[#8E8E93]">默认排序规则 (Collation)</div>
              <div className="mt-0.5 font-mono text-[#161617] truncate" title={data.serverInfo.collation}>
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

      {/* 降级模式静态 schema.sql 兜底视图 */}
      {data.tables.length === 0 && data.fallbackSchemaSql && (
        <section className="rounded-xl border border-[#E5E5EA] bg-white overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E5E5EA] flex items-center justify-between">
            <span className="text-xs text-[#8E8E93]">
              当前运行于本地种子降级模式（未连接 MySQL），以下为源码内置 <code className="font-mono">schema.sql</code>：
            </span>
          </div>
          <pre className="p-4 bg-[#161617] text-[#F5F5F7] font-mono text-xs leading-relaxed overflow-x-auto">
            {data.fallbackSchemaSql}
          </pre>
        </section>
      )}

      {/* 2. 主体左右分栏：左侧物理表清单 + 右侧单表最原始结构详情 */}
      {data.tables.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-[288px_minmax(0,1fr)] gap-5 items-start">
          {/* 左侧：物理表导航目录 */}
          <aside className="rounded-xl border border-[#E5E5EA] bg-white overflow-hidden lg:sticky lg:top-16">
            <div className="p-3 border-b border-[#F2F2F7]">
              <input
                type="search"
                value={filterKeyword}
                onChange={(e) => setFilterKeyword(e.target.value)}
                placeholder="检索表名 / 字段名 / 索引名..."
                autoComplete="off"
                className="w-full h-8 px-2.5 rounded-lg border border-[#E5E5EA] focus:border-[#161617] focus:outline-none text-xs font-mono placeholder:font-sans"
              />
            </div>

            <div className="divide-y divide-[#F2F2F7] max-h-[calc(100dvh-210px)] overflow-y-auto">
              {filteredTables.length === 0 && (
                <div className="py-8 px-4 text-center text-xs text-[#8E8E93]">
                  未匹配到包含 "{filterKeyword}" 的表或字段
                </div>
              )}

              {filteredTables.map(({ table, matchReason }) => {
                const isSelected = activeTable?.name === table.name;
                return (
                  <button
                    key={table.name}
                    type="button"
                    onClick={() => setSelectedTableName(table.name)}
                    className={`w-full text-left px-3.5 py-2.5 transition-colors ${
                      isSelected
                        ? 'bg-[#161617] text-white'
                        : 'bg-white hover:bg-[#F9F9FB] text-[#161617]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[12.5px] font-medium truncate">
                        {table.name}
                      </span>
                      <span
                        className={`shrink-0 font-mono text-[11px] ${
                          isSelected ? 'text-white/75' : 'text-[#8E8E93]'
                        }`}
                      >
                        {table.columns.length} 列
                      </span>
                    </div>

                    <div
                      className={`mt-1 flex items-center justify-between text-[11px] font-mono ${
                        isSelected ? 'text-white/65' : 'text-[#8E8E93]'
                      }`}
                    >
                      <span>
                        {table.engine || 'InnoDB'} · ~{table.tableRows.toLocaleString()} 行
                      </span>
                      <span>{formatBytes(table.dataLength + table.indexLength)}</span>
                    </div>

                    {matchReason && (
                      <div
                        className={`mt-1 inline-block px-1.5 py-0.5 rounded text-[10.5px] font-mono ${
                          isSelected
                            ? 'bg-[#428675] text-white'
                            : 'bg-[#428675]/10 text-[#428675]'
                        }`}
                      >
                        命中 {matchReason}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>

          {/* 右侧：选中表的最原始结构详情 */}
          {activeTable && (
            <div className="space-y-4 min-w-0">
              {/* 表头摘要与视图切换条 */}
              <section className="rounded-xl border border-[#E5E5EA] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-mono text-base font-semibold text-[#161617]">
                      `{activeTable.name}`
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyTextWithFeedback(activeTable.name, 'name')}
                      className="px-2 h-6 rounded border border-[#E5E5EA] hover:border-[#161617]/30 text-[11px] text-[#6E6E73] transition-colors"
                    >
                      {copiedFlag === 'name' ? '已复制' : '复制表名'}
                    </button>
                    {activeTable.engine && (
                      <span className="px-2 py-0.5 rounded bg-[#F2F2F7] font-mono text-[11px] text-[#161617]">
                        ENGINE={activeTable.engine}
                      </span>
                    )}
                    {activeTable.rowFormat && (
                      <span className="px-2 py-0.5 rounded bg-[#F2F2F7] font-mono text-[11px] text-[#6E6E73]">
                        ROW_FORMAT={activeTable.rowFormat}
                      </span>
                    )}
                    {activeTable.collation && (
                      <span className="px-2 py-0.5 rounded bg-[#F2F2F7] font-mono text-[11px] text-[#6E6E73]">
                        {activeTable.collation}
                      </span>
                    )}
                  </div>

                  {/* 子视图切换胶囊 */}
                  <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#F2F2F7] p-0.5 text-xs">
                    {(
                      [
                        { key: 'all', label: '全部结构' },
                        { key: 'ddl', label: 'CREATE TABLE' },
                        { key: 'columns', label: 'FULL COLUMNS' },
                        { key: 'indexes', label: 'SHOW INDEX' },
                        { key: 'status', label: 'TABLE STATUS' },
                      ] as Array<{ key: SchemaViewSection; label: string }>
                    ).map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setViewSection(item.key)}
                        className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                          viewSection === item.key
                            ? 'bg-white text-[#161617] shadow-sm'
                            : 'text-[#6E6E73] hover:text-[#161617]'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-3 pt-3 border-t border-[#F2F2F7] flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs font-mono text-[#6E6E73]">
                  <span>
                    Rows: <strong className="text-[#161617]">{activeTable.tableRows.toLocaleString()}</strong>
                  </span>
                  <span>
                    Auto_increment:{' '}
                    <strong className="text-[#161617]">
                      {activeTable.autoIncrement === null ? 'NULL' : activeTable.autoIncrement}
                    </strong>
                  </span>
                  <span>
                    Data_length:{' '}
                    <strong className="text-[#161617]">
                      {formatBytes(activeTable.dataLength)} ({activeTable.dataLength} B)
                    </strong>
                  </span>
                  <span>
                    Index_length:{' '}
                    <strong className="text-[#161617]">
                      {formatBytes(activeTable.indexLength)} ({activeTable.indexLength} B)
                    </strong>
                  </span>
                  {activeTable.createTime && (
                    <span>
                      Create_time: <strong className="text-[#161617]">{String(activeTable.createTime)}</strong>
                    </span>
                  )}
                </div>
              </section>

              {/* 区块 A：SHOW CREATE TABLE 原始建表 DDL */}
              {(viewSection === 'all' || viewSection === 'ddl') && (
                <section className="rounded-xl border border-[#E5E5EA] bg-white overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#E5E5EA] flex items-center justify-between gap-2 bg-[#FAFAFC]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-semibold text-[#161617]">原始建表语句</span>
                      <code className="font-mono text-[11.5px] text-[#428675] truncate">
                        SHOW CREATE TABLE `{activeTable.name}`;
                      </code>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void copyTextWithFeedback(
                          activeTable.createDdl.trim().endsWith(';')
                            ? activeTable.createDdl.trim()
                            : `${activeTable.createDdl.trim()};`,
                          'table'
                        )
                      }
                      className="shrink-0 px-2.5 h-7 rounded-md border border-[#E5E5EA] bg-white hover:border-[#161617]/30 text-xs font-medium text-[#161617] transition-colors"
                    >
                      {copiedFlag === 'table' ? '已复制 SQL' : '复制建表 SQL'}
                    </button>
                  </div>

                  <div className="bg-[#161617] text-[#F5F5F7] overflow-x-auto p-4">
                    <table className="w-full border-collapse font-mono text-[12.5px] leading-[1.65]">
                      <tbody>
                        {activeTable.createDdl.split('\n').map((line, idx) => (
                          <tr key={idx}>
                            <td className="pr-4 select-none text-right text-white/30 w-8 align-top">
                              {idx + 1}
                            </td>
                            <td className="whitespace-pre text-[#F5F5F7]">{line}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* 区块 B：SHOW FULL COLUMNS 原始字段表 */}
              {(viewSection === 'all' || viewSection === 'columns') && (
                <section className="rounded-xl border border-[#E5E5EA] bg-white overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#E5E5EA] flex items-center justify-between gap-2 bg-[#FAFAFC]">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-[#161617]">原始字段定义</span>
                      <code className="font-mono text-[11.5px] text-[#428675]">
                        SHOW FULL COLUMNS FROM `{activeTable.name}`;
                      </code>
                    </div>
                    <span className="text-xs font-mono text-[#8E8E93]">
                      {activeTable.columns.length} rows
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse font-mono text-xs">
                      <thead>
                        <tr className="border-b border-[#E5E5EA] bg-[#FAFAFC] text-[11px] text-[#6E6E73]">
                          <th className="py-2 pl-4 pr-2 font-medium">#</th>
                          <th className="py-2 px-2.5 font-medium">Field</th>
                          <th className="py-2 px-2.5 font-medium">Type</th>
                          <th className="py-2 px-2.5 font-medium">Null</th>
                          <th className="py-2 px-2.5 font-medium">Key</th>
                          <th className="py-2 px-2.5 font-medium">Default</th>
                          <th className="py-2 px-2.5 font-medium">Extra</th>
                          <th className="py-2 px-2.5 font-medium">Collation</th>
                          <th className="py-2 pl-2.5 pr-4 font-medium">Comment</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F2F2F7]">
                        {activeTable.columns.map((col, idx) => {
                          const isHighlighted =
                            Boolean(normalizedKw) &&
                            (col.Field.toLowerCase().includes(normalizedKw) ||
                              col.Type.toLowerCase().includes(normalizedKw));

                          return (
                            <tr
                              key={col.Field}
                              className={
                                isHighlighted
                                  ? 'bg-[#428675]/[0.08]'
                                  : 'hover:bg-[#FAFAFC]'
                              }
                            >
                              <td className="py-2 pl-4 pr-2 text-[#8E8E93]">{idx + 1}</td>
                              <td className="py-2 px-2.5 font-semibold text-[#161617] whitespace-nowrap">
                                {col.Field}
                              </td>
                              <td className="py-2 px-2.5 text-[#007AFF] whitespace-nowrap">
                                {col.Type}
                              </td>
                              <td className="py-2 px-2.5 whitespace-nowrap">
                                <span
                                  className={
                                    col.Null === 'NO'
                                      ? 'text-[#161617] font-medium'
                                      : 'text-[#8E8E93]'
                                  }
                                >
                                  {col.Null}
                                </span>
                              </td>
                              <td className="py-2 px-2.5 whitespace-nowrap">
                                {col.Key === 'PRI' && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#428675]/15 text-[#428675] text-[10.5px] font-semibold">
                                    PRI
                                  </span>
                                )}
                                {col.Key === 'UNI' && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#007AFF]/12 text-[#007AFF] text-[10.5px] font-semibold">
                                    UNI
                                  </span>
                                )}
                                {col.Key && col.Key !== 'PRI' && col.Key !== 'UNI' && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#F2F2F7] text-[#6E6E73] text-[10.5px] font-medium">
                                    {col.Key}
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-2.5 whitespace-nowrap">
                                {col.Default === null ? (
                                  <span className="italic text-[#AEAEB2]">NULL</span>
                                ) : col.Default === '' ? (
                                  <span className="px-1.5 py-0.5 rounded bg-[#F2F2F7] text-[#6E6E73] text-[11px]">
                                    ''
                                  </span>
                                ) : (
                                  <span className="text-[#161617]">{String(col.Default)}</span>
                                )}
                              </td>
                              <td className="py-2 px-2.5 text-[#6E6E73] whitespace-nowrap">
                                {col.Extra || <span className="text-[#D1D1D6]">-</span>}
                              </td>
                              <td className="py-2 px-2.5 text-[#8E8E93] whitespace-nowrap">
                                {col.Collation === null ? (
                                  <span className="italic text-[#D1D1D6]">NULL</span>
                                ) : (
                                  col.Collation
                                )}
                              </td>
                              <td className="py-2 pl-2.5 pr-4 text-[#6E6E73] font-sans text-xs">
                                {col.Comment || <span className="text-[#D1D1D6] font-mono">-</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* 区块 C：SHOW INDEX 原始索引结构 & 外键约束 */}
              {(viewSection === 'all' || viewSection === 'indexes') && (
                <section className="rounded-xl border border-[#E5E5EA] bg-white overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#E5E5EA] flex items-center justify-between gap-2 bg-[#FAFAFC]">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-[#161617]">原始索引结构</span>
                      <code className="font-mono text-[11.5px] text-[#428675]">
                        SHOW INDEX FROM `{activeTable.name}`;
                      </code>
                    </div>
                    <span className="text-xs font-mono text-[#8E8E93]">
                      {activeTable.indexes.length} rows
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse font-mono text-xs">
                      <thead>
                        <tr className="border-b border-[#E5E5EA] bg-[#FAFAFC] text-[11px] text-[#6E6E73]">
                          <th className="py-2 pl-4 pr-2.5 font-medium">Key_name</th>
                          <th className="py-2 px-2.5 font-medium">Non_unique</th>
                          <th className="py-2 px-2.5 font-medium">Seq_in_index</th>
                          <th className="py-2 px-2.5 font-medium">Column_name</th>
                          <th className="py-2 px-2.5 font-medium">Index_type</th>
                          <th className="py-2 px-2.5 font-medium">Collation</th>
                          <th className="py-2 px-2.5 font-medium">Cardinality</th>
                          <th className="py-2 px-2.5 font-medium">Null</th>
                          <th className="py-2 pl-2.5 pr-4 font-medium">Visible</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F2F2F7]">
                        {activeTable.indexes.map((idx, i) => (
                          <tr
                            key={`${idx.Key_name}_${idx.Seq_in_index}_${i}`}
                            className="hover:bg-[#FAFAFC]"
                          >
                            <td className="py-2 pl-4 pr-2.5 font-semibold text-[#161617] whitespace-nowrap">
                              {idx.Key_name}
                            </td>
                            <td className="py-2 px-2.5 whitespace-nowrap">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium ${
                                  idx.Non_unique === 0
                                    ? 'bg-[#428675]/15 text-[#428675]'
                                    : 'bg-[#F2F2F7] text-[#6E6E73]'
                                }`}
                              >
                                {idx.Non_unique} ({idx.Non_unique === 0 ? 'UNIQUE' : 'INDEX'})
                              </span>
                            </td>
                            <td className="py-2 px-2.5 text-[#161617]">{idx.Seq_in_index}</td>
                            <td className="py-2 px-2.5 font-medium text-[#007AFF] whitespace-nowrap">
                              {idx.Column_name ?? idx.Expression ?? 'NULL'}
                            </td>
                            <td className="py-2 px-2.5 text-[#6E6E73]">{idx.Index_type}</td>
                            <td className="py-2 px-2.5 text-[#8E8E93]">{idx.Collation ?? 'NULL'}</td>
                            <td className="py-2 px-2.5 text-[#161617]">
                              {idx.Cardinality === null ? 'NULL' : idx.Cardinality.toLocaleString()}
                            </td>
                            <td className="py-2 px-2.5 text-[#8E8E93]">{idx.Null || '-'}</td>
                            <td className="py-2 pl-2.5 pr-4 text-[#6E6E73]">{idx.Visible}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* 外键约束（若存在） */}
                  {activeTable.foreignKeys.length > 0 && (
                    <div className="border-t border-[#E5E5EA]">
                      <div className="px-4 py-2 bg-[#FAFAFC] border-b border-[#E5E5EA] flex items-center justify-between">
                        <span className="text-xs font-semibold text-[#161617]">
                          外键约束 (INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS)
                        </span>
                        <span className="text-xs font-mono text-[#8E8E93]">
                          {activeTable.foreignKeys.length} constraints
                        </span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse font-mono text-xs">
                          <thead>
                            <tr className="border-b border-[#F2F2F7] text-[11px] text-[#6E6E73]">
                              <th className="py-2 pl-4 pr-2.5 font-medium">CONSTRAINT_NAME</th>
                              <th className="py-2 px-2.5 font-medium">COLUMN_NAME</th>
                              <th className="py-2 px-2.5 font-medium">REFERENCES</th>
                              <th className="py-2 px-2.5 font-medium">ON UPDATE</th>
                              <th className="py-2 pl-2.5 pr-4 font-medium">ON DELETE</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#F2F2F7]">
                            {activeTable.foreignKeys.map((fk) => (
                              <tr key={`${fk.constraintName}_${fk.columnName}`}>
                                <td className="py-2 pl-4 pr-2.5 font-semibold text-[#161617]">
                                  {fk.constraintName}
                                </td>
                                <td className="py-2 px-2.5 text-[#007AFF]">{fk.columnName}</td>
                                <td className="py-2 px-2.5">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedTableName(fk.referencedTableName)}
                                    className="text-[#428675] hover:underline font-medium"
                                    title={`点击跳转查看 ${fk.referencedTableName} 表结构`}
                                  >
                                    {fk.referencedTableName}({fk.referencedColumnName})
                                  </button>
                                </td>
                                <td className="py-2 px-2.5 text-[#6E6E73]">{fk.updateRule}</td>
                                <td className="py-2 pl-2.5 pr-4 text-[#AB372F] font-medium">
                                  {fk.deleteRule}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* 区块 D：SHOW TABLE STATUS 原始存储属性键值表 */}
              {(viewSection === 'all' || viewSection === 'status') && (
                <section className="rounded-xl border border-[#E5E5EA] bg-white overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#E5E5EA] flex items-center justify-between gap-2 bg-[#FAFAFC]">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-[#161617]">
                        存储引擎原始状态字典
                      </span>
                      <code className="font-mono text-[11.5px] text-[#428675]">
                        SHOW TABLE STATUS LIKE '{activeTable.name}';
                      </code>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 divide-y sm:divide-y-0 gap-px bg-[#F2F2F7]">
                    {Object.entries(activeTable.rawStatus).map(([k, v]) => (
                      <div key={k} className="bg-white px-4 py-2.5 flex items-baseline justify-between gap-3 font-mono text-xs">
                        <span className="text-[#8E8E93] shrink-0">{k}</span>
                        <span className="text-[#161617] text-right break-all">
                          {v === null ? (
                            <span className="italic text-[#AEAEB2]">NULL</span>
                          ) : v === '' ? (
                            <span className="text-[#AEAEB2]">''</span>
                          ) : (
                            String(v)
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
