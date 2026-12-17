import React from 'react';
import { RawDatabaseTableSchema } from '../../adminTypes';
import { AdminModal } from '../../components/AdminModal';

function formatInspectorFullValue(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val, null, 2);
    } catch {
      return String(val);
    }
  }
  const str = String(val);
  if (
    (str.startsWith('{') && str.endsWith('}')) ||
    (str.startsWith('[') && str.endsWith(']'))
  ) {
    try {
      return JSON.stringify(JSON.parse(str), null, 2);
    } catch {
      return str;
    }
  }
  return str;
}

interface DatabaseRowModalProps {
  activeTable: RawDatabaseTableSchema | null;
  inspectingRow: { rowIndex: number; record: Record<string, unknown> } | null;
  copiedRow: boolean;
  onCopyRowJson: () => void;
  onClose: () => void;
}

export const DatabaseRowModal: React.FC<DatabaseRowModalProps> = React.memo(
  ({ activeTable, inspectingRow, copiedRow, onCopyRowJson, onClose }) => (
    <AdminModal
      open={Boolean(inspectingRow && activeTable)}
      title="单行原始数据详情"
      subtitle={
        activeTable && inspectingRow ? `\`${activeTable.name}\` · #${inspectingRow.rowIndex}` : undefined
      }
      maxWidthClass="max-w-2xl"
      noPaddingBody
      headerRight={
        <button
          type="button"
          onClick={onCopyRowJson}
          className="px-2.5 h-7 rounded-md border border-black/10 bg-white hover:border-black/25 text-xs font-medium text-[#161617]"
        >
          {copiedRow ? '已复制 JSON' : '复制单行 JSON'}
        </button>
      }
      onClose={onClose}
    >
      {activeTable && inspectingRow && (
        <div className="divide-y divide-black/[0.05]">
          {activeTable.columns.map((col) => {
            const rawVal = inspectingRow.record[col.Field];
            const isNull = rawVal === null || rawVal === undefined;
            const formatted = formatInspectorFullValue(rawVal);
            const isMultiline = formatted.includes('\n') || formatted.length > 90;

            return (
              <div
                key={col.Field}
                className="px-5 py-2.5 grid grid-cols-1 sm:grid-cols-[190px_minmax(0,1fr)] gap-1.5 sm:gap-4 items-start font-mono text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-[#161617] break-all">{col.Field}</div>
                  <div className="text-[10.5px] text-[#007AFF]">{col.Type}</div>
                </div>

                <div className="min-w-0">
                  {isNull ? (
                    <span className="italic text-[#AEAEB2]">NULL</span>
                  ) : rawVal === '' ? (
                    <span className="px-1.5 py-0.5 rounded bg-black/[0.05] text-[#8E8E93] text-[11px]">
                      '' (空字符串)
                    </span>
                  ) : isMultiline ? (
                    <pre className="p-2.5 rounded-lg bg-[#161617] text-[#F5F5F7] text-[11.5px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-all">
                      {formatted}
                    </pre>
                  ) : (
                    <span className="text-[#161617] break-all">{formatted}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </AdminModal>
  )
);
DatabaseRowModal.displayName = 'DatabaseRowModal';
