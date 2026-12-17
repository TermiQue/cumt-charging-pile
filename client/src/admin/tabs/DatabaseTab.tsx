import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAdminDatabaseSchemaApi,
  fetchAdminDatabaseTableRowsApi,
} from '../adminApi';
import {
  AdminDatabaseSchemaResponse,
  AdminDatabaseTableRowsResponse,
  RawDatabaseTableSchema,
} from '../adminTypes';
import { formatBytes, triggerFileDownload } from '../components/adminUtils';
import { SegmentedControl, SegmentOption } from '../components/SegmentedControl';
import { useTransientNotice } from '../components/useTransientNotice';
import { DatabaseRowModal } from './database/DatabaseRowModal';
import { DatabaseRowsBrowser } from './database/DatabaseRowsBrowser';
import { DatabaseSchemaSections, SchemaViewSection } from './database/DatabaseSchemaSections';
import { DatabaseSummaryBar } from './database/DatabaseSummaryBar';
import { DatabaseTableSidebar } from './database/DatabaseTableSidebar';

const VIEW_SECTION_OPTIONS: ReadonlyArray<SegmentOption<SchemaViewSection>> = [
  { key: 'all', label: '内容 + 结构' },
  { key: 'rows', label: '表内容 (SELECT *)' },
  { key: 'ddl', label: 'CREATE TABLE' },
  { key: 'columns', label: 'FULL COLUMNS' },
  { key: 'indexes', label: 'SHOW INDEX' },
  { key: 'status', label: 'TABLE STATUS' },
];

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
  const { notice: copiedFlag, showNotice: showCopiedFlag } = useTransientNotice<
    'all' | 'table' | 'name' | 'row'
  >();

  // 表内容 (SELECT *) 查询状态
  const [rowsData, setRowsData] = useState<AdminDatabaseTableRowsResponse | null>(null);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [rowsPage, setRowsPage] = useState(1);
  const [rowsPageSize, setRowsPageSize] = useState(50);
  const [rowsSortBy, setRowsSortBy] = useState<string>('');
  const [rowsSortOrder, setRowsSortOrder] = useState<'ASC' | 'DESC'>('DESC');
  const [rowsAppliedQuery, setRowsAppliedQuery] = useState('');
  const [inspectingRow, setInspectingRow] = useState<{
    rowIndex: number;
    record: Record<string, unknown>;
  } | null>(null);

  const schemaAbortRef = useRef<AbortController | null>(null);
  const rowsAbortRef = useRef<AbortController | null>(null);
  const rowsReqSeqRef = useRef(0);
  const lastFetchedRowsKeyRef = useRef<string>('');

  const loadSchema = useCallback(async () => {
    schemaAbortRef.current?.abort();
    const ac = new AbortController();
    schemaAbortRef.current = ac;

    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminDatabaseSchemaApi(ac.signal);
      if (ac.signal.aborted) return;
      setData(res);
      setSelectedTableName((prev) => {
        if (prev && res.tables.some((t) => t.name === prev)) return prev;
        return res.tables[0]?.name || '';
      });
    } catch (err) {
      if (ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : '加载数据库原始表结构失败');
    } finally {
      if (!ac.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadSchema();
    return () => {
      schemaAbortRef.current?.abort();
      rowsAbortRef.current?.abort();
    };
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

  const activeTableName = activeTable?.name || '';

  const handleSelectTable = useCallback(
    (tableName: string) => {
      if (tableName === activeTableName) return;
      lastFetchedRowsKeyRef.current = '';
      setSelectedTableName(tableName);
      setRowsPage(1);
      setRowsSortBy('');
      setRowsSortOrder('DESC');
      setRowsAppliedQuery('');
      setInspectingRow(null);
    },
    [activeTableName]
  );

  const rowsQueryKey = `${activeTableName}|${rowsPage}|${rowsPageSize}|${rowsSortBy}|${rowsSortOrder}|${rowsAppliedQuery}`;

  const loadTableRows = useCallback(
    async (force = false) => {
      if (!activeTableName) return;
      if (!force && lastFetchedRowsKeyRef.current === rowsQueryKey) return;

      const seq = ++rowsReqSeqRef.current;
      rowsAbortRef.current?.abort();
      const ac = new AbortController();
      rowsAbortRef.current = ac;

      setRowsLoading(true);
      setRowsError(null);

      try {
        const res = await fetchAdminDatabaseTableRowsApi(
          activeTableName,
          {
            page: rowsPage,
            pageSize: rowsPageSize,
            sortBy: rowsSortBy || undefined,
            sortOrder: rowsSortBy ? rowsSortOrder : undefined,
            q: rowsAppliedQuery || undefined,
          },
          ac.signal
        );
        if (seq !== rowsReqSeqRef.current || ac.signal.aborted) return;
        lastFetchedRowsKeyRef.current = rowsQueryKey;
        setRowsData(res);
      } catch (err) {
        if (seq !== rowsReqSeqRef.current || ac.signal.aborted) return;
        setRowsError(err instanceof Error ? err.message : '读取数据表内容失败');
      } finally {
        if (seq === rowsReqSeqRef.current && !ac.signal.aborted) {
          setRowsLoading(false);
        }
      }
    },
    [
      activeTableName,
      rowsPage,
      rowsPageSize,
      rowsSortBy,
      rowsSortOrder,
      rowsAppliedQuery,
      rowsQueryKey,
    ]
  );

  // 仅当视图需要展示行内容且尚未加载当前查询键时才拉取，切换 'all' <-> 'rows' 不重复发 SQL
  useEffect(() => {
    if (!activeTableName) return;
    if (viewSection !== 'all' && viewSection !== 'rows') return;
    void loadTableRows(false);
  }, [activeTableName, viewSection, loadTableRows]);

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

  const copyTextWithFeedback = useCallback(
    async (text: string, flag: 'all' | 'table' | 'name' | 'row') => {
      try {
        await navigator.clipboard.writeText(text);
        showCopiedFlag(flag, 1800);
      } catch {
        // ignore clipboard errors
      }
    },
    [showCopiedFlag]
  );

  const handleCopyAllDdl = useCallback(() => {
    if (!data) return;
    void copyTextWithFeedback(buildFullDatabaseDdl(data), 'all');
  }, [data, copyTextWithFeedback]);

  const handleDownloadFullSql = useCallback(() => {
    if (!data) return;
    const sqlText = buildFullDatabaseDdl(data);
    const dbName = data.serverInfo?.databaseName || 'cumt_charging';
    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const blob = new Blob([sqlText], { type: 'application/sql;charset=utf-8' });
    triggerFileDownload(blob, `${dbName}_raw_schema_${dateTag}.sql`);
  }, [data]);

  const handleRefreshAll = useCallback(() => {
    lastFetchedRowsKeyRef.current = '';
    void loadSchema();
    if (activeTableName && (viewSection === 'all' || viewSection === 'rows')) {
      void loadTableRows(true);
    }
  }, [loadSchema, activeTableName, viewSection, loadTableRows]);

  const handleToggleColumnSort = useCallback(
    (field: string) => {
      const currentEffectiveSort = rowsSortBy || rowsData?.sortBy || '';
      const currentEffectiveOrder = rowsSortBy ? rowsSortOrder : rowsData?.sortOrder || 'DESC';
      if (currentEffectiveSort === field) {
        setRowsSortBy(field);
        setRowsSortOrder(currentEffectiveOrder === 'DESC' ? 'ASC' : 'DESC');
      } else {
        setRowsSortBy(field);
        setRowsSortOrder('DESC');
      }
      setRowsPage(1);
    },
    [rowsSortBy, rowsSortOrder, rowsData]
  );

  const handleApplyRowSearch = useCallback((q: string) => {
    setRowsPage(1);
    setRowsAppliedQuery(q);
  }, []);

  const handlePageSizeChange = useCallback((size: number) => {
    setRowsPageSize(size);
    setRowsPage(1);
  }, []);

  const handleRefreshRowsForce = useCallback(() => {
    void loadTableRows(true);
  }, [loadTableRows]);

  const handleCopyTableDdl = useCallback(() => {
    if (!activeTable) return;
    const ddl = activeTable.createDdl.trim();
    void copyTextWithFeedback(ddl.endsWith(';') ? ddl : `${ddl};`, 'table');
  }, [activeTable, copyTextWithFeedback]);

  const handleCopyRowJson = useCallback(() => {
    if (!inspectingRow) return;
    void copyTextWithFeedback(JSON.stringify(inspectingRow.record, null, 2), 'row');
  }, [inspectingRow, copyTextWithFeedback]);

  const handleCloseRowModal = useCallback(() => setInspectingRow(null), []);

  if (loading && !data) {
    return (
      <div className="py-16 text-center text-sm text-[#8E8E93]">
        正在从 MySQL 实例实时自省原始表结构与数据...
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

  const totalRowCount = rowsData?.tableName === activeTableName ? rowsData.total : null;
  const totalPages =
    rowsData && rowsData.tableName === activeTableName
      ? Math.max(1, Math.ceil(rowsData.total / rowsData.pageSize))
      : 1;
  const effectiveSortBy = rowsSortBy || rowsData?.sortBy || '';
  const effectiveSortOrder = rowsSortBy ? rowsSortOrder : rowsData?.sortOrder || 'DESC';

  return (
    <div className="space-y-5">
      <DatabaseSummaryBar
        data={data}
        dbSummary={dbSummary}
        loading={loading}
        copiedAll={copiedFlag === 'all'}
        onCopyAllDdl={handleCopyAllDdl}
        onDownloadSql={handleDownloadFullSql}
        onRefresh={handleRefreshAll}
      />

      {/* 降级模式静态 schema.sql 兜底视图 */}
      {data.tables.length === 0 && data.fallbackSchemaSql && (
        <section className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
          <div className="px-4 py-3 border-b border-black/[0.07] flex items-center justify-between">
            <span className="text-xs text-[#8E8E93]">
              当前运行于本地种子降级模式（未连接 MySQL），以下为源码内置{' '}
              <code className="font-mono">schema.sql</code>：
            </span>
          </div>
          <pre className="p-4 bg-[#161617] text-[#F5F5F7] font-mono text-xs leading-relaxed overflow-x-auto">
            {data.fallbackSchemaSql}
          </pre>
        </section>
      )}

      {/* 主体左右分栏：左侧物理表清单 + 右侧单表原始内容与原始结构详情 */}
      {data.tables.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-[288px_minmax(0,1fr)] gap-5 items-start">
          <DatabaseTableSidebar
            filterKeyword={filterKeyword}
            onFilterKeywordChange={setFilterKeyword}
            filteredTables={filteredTables}
            activeTableName={activeTableName}
            onSelectTable={handleSelectTable}
          />

          {activeTable && (
            <div className="space-y-4 min-w-0">
              {/* 表头摘要与视图切换条 */}
              <section className="rounded-xl border border-black/[0.08] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-mono text-base font-semibold text-[#161617]">
                      `{activeTable.name}`
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyTextWithFeedback(activeTable.name, 'name')}
                      className="px-2 h-6 rounded border border-black/10 hover:border-black/25 text-[11px] text-[#6E6E73] transition-colors"
                    >
                      {copiedFlag === 'name' ? '已复制' : '复制表名'}
                    </button>
                    {activeTable.engine && (
                      <span className="px-2 py-0.5 rounded bg-black/[0.04] font-mono text-[11px] text-[#161617]">
                        ENGINE={activeTable.engine}
                      </span>
                    )}
                    {activeTable.rowFormat && (
                      <span className="px-2 py-0.5 rounded bg-black/[0.04] font-mono text-[11px] text-[#6E6E73]">
                        ROW_FORMAT={activeTable.rowFormat}
                      </span>
                    )}
                    {activeTable.collation && (
                      <span className="px-2 py-0.5 rounded bg-black/[0.04] font-mono text-[11px] text-[#6E6E73]">
                        {activeTable.collation}
                      </span>
                    )}
                  </div>

                  <SegmentedControl
                    options={VIEW_SECTION_OPTIONS}
                    value={viewSection}
                    onChange={setViewSection}
                  />
                </div>

                <div className="mt-3 pt-3 border-t border-black/[0.06] flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs font-mono text-[#6E6E73]">
                  <span>
                    精确行数:{' '}
                    <strong className="text-[#161617]">
                      {totalRowCount !== null
                        ? totalRowCount.toLocaleString()
                        : `~${activeTable.tableRows.toLocaleString()}`}
                    </strong>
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
                      Create_time:{' '}
                      <strong className="text-[#161617]">{String(activeTable.createTime)}</strong>
                    </span>
                  )}
                </div>
              </section>

              {(viewSection === 'all' || viewSection === 'rows') && (
                <DatabaseRowsBrowser
                  activeTable={activeTable}
                  rowsData={rowsData}
                  rowsLoading={rowsLoading}
                  rowsError={rowsError}
                  rowsPageSize={rowsPageSize}
                  rowsAppliedQuery={rowsAppliedQuery}
                  effectiveSortBy={effectiveSortBy}
                  effectiveSortOrder={effectiveSortOrder}
                  totalPages={totalPages}
                  expandedHeight={viewSection === 'rows'}
                  onApplySearch={handleApplyRowSearch}
                  onPageSizeChange={handlePageSizeChange}
                  onPageChange={setRowsPage}
                  onToggleSort={handleToggleColumnSort}
                  onRefreshRows={handleRefreshRowsForce}
                  onInspectRow={setInspectingRow}
                />
              )}

              <DatabaseSchemaSections
                activeTable={activeTable}
                viewSection={viewSection}
                normalizedKw={normalizedKw}
                copiedTableDdl={copiedFlag === 'table'}
                onCopyTableDdl={handleCopyTableDdl}
                onSelectTable={handleSelectTable}
              />
            </div>
          )}
        </div>
      )}

      <DatabaseRowModal
        activeTable={activeTable}
        inspectingRow={inspectingRow}
        copiedRow={copiedFlag === 'row'}
        onCopyRowJson={handleCopyRowJson}
        onClose={handleCloseRowModal}
      />
    </div>
  );
};
