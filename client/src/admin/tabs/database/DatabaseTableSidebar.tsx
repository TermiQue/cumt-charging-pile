import React from 'react';
import { RawDatabaseTableSchema } from '../../adminTypes';
import { formatBytes } from '../../components/adminUtils';

interface DatabaseTableSidebarProps {
  filterKeyword: string;
  onFilterKeywordChange: (val: string) => void;
  filteredTables: Array<{ table: RawDatabaseTableSchema; matchReason: string | null }>;
  activeTableName: string;
  onSelectTable: (tableName: string) => void;
}

export const DatabaseTableSidebar: React.FC<DatabaseTableSidebarProps> = React.memo(
  ({
    filterKeyword,
    onFilterKeywordChange,
    filteredTables,
    activeTableName,
    onSelectTable,
  }) => (
    <aside className="rounded-xl border border-black/[0.08] bg-white overflow-hidden lg:sticky lg:top-16">
      <div className="p-3 border-b border-black/[0.06]">
        <input
          type="search"
          value={filterKeyword}
          onChange={(e) => onFilterKeywordChange(e.target.value)}
          placeholder="检索表名 / 字段名 / 索引名..."
          autoComplete="off"
          className="w-full h-8 px-2.5 rounded-lg border border-black/10 focus:border-[#161617] focus:outline-none text-xs font-mono placeholder:font-sans"
        />
      </div>

      <div className="divide-y divide-black/[0.05] max-h-[calc(100dvh-210px)] overflow-y-auto">
        {filteredTables.length === 0 && (
          <div className="py-8 px-4 text-center text-xs text-[#8E8E93]">
            未匹配到包含 "{filterKeyword}" 的表或字段
          </div>
        )}

        {filteredTables.map(({ table, matchReason }) => {
          const isSelected = activeTableName === table.name;
          return (
            <button
              key={table.name}
              type="button"
              onClick={() => onSelectTable(table.name)}
              className={`w-full text-left px-3.5 py-2.5 transition-colors ${
                isSelected
                  ? 'bg-[#161617] text-white'
                  : 'bg-white hover:bg-black/[0.02] text-[#161617]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[12.5px] font-medium truncate">{table.name}</span>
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
                    isSelected ? 'bg-[#428675] text-white' : 'bg-[#428675]/10 text-[#428675]'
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
  )
);
DatabaseTableSidebar.displayName = 'DatabaseTableSidebar';
