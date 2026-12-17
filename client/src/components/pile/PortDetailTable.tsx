import React from 'react';
import { PileLiveStatus } from '../../types';
import { formatDurationCell, TEXT_COLOR_CLASS } from '../../utils/pileUtils';

interface PortDetailTableProps {
  status: PileLiveStatus | undefined;
  portCount: number;
  variant?: 'compact' | 'desktop';
}

/**
 * 12 路实时端口详情表（PileRow 移动端展开态与 DesktopDetailPane 桌面右栏共享，消除重复表格模板）
 */
export const PortDetailTable: React.FC<PortDetailTableProps> = React.memo(
  ({ status, portCount, variant = 'compact' }) => {
    const isDesktop = variant === 'desktop';

    return (
      <table
        className={`w-full table-fixed text-left border-collapse tabular-nums ${
          isDesktop ? 'text-[13px]' : 'text-[12.5px]'
        }`}
      >
        <colgroup>
          <col className={isDesktop ? 'w-[20%]' : 'w-[21%]'} />
          <col className="w-[25%]" />
          <col className={isDesktop ? 'w-[29%]' : 'w-[28%]'} />
          <col className="w-[26%]" />
        </colgroup>
        <thead>
          <tr
            className={`border-b border-black/[0.07] text-[#8E8E93] font-normal ${
              isDesktop ? 'text-[12px]' : 'text-[11.5px]'
            }`}
          >
            <th className={`${isDesktop ? 'py-2' : 'py-1.5'} pl-2.5 pr-1 font-normal`}>端口</th>
            <th className={`${isDesktop ? 'py-2' : 'py-1.5'} px-1.5 font-normal`}>状态</th>
            <th className={`${isDesktop ? 'py-2' : 'py-1.5'} px-1.5 font-normal`}>功率</th>
            <th className={`${isDesktop ? 'py-2' : 'py-1.5'} pl-1.5 pr-2 font-normal`}>时长</th>
          </tr>
        </thead>
        <tbody>
          {status?.ports?.length
            ? status.ports.map((p) => (
                <tr
                  key={p.port}
                  className={`border-b border-black/[0.04] last:border-b-0 ${
                    isDesktop ? 'hover:bg-black/[0.015] transition-colors' : ''
                  }`}
                >
                  <td className="py-1.5 pl-2.5 pr-1 text-[#161617] font-medium">{p.port}</td>
                  <td className={`py-1.5 px-1.5 font-medium ${TEXT_COLOR_CLASS[p.barState]}`}>
                    {p.statusText}
                  </td>
                  <td className="py-1.5 px-1.5 text-[#3A3A3C]">
                    {p.powerW !== null && p.barState !== 'available'
                      ? `${p.powerW.toFixed(1)} W`
                      : '—'}
                  </td>
                  <td className="py-1.5 pl-1.5 pr-2 text-[#6E6E73]">
                    {formatDurationCell(p.durationMinutes)}
                  </td>
                </tr>
              ))
            : Array.from({ length: portCount }, (_, i) => (
                <tr
                  key={i + 1}
                  className="border-b border-black/[0.04] last:border-b-0 animate-pulse"
                >
                  <td className="py-1.5 pl-2.5 pr-1 text-[#8E8E93] font-medium">{i + 1}</td>
                  <td className="py-1.5 px-1.5">
                    <span className="inline-block w-7 h-3 rounded bg-[#E5E5EA] align-middle" />
                  </td>
                  <td className="py-1.5 px-1.5 text-[#8E8E93]">—</td>
                  <td className="py-1.5 pl-1.5 pr-2 text-[#8E8E93]">—</td>
                </tr>
              ))}
        </tbody>
      </table>
    );
  }
);
PortDetailTable.displayName = 'PortDetailTable';
