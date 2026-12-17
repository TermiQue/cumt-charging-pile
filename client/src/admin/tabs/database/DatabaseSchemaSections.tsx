import React from 'react';
import { RawDatabaseTableSchema } from '../../adminTypes';

export type SchemaViewSection = 'all' | 'rows' | 'ddl' | 'columns' | 'indexes' | 'status';

interface DatabaseSchemaSectionsProps {
  activeTable: RawDatabaseTableSchema;
  viewSection: SchemaViewSection;
  normalizedKw: string;
  copiedTableDdl: boolean;
  onCopyTableDdl: () => void;
  onSelectTable: (tableName: string) => void;
}

export const DatabaseSchemaSections: React.FC<DatabaseSchemaSectionsProps> = React.memo(
  ({
    activeTable,
    viewSection,
    normalizedKw,
    copiedTableDdl,
    onCopyTableDdl,
    onSelectTable,
  }) => (
    <>
      {/* 区块 A：SHOW CREATE TABLE 原始建表 DDL */}
      {(viewSection === 'all' || viewSection === 'ddl') && (
        <section className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
          <div className="px-4 py-2.5 border-b border-black/[0.07] flex items-center justify-between gap-2 bg-black/[0.015]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-[#161617]">原始建表语句</span>
              <code className="font-mono text-[11.5px] text-[#428675] truncate">
                SHOW CREATE TABLE `{activeTable.name}`;
              </code>
            </div>
            <button
              type="button"
              onClick={onCopyTableDdl}
              className="shrink-0 px-2.5 h-7 rounded-md border border-black/10 bg-white hover:border-black/25 text-xs font-medium text-[#161617] transition-colors"
            >
              {copiedTableDdl ? '已复制 SQL' : '复制建表 SQL'}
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
        <section className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
          <div className="px-4 py-2.5 border-b border-black/[0.07] flex items-center justify-between gap-2 bg-black/[0.015]">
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
                <tr className="border-b border-black/[0.07] bg-black/[0.015] text-[11px] text-[#6E6E73]">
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
              <tbody className="divide-y divide-black/[0.05]">
                {activeTable.columns.map((col, idx) => {
                  const isHighlighted =
                    Boolean(normalizedKw) &&
                    (col.Field.toLowerCase().includes(normalizedKw) ||
                      col.Type.toLowerCase().includes(normalizedKw));

                  return (
                    <tr
                      key={col.Field}
                      className={
                        isHighlighted ? 'bg-[#428675]/[0.08]' : 'hover:bg-black/[0.015]'
                      }
                    >
                      <td className="py-2 pl-4 pr-2 text-[#8E8E93]">{idx + 1}</td>
                      <td className="py-2 px-2.5 font-semibold text-[#161617] whitespace-nowrap">
                        {col.Field}
                      </td>
                      <td className="py-2 px-2.5 text-[#007AFF] whitespace-nowrap">{col.Type}</td>
                      <td className="py-2 px-2.5 whitespace-nowrap">
                        <span
                          className={
                            col.Null === 'NO' ? 'text-[#161617] font-medium' : 'text-[#8E8E93]'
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
                          <span className="px-1.5 py-0.5 rounded bg-black/[0.05] text-[#6E6E73] text-[10.5px] font-medium">
                            {col.Key}
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-2.5 whitespace-nowrap">
                        {col.Default === null ? (
                          <span className="italic text-[#AEAEB2]">NULL</span>
                        ) : col.Default === '' ? (
                          <span className="px-1.5 py-0.5 rounded bg-black/[0.05] text-[#6E6E73] text-[11px]">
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
        <section className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
          <div className="px-4 py-2.5 border-b border-black/[0.07] flex items-center justify-between gap-2 bg-black/[0.015]">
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
                <tr className="border-b border-black/[0.07] bg-black/[0.015] text-[11px] text-[#6E6E73]">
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
              <tbody className="divide-y divide-black/[0.05]">
                {activeTable.indexes.map((idx, i) => (
                  <tr
                    key={`${idx.Key_name}_${idx.Seq_in_index}_${i}`}
                    className="hover:bg-black/[0.015]"
                  >
                    <td className="py-2 pl-4 pr-2.5 font-semibold text-[#161617] whitespace-nowrap">
                      {idx.Key_name}
                    </td>
                    <td className="py-2 px-2.5 whitespace-nowrap">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium ${
                          idx.Non_unique === 0
                            ? 'bg-[#428675]/15 text-[#428675]'
                            : 'bg-black/[0.05] text-[#6E6E73]'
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

          {activeTable.foreignKeys.length > 0 && (
            <div className="border-t border-black/[0.07]">
              <div className="px-4 py-2 bg-black/[0.015] border-b border-black/[0.07] flex items-center justify-between">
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
                    <tr className="border-b border-black/[0.05] text-[11px] text-[#6E6E73]">
                      <th className="py-2 pl-4 pr-2.5 font-medium">CONSTRAINT_NAME</th>
                      <th className="py-2 px-2.5 font-medium">COLUMN_NAME</th>
                      <th className="py-2 px-2.5 font-medium">REFERENCES</th>
                      <th className="py-2 px-2.5 font-medium">ON UPDATE</th>
                      <th className="py-2 pl-2.5 pr-4 font-medium">ON DELETE</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05]">
                    {activeTable.foreignKeys.map((fk) => (
                      <tr key={`${fk.constraintName}_${fk.columnName}`}>
                        <td className="py-2 pl-4 pr-2.5 font-semibold text-[#161617]">
                          {fk.constraintName}
                        </td>
                        <td className="py-2 px-2.5 text-[#007AFF]">{fk.columnName}</td>
                        <td className="py-2 px-2.5">
                          <button
                            type="button"
                            onClick={() => onSelectTable(fk.referencedTableName)}
                            className="text-[#428675] hover:underline font-medium"
                            title={`点击跳转查看 ${fk.referencedTableName} 表结构与内容`}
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
        <section className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
          <div className="px-4 py-2.5 border-b border-black/[0.07] flex items-center justify-between gap-2 bg-black/[0.015]">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-[#161617]">存储引擎原始状态字典</span>
              <code className="font-mono text-[11.5px] text-[#428675]">
                SHOW TABLE STATUS LIKE '{activeTable.name}';
              </code>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 divide-y sm:divide-y-0 gap-px bg-black/[0.05]">
            {Object.entries(activeTable.rawStatus).map(([k, v]) => (
              <div
                key={k}
                className="bg-white px-4 py-2.5 flex items-baseline justify-between gap-3 font-mono text-xs"
              >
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
    </>
  )
);
DatabaseSchemaSections.displayName = 'DatabaseSchemaSections';
