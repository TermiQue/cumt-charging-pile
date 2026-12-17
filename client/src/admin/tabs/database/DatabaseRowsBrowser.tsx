import React, { useEffect, useState } from 'react';
import {
  AdminDatabaseTableRowsResponse,
  RawDatabaseTableSchema,
} from '../../adminTypes';

function formatCellPreview(val: unknown): {
  kind: 'null' | 'empty' | 'json' | 'text';
  text: string;
} {
  if (val === null || val === undefined) {
    return { kind: 'null', text: 'NULL' };
  }
  if (typeof val === 'object') {
    return { kind: 'json', text: JSON.stringify(val) };
  }
  const str = String(val);
  if (str === '') {
    return { kind: 'empty', text: "''" };
  }
  return { kind: 'text', text: str };
}

interface DatabaseRowsBrowserProps {
  activeTable: RawDatabaseTableSchema;
  rowsData: AdminDatabaseTableRowsResponse | null;
  rowsLoading: boolean;
  rowsError: string | null;
  rowsPageSize: number;
  rowsAppliedQuery: string;
  effectiveSortBy: string;
  effectiveSortOrder: 'ASC' | 'DESC';
  totalPages: number;
  expandedHeight: boolean;
  onApplySearch: (q: string) => void;
  onPageSizeChange: (size: number) => void;
  onPageChange: (page: number) => void;
  onToggleSort: (field: string) => void;
  onRefreshRows: () => void;
  onInspectRow: (row: { rowIndex: number; record: Record<string, unknown> }) => void;
}

/**
 * 隔离的原始数据行浏览器：
 * 内部持有搜索输入草稿，彻底避免在检索框敲字、或开关单行弹窗/筛选侧边栏时重绘 200 行 × 28 列网格。
 */
