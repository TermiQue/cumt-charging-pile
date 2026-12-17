import React, { useMemo, useState } from 'react';
import { CampusCode, ChargingPileItem, PileLiveStatus } from '../types';
import { CampusVectorLayer, useCampusVectorLayer } from '../utils/campusVectorLoader';
import { buildPileGroupClusters, summarizeGroupStatuses } from '../utils/pileGrouping';
import { formatDistanceTag } from '../utils/pileUtils';
import { CampusBasemapSvg } from './map/CampusBasemapSvg';
import { PortDetailTable } from './pile/PortDetailTable';
import { SplitMiniMap } from './SplitMiniMap';
import { CloseIcon, PinIcon } from './ui/Icons';

interface DesktopDetailPaneProps {
  campus: CampusCode;
  piles: ChargingPileItem[];
  selectedPile: ChargingPileItem | null;
  statuses: Record<string, PileLiveStatus>;
  isPinned: boolean;
  pinBusy: boolean;
  onSelectPile: (suid: string) => void;
  onCloseSelection: () => void;
  onOpenMapMode: () => void;
  onPinToggle: (suid: string, currentlyPinned: boolean) => void;
}

const OVERVIEW_VIEWBOX: Record<CampusCode, string> = {
  nh: '55 240 1670 1290',
  wc: '45 45 1115 990',
};

/**
 * 静态概览底图 + 一级地标层：与悬浮态/实时状态严格隔离
 */
const OverviewBasemapWithLabels: React.FC<{
  campusGeo: CampusVectorLayer;
  labelFont: number;
}> = React.memo(({ campusGeo, labelFont }) => {
  const tier1Labels = useMemo(
    () => campusGeo.l.filter(([, , , tier]) => (tier ?? 2) === 1),
    [campusGeo]
  );

  return (
    <>
      <CampusBasemapSvg campusGeo={campusGeo} variant="overview" />
      {tier1Labels.map(([lx, ly, label], idx) => (
        <text
          key={`${lx}-${ly}-${idx}`}
          x={lx}
          y={ly}
          fontSize={labelFont}
          fontWeight="600"
          fill="#64748B"
          stroke="#FCFBF8"
          strokeWidth={labelFont * 0.22}
          paintOrder="stroke"
          textAnchor="middle"
          className="pointer-events-none"
        >
          {label}
        </text>
      ))}
    </>
  );
});
OverviewBasemapWithLabels.displayName = 'OverviewBasemapWithLabels';

