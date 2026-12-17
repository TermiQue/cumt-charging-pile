import React from 'react';
import { PortLiveDetail } from '../../../types';
import { AdminPileItem } from '../../adminTypes';

const PortMiniBars: React.FC<{
  ports: PortLiveDetail[] | undefined;
  brokenPorts: number[];
  portCount: number;
}> = React.memo(({ ports, brokenPorts, portCount }) => {
  const brokenSet = new Set(brokenPorts);

  if (!ports || ports.length === 0) {
    if (brokenSet.size === 0) {
      return <span className="text-[11px] text-[#8E8E93]">未采样</span>;
    }
    return (
      <div className="inline-flex items-center gap-[3px]">
        {Array.from({ length: portCount }, (_, idx) => {
          const portNum = idx + 1;
          const isBroken = brokenSet.has(portNum);
          return (
            <span
              key={portNum}
              title={
                isBroken
                  ? `${String(portNum).padStart(2, '0')}号口：已标注损坏`
                  : `${String(portNum).padStart(2, '0')}号口：未采样`
              }
              className={`w-[5px] h-4 rounded-full inline-block ${
                isBroken ? 'bg-[#AB372F] ring-1 ring-[#161617]/50' : 'bg-[#E5E5EA]'
              }`}
            />
          );
        })}
      </div>
    );
  }

  return (
    <div className="inline-flex items-center gap-[3px]">
      {ports.map((p) => {
        const isBroken = p.statusText === '损坏' || brokenSet.has(p.port);
        const bg = isBroken
          ? 'bg-[#AB372F] ring-1 ring-[#161617]/50'
          : p.statusText === '故障'
          ? 'bg-[#FF3B30] ring-1 ring-[#FF3B30]/40'
          : p.barState === 'available'
          ? 'bg-[#428675]'
          : p.barState === 'almost_full'
          ? 'bg-[#007AFF]'
          : p.statusText === '离线'
          ? 'bg-[#C7C7CC]'
          : 'bg-[#AB372F]';
        return (
          <span
            key={p.port}
            title={`${String(p.port).padStart(2, '0')}号口：${
              isBroken ? '损坏（人工标注）' : p.statusText
            }${!isBroken && p.powerW !== null ? ` (${p.powerW} W)` : ''}`}
            className={`w-[5px] h-4 rounded-full inline-block ${bg}`}
          />
        );
      })}
    </div>
  );
});
PortMiniBars.displayName = 'PortMiniBars';

interface PilesTableProps {
  loading: boolean;
  piles: AdminPileItem[];
  onQuickToggleActive: (pile: AdminPileItem) => void;
  onOpenPortTag: (pile: AdminPileItem) => void;
  onOpenEdit: (pile: AdminPileItem) => void;
}

/**
 * 隔离的 107 桩台账表格：打开或编辑弹窗时表格零重渲染
 */
export const PilesTable: React.FC<PilesTableProps> = React.memo(
  ({ loading, piles, onQuickToggleActive, onOpenPortTag, onOpenEdit }) => (
    <div className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
      {loading ? (
        <div className="p-8 text-center text-xs text-[#8E8E93]">加载充电桩台账中...</div>
      ) : piles.length === 0 ? (
        <div className="p-8 text-center text-xs text-[#8E8E93]">当前筛选条件下无匹配充电桩</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr className="border-b border-black/[0.07] bg-black/[0.015] text-[#8E8E93]">
                <th className="py-2.5 px-3 font-medium">显示名称 / 区域</th>
                <th className="py-2.5 px-3 font-medium">校区</th>
                <th className="py-2.5 px-3 font-medium">SUID</th>
                <th className="py-2.5 px-3 font-medium">12 路状态 / 损坏标注</th>
                <th className="py-2.5 px-3 font-medium">坐标 (经纬 / 地图)</th>
                <th className="py-2.5 px-3 font-medium text-right">置顶/查询</th>
                <th className="py-2.5 px-3 font-medium text-center">前台展示</th>
                <th className="py-2.5 px-3 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05]">
              {piles.map((pile) => {
                const st = pile.liveStatus;
                const faultCount = st?.ports?.filter((p) => p.statusText === '故障').length ?? 0;
                const brokenPorts = pile.brokenPorts || [];
                return (
                  <tr
                    key={pile.suid}
                    className={`hover:bg-black/[0.015] ${
                      !pile.isActive ? 'opacity-55 bg-black/[0.01]' : ''
                    }`}
                  >
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-[#161617]">{pile.displayName}</div>
                      <div className="text-[11px] text-[#8E8E93]">{pile.regionName}</div>
                    </td>
                    <td className="py-2.5 px-3 text-[#6E6E73]">
                      {pile.campusCode === 'wc' ? '文昌' : '南湖'}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-[#6E6E73]">
                      {pile.suid}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <PortMiniBars
                          ports={st?.ports}
                          brokenPorts={brokenPorts}
                          portCount={pile.portCount || 12}
                        />
                        {st && !st.online && (
                          <span className="px-1.5 py-0.5 rounded bg-[#AB372F]/10 text-[#AB372F] text-[10.5px] font-medium">
                            离线
                          </span>
                        )}
                        {faultCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-[#AB372F]/10 text-[#AB372F] text-[10.5px] font-medium">
                            故障×{faultCount}
                          </span>
                        )}
                        {brokenPorts.length > 0 && (
                          <button
                            type="button"
                            onClick={() => onOpenPortTag(pile)}
                            className="px-1.5 py-0.5 rounded bg-[#AB372F] text-white text-[10.5px] font-medium hover:bg-[#922E27] transition-colors"
                            title="点击调整损坏端口标注"
                          >
                            损坏:{' '}
                            {brokenPorts.map((n) => String(n).padStart(2, '0')).join(',')}
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-[11px] text-[#6E6E73]">
                      <div>
                        {pile.longitude.toFixed(5)}, {pile.latitude.toFixed(5)}
                      </div>
                      <div className="text-[#8E8E93]">
                        map ({pile.mapX}, {pile.mapY})
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#6E6E73]">
                      {pile.pinCount} / {pile.hitCount}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <button
                        type="button"
                        onClick={() => onQuickToggleActive(pile)}
                        className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                          pile.isActive
                            ? 'bg-[#428675]/12 text-[#428675] hover:bg-[#428675]/20'
                            : 'bg-black/[0.06] text-[#8E8E93] hover:bg-black/10'
                        }`}
                      >
                        {pile.isActive ? '启用中' : '已停用'}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenPortTag(pile)}
                          className={`px-2.5 py-1 rounded-md border font-medium transition-colors ${
                            brokenPorts.length > 0
                              ? 'border-[#AB372F]/35 bg-[#AB372F]/[0.06] text-[#AB372F] hover:bg-[#AB372F]/12'
                              : 'border-black/10 hover:border-black/25 text-[#161617]'
                          }`}
                        >
                          端口标注
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenEdit(pile)}
                          className="px-2.5 py-1 rounded-md border border-black/10 hover:border-black/25 text-[#161617] font-medium transition-colors"
                        >
                          编辑
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
);
PilesTable.displayName = 'PilesTable';