export const DatabaseRowsBrowser: React.FC<DatabaseRowsBrowserProps> = React.memo(
  ({
    activeTable,
    rowsData,
    rowsLoading,
    rowsError,
    rowsPageSize,
    rowsAppliedQuery,
    effectiveSortBy,
    effectiveSortOrder,
    totalPages,
    expandedHeight,
    onApplySearch,
    onPageSizeChange,
    onPageChange,
    onToggleSort,
    onRefreshRows,
    onInspectRow,
  }) => {
    const [searchInput, setSearchInput] = useState(rowsAppliedQuery);

    useEffect(() => {
      setSearchInput(rowsAppliedQuery);
    }, [rowsAppliedQuery, activeTable.name]);

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      onApplySearch(searchInput.trim());
    };

    const handleClear = () => {
      setSearchInput('');
      onApplySearch('');
    };

    const hasCurrentRows = Boolean(rowsData && rowsData.tableName === activeTable.name);

    return (
      <section className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
        {/* SQL 标题栏 */}
        <div className="px-4 py-2.5 border-b border-black/[0.07] flex flex-wrap items-center justify-between gap-2 bg-black/[0.015]">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="text-xs font-semibold text-[#161617] shrink-0">原始表内容</span>
            <code
              className="font-mono text-[11.5px] text-[#428675] truncate max-w-full"
              title={rowsData?.executedSql || `SELECT * FROM \`${activeTable.name}\`;`}
            >
              {hasCurrentRows
                ? rowsData!.executedSql
                : `SELECT * FROM \`${activeTable.name}\` LIMIT ${rowsPageSize};`}
            </code>
          </div>
          <span className="text-xs font-mono text-[#6E6E73] shrink-0">
            {hasCurrentRows ? `COUNT(*) = ${rowsData!.total.toLocaleString()} 行` : '加载中...'}
          </span>
        </div>

        {/* 检索、每页行数与刷新工具栏 */}
        <div className="px-4 py-2.5 border-b border-black/[0.05] flex flex-wrap items-center justify-between gap-2.5">
          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-1.5 flex-1 min-w-[220px] max-w-md"
          >
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={`在 ${activeTable.name} 全字段中检索内容...`}
              autoComplete="off"
              className="flex-1 h-8 px-2.5 rounded-lg border border-black/10 focus:border-[#161617] focus:outline-none text-xs font-mono placeholder:font-sans"
            />
            <button
              type="submit"
              className="px-2.5 h-8 rounded-lg bg-[#161617] hover:bg-[#2C2C2E] text-white text-xs font-medium shrink-0 transition-colors"
            >
              筛选
            </button>
            {rowsAppliedQuery && (
              <button
                type="button"
                onClick={handleClear}
                className="px-2 h-8 rounded-lg border border-black/10 hover:border-black/25 text-xs text-[#6E6E73] shrink-0"
              >
                清除
              </button>
            )}
          </form>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-[#8E8E93] hidden sm:inline">
              点击表头排序 · 点击任意行查看完整字段
            </span>
            <select
              value={rowsPageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="h-8 px-2 rounded-lg border border-black/10 bg-white text-xs font-mono text-[#161617] focus:outline-none"
            >
              <option value={20}>20 行/页</option>
              <option value={50}>50 行/页</option>
              <option value={100}>100 行/页</option>
              <option value={200}>200 行/页</option>
            </select>
            <button
              type="button"
              onClick={onRefreshRows}
              disabled={rowsLoading}
              className="px-2.5 h-8 rounded-lg border border-black/10 hover:border-black/25 disabled:opacity-50 text-xs font-medium text-[#161617] transition-colors"
            >
              {rowsLoading ? '查询中...' : '刷新表内容'}
            </button>
          </div>
        </div>

        {rowsError && (
          <div className="px-4 py-3 bg-[#AB372F]/[0.05] text-xs text-[#AB372F] border-b border-[#AB372F]/20">
            {rowsError}
          </div>
        )}

        {/* 原始行数据网格 */}
        <div
          className={`overflow-auto ${
            expandedHeight ? 'max-h-[calc(100dvh-300px)]' : 'max-h-[440px]'
          }`}
        >
          <table className="w-full text-left border-collapse font-mono text-xs">
            <thead className="sticky top-0 z-10 bg-[#FAFAFC] shadow-[0_1px_0_rgba(0,0,0,0.08)]">
              <tr className="text-[11px] text-[#6E6E73]">
                <th className="py-2 pl-4 pr-2 font-medium whitespace-nowrap bg-[#FAFAFC]">#</th>
                {activeTable.columns.map((col) => {
                  const isSorted = effectiveSortBy === col.Field;
                  return (
                    <th
                      key={col.Field}
                      onClick={() => onToggleSort(col.Field)}
                      className="py-2 px-2.5 font-medium whitespace-nowrap cursor-pointer select-none hover:bg-black/[0.04] transition-colors bg-[#FAFAFC]"
                      title={`点击按 ${col.Field} (${col.Type}) 排序`}
                    >
                      <div className="flex items-center gap-1">
                        <span
                          className={
                            isSorted ? 'text-[#161617] font-semibold' : 'text-[#161617]'
                          }
                        >
                          {col.Field}
                        </span>
                        {col.Key === 'PRI' && (
                          <span className="text-[9.5px] px-1 rounded bg-[#428675]/15 text-[#428675] font-semibold">
                            PK
                          </span>
                        )}
                        {isSorted && (
                          <span className="text-[#428675] font-bold">
                            {effectiveSortOrder === 'DESC' ? '↓' : '↑'}
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-[#8E8E93] font-normal">{col.Type}</div>
                    </th>
                  );
                })}
              </tr>
            </thead>

            <tbody className="divide-y divide-black/[0.05]">
              {rowsLoading && !hasCurrentRows && (
                <tr>
                  <td
                    colSpan={activeTable.columns.length + 1}
                    className="py-12 text-center text-xs font-sans text-[#8E8E93]"
                  >
                    正在读取 `{activeTable.name}` 原始行数据...
                  </td>
                </tr>
              )}

              {hasCurrentRows && rowsData!.rows.length === 0 && (
                <tr>
                  <td
                    colSpan={activeTable.columns.length + 1}
                    className="py-10 text-center text-xs font-sans text-[#8E8E93]"
                  >
                    {rowsAppliedQuery
                      ? `当前表中没有匹配 "${rowsAppliedQuery}" 的记录`
                      : '当前物理表暂无数据记录 (0 rows)'}
                  </td>
                </tr>
              )}

              {hasCurrentRows &&
                rowsData!.rows.map((row, idx) => {
                  const absRowNum = (rowsData!.page - 1) * rowsData!.pageSize + idx + 1;
                  return (
                    <tr
                      key={absRowNum}
                      onClick={() => onInspectRow({ rowIndex: absRowNum, record: row })}
                      className="hover:bg-[#428675]/[0.06] cursor-pointer transition-colors"
                      title="点击检视该行全部原始字段与格式化 JSON"
                    >
                      <td className="py-2 pl-4 pr-2 text-[#8E8E93] whitespace-nowrap">
                        {absRowNum}
                      </td>
                      {activeTable.columns.map((col) => {
                        const cell = formatCellPreview(row[col.Field]);
                        return (
                          <td
                            key={col.Field}
                            className="py-2 px-2.5 whitespace-nowrap max-w-[280px] truncate"
                            title={cell.text}
                          >
                            {cell.kind === 'null' ? (
                              <span className="italic text-[#AEAEB2]">NULL</span>
                            ) : cell.kind === 'empty' ? (
                              <span className="px-1 py-0.5 rounded bg-black/[0.05] text-[#8E8E93] text-[10.5px]">
                                ''
                              </span>
                            ) : cell.kind === 'json' ? (
                              <span className="text-[#428675]">{cell.text}</span>
                            ) : (
                              <span className="text-[#161617]">{cell.text}</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>

        {/* 分页底栏 */}
        {hasCurrentRows && (
          <div className="px-4 py-2.5 border-t border-black/[0.07] bg-black/[0.015] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="font-mono text-[#6E6E73]">
              {rowsData!.total > 0 ? (
                <>
                  显示第{' '}
                  <strong className="text-[#161617]">
                    {(rowsData!.page - 1) * rowsData!.pageSize + 1}
                  </strong>
                  –
                  <strong className="text-[#161617]">
                    {Math.min(rowsData!.page * rowsData!.pageSize, rowsData!.total)}
                  </strong>{' '}
                  行 · 共{' '}
                  <strong className="text-[#161617]">{rowsData!.total.toLocaleString()}</strong> 行
                </>
              ) : (
                '共 0 行'
              )}
            </div>

            <div className="flex items-center gap-1.5 font-mono">
              <button
                type="button"
                disabled={rowsData!.page <= 1 || rowsLoading}
                onClick={() => onPageChange(1)}
                className="px-2 h-7 rounded border border-black/10 bg-white disabled:opacity-40 hover:border-black/25 text-[#161617]"
              >
                首页
              </button>
              <button
                type="button"
                disabled={rowsData!.page <= 1 || rowsLoading}
                onClick={() => onPageChange(Math.max(1, rowsData!.page - 1))}
                className="px-2.5 h-7 rounded border border-black/10 bg-white disabled:opacity-40 hover:border-black/25 text-[#161617]"
              >
                上一页
              </button>
              <span className="px-2 text-[#6E6E73]">
                {rowsData!.page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={rowsData!.page >= totalPages || rowsLoading}
                onClick={() => onPageChange(Math.min(totalPages, rowsData!.page + 1))}
                className="px-2.5 h-7 rounded border border-black/10 bg-white disabled:opacity-40 hover:border-black/25 text-[#161617]"
              >
                下一页
              </button>
              <button
                type="button"
                disabled={rowsData!.page >= totalPages || rowsLoading}
                onClick={() => onPageChange(totalPages)}
                className="px-2 h-7 rounded border border-black/10 bg-white disabled:opacity-40 hover:border-black/25 text-[#161617]"
              >
                末页
              </button>
            </div>
          </div>
        )}
      </section>
    );
  }
);
DatabaseRowsBrowser.displayName = 'DatabaseRowsBrowser';