export const DesktopDetailPane: React.FC<DesktopDetailPaneProps> = React.memo(
  ({
    campus,
    piles,
    selectedPile,
    statuses,
    isPinned,
    pinBusy,
    onSelectPile,
    onCloseSelection,
    onOpenMapMode,
    onPinToggle,
  }) => {
    const [hoveredGroupKey, setHoveredGroupKey] = useState<string | null>(null);
    const campusGeo = useCampusVectorLayer(campus);

    // 静态分组仅在校区或桩列表变化时重算
    const staticGroups = useMemo(
      () => buildPileGroupClusters(piles, campus),
      [piles, campus]
    );

    // 动态颜色汇总仅在实时状态更新时重算
    const groupStatusMap = useMemo(
      () => summarizeGroupStatuses(staticGroups, statuses),
      [staticGroups, statuses]
    );

    const campusStats = useMemo(() => {
      let loadedPiles = 0;
      let availPorts = 0;
      let almostPorts = 0;
      for (const p of piles) {
        const st = statuses[p.suid];
        if (st?.ports?.length) {
          loadedPiles += 1;
          availPorts += st.availableCount || 0;
          almostPorts += st.almostFullCount || 0;
        }
      }
      return {
        totalPiles: piles.length,
        loadedPiles,
        availPorts,
        almostPorts,
      };
    }, [piles, statuses]);

    if (selectedPile) {
      const status = statuses[selectedPile.suid];
      const portCount = status?.portCount || selectedPile.portCount || 12;
      const distTag = formatDistanceTag(selectedPile.distanceMeters);

      return (
        <aside
          aria-label={`${selectedPile.name} 实时详情分栏`}
          className="sticky top-16 bg-white select-none"
        >
          <div className="pb-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-[17px] font-medium text-[#161617] truncate">
                {selectedPile.name}
              </h3>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={pinBusy}
                aria-label={isPinned ? '取消置顶' : '置顶充电桩'}
                title={isPinned ? '取消置顶' : '置顶充电桩'}
                onClick={() => onPinToggle(selectedPile.suid, isPinned)}
                className={`w-7 h-7 flex items-center justify-center rounded-md transition-colors disabled:opacity-45 ${
                  isPinned ? 'text-[#428675]' : 'text-[#8E8E93] hover:text-[#161617]'
                }`}
              >
                <PinIcon filled={isPinned} />
              </button>

              {distTag && (
                <span className="text-[12.5px] text-[#8E8E93] tabular-nums">{distTag}</span>
              )}

              <button
                type="button"
                onClick={onCloseSelection}
                aria-label="关闭详情分栏"
                title="关闭详情 (Esc)"
                className="w-7 h-7 flex items-center justify-center rounded-md text-[#8E8E93] hover:text-[#161617] hover:bg-black/[0.04] transition-colors"
              >
                <CloseIcon size={14} strokeWidth={1.75} />
              </button>
            </div>
          </div>

          <SplitMiniMap pile={selectedPile} status={status} tall={true} />

          <div className="pt-2.5 bg-white">
            <PortDetailTable status={status} portCount={portCount} variant="desktop" />
          </div>
        </aside>
      );
    }

    const dotR = campus === 'nh' ? 23 : 16;
    const labelFont = campus === 'nh' ? 34 : 24;
    const hoveredGroup = hoveredGroupKey
      ? staticGroups.find((item) => item.key === hoveredGroupKey) || null
      : null;

    return (
      <aside
        aria-label="校区充电桩组团概览分栏"
        className="sticky top-16 bg-white select-none"
      >
        <div className="pb-2.5 flex items-center justify-between gap-2">
          <h3 className="text-[14.5px] font-medium text-[#161617]">
            {campus === 'nh' ? '南湖校区' : '文昌校区'} · 充电组团分布
          </h3>
          <button
            type="button"
            onClick={onOpenMapMode}
            className="text-[12.5px] text-[#428675] hover:text-[#356f60] font-medium transition-colors"
          >
            全屏交互地图 →
          </button>
        </div>

        <div className="relative h-[320px] xl:h-[350px] border-t border-b border-black/[0.06] bg-[#F3F5F3] overflow-hidden">
          {campusGeo ? (
            <svg
              viewBox={OVERVIEW_VIEWBOX[campus]}
              preserveAspectRatio="xMidYMid meet"
              className="w-full h-full block"
            >
              <OverviewBasemapWithLabels campusGeo={campusGeo} labelFont={labelFont} />

              {staticGroups.map((g) => {
                const isHovered = hoveredGroupKey === g.key;
                const color = groupStatusMap.get(g.key)?.color || '#94A3B8';
                return (
                  <g
                    key={g.key}
                    onMouseEnter={() => setHoveredGroupKey(g.key)}
                    onMouseLeave={() =>
                      setHoveredGroupKey((prev) => (prev === g.key ? null : prev))
                    }
                    onClick={() => onSelectPile(g.piles[0].suid)}
                    className="cursor-pointer"
                  >
                    <circle cx={g.x} cy={g.y} r={dotR * 1.9} fill="transparent" />
                    {isHovered && (
                      <circle cx={g.x} cy={g.y} r={dotR * 1.85} fill={color} opacity="0.24" />
                    )}
                    <circle
                      cx={g.x}
                      cy={g.y}
                      r={isHovered ? dotR * 1.2 : dotR}
                      fill={color}
                      stroke="#FFFFFF"
                      strokeWidth={dotR * 0.26}
                    />
                  </g>
                );
              })}
            </svg>
          ) : (
            <div className="w-full h-full bg-[#F3F5F3] animate-pulse" />
          )}

          {hoveredGroup && (
            <div className="absolute bottom-2.5 left-3 pointer-events-none px-2.5 py-1 rounded-md bg-white/90 backdrop-blur-sm border border-black/[0.06] text-[12px] text-[#161617] shadow-sm">
              {`${hoveredGroup.baseName}（${hoveredGroup.piles.length}台）· 点击查看`}
            </div>
          )}
        </div>

        <div className="pt-3 space-y-2 text-[12.5px] text-[#6E6E73] tabular-nums">
          <div className="flex items-center justify-between">
            <span>
              共 <strong className="text-[#161617] font-medium">{campusStats.totalPiles}</strong> 台充电桩（已就绪{' '}
              <strong className="text-[#161617] font-medium">{campusStats.loadedPiles}</strong> 台）
            </span>
            <div className="flex items-center gap-3">
              <span>
                <span className="text-[#428675]">可用 </span>
                <strong className="text-[#161617] font-semibold">{campusStats.availPorts}</strong>
              </span>
              <span>
                <span className="text-[#007AFF]">将满 </span>
                <strong className="text-[#161617] font-semibold">{campusStats.almostPorts}</strong>
              </span>
            </div>
          </div>
          <p className="text-[11.5px] text-[#8E8E93] leading-relaxed">
            点击左侧任意充电桩或上方地图圆点即可在此分栏固定查看 12 路实时端口功率与时长；鼠标掠过左侧色条可即时预览单口状态，按{' '}
            <kbd className="px-1.5 py-0.5 text-[10.5px] font-mono bg-black/[0.04] border border-black/[0.08] rounded text-[#3A3A3C]">
              /
            </kbd>{' '}
            键快速聚焦搜索。
          </p>
        </div>
      </aside>
    );
  }
);
DesktopDetailPane.displayName = 'DesktopDetailPane';
