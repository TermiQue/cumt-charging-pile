import React, { useMemo, useState } from 'react';
import miniMapData from '../data/campusMiniMap.json';
import { CampusCode, ChargingPileItem, PileLiveStatus } from '../types';
import {
  deriveGroupBaseName,
  formatDistanceTag,
  formatDurationCell,
  TEXT_COLOR_CLASS,
} from '../utils/pileUtils';
import { CampusVectorLayer } from './CampusVectorLayers';
import { SplitMiniMap } from './SplitMiniMap';

interface DesktopDetailPaneProps {
  campus: CampusCode;
  piles: ChargingPileItem[];
  selectedPile: ChargingPileItem | null;
  statuses: Record<string, PileLiveStatus>;
  isLoggedIn: boolean;
  isPinned: boolean;
  pinBusy: boolean;
  onSelectPile: (suid: string) => void;
  onCloseSelection: () => void;
  onOpenMapMode: () => void;
  onRequireAuthForPin: () => void;
  onPinToggle: (suid: string, currentlyPinned: boolean) => void;
}

const OVERVIEW_VIEWBOX: Record<CampusCode, string> = {
  nh: '55 240 1670 1290',
  wc: '45 45 1115 990',
};

export const DesktopDetailPane: React.FC<DesktopDetailPaneProps> = React.memo(
  ({
    campus,
    piles,
    selectedPile,
    statuses,
    isLoggedIn,
    isPinned,
    pinBusy,
    onSelectPile,
    onCloseSelection,
    onOpenMapMode,
    onRequireAuthForPin,
    onPinToggle,
  }) => {
    const [hoveredGroupKey, setHoveredGroupKey] = useState<string | null>(null);

    const campusGeo = (
      campus === 'nh' ? miniMapData.nh : miniMapData.wc
    ) as unknown as CampusVectorLayer;

    const overviewGroups = useMemo(() => {
      const map = new Map<string, ChargingPileItem[]>();
      for (const p of piles) {
        if (p.campusCode !== campus) continue;
        const base = deriveGroupBaseName(p.name);
        const key = `${campus}:${base}`;
        const arr = map.get(key);
        if (arr) arr.push(p);
        else map.set(key, [p]);
      }

      const out: Array<{
        key: string;
        baseName: string;
        x: number;
        y: number;
        firstSuid: string;
        count: number;
        color: string;
      }> = [];

      map.forEach((list, key) => {
        let sx = 0;
        let sy = 0;
        let loaded = 0;
        let avail = 0;
        let almost = 0;
        for (const p of list) {
          sx += p.mapX;
          sy += p.mapY;
          const st = statuses[p.suid];
          if (st?.ports?.length) {
            loaded += 1;
            avail += st.availableCount || 0;
            almost += st.almostFullCount || 0;
          }
        }
        let color = '#94A3B8';
        if (loaded > 0) {
          if (avail > 0) color = '#428675';
          else if (almost > 0) color = '#007AFF';
          else color = '#AB372F';
        }
        out.push({
          key,
          baseName: deriveGroupBaseName(list[0].name),
          x: sx / list.length,
          y: sy / list.length,
          firstSuid: list[0].suid,
          count: list.length,
          color,
        });
      });

      return out;
    }, [piles, campus, statuses]);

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
                aria-label={isLoggedIn && isPinned ? '取消置顶' : '置顶充电桩'}
                title={isLoggedIn && isPinned ? '取消置顶' : '置顶充电桩'}
                onClick={() => {
                  if (!isLoggedIn) {
                    onRequireAuthForPin();
                    return;
                  }
                  onPinToggle(selectedPile.suid, isPinned);
                }}
                className={`w-7 h-7 flex items-center justify-center rounded-md transition-colors disabled:opacity-45 ${
                  isLoggedIn && isPinned
                    ? 'text-[#428675]'
                    : 'text-[#8E8E93] hover:text-[#161617]'
                }`}
              >
                <svg
                  width="16.5"
                  height="16.5"
                  viewBox="0 0 24 24"
                  fill={isLoggedIn && isPinned ? 'currentColor' : 'none'}
                  stroke="currentColor"
                  strokeWidth={isLoggedIn && isPinned ? '1.5' : '1.85'}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M16 3l-1.8 1.8 1.4 5.6 2.1 2.1H6.3l2.1-2.1 1.4-5.6L8 3h8z" />
                  <line x1="12" y1="14.5" x2="12" y2="21" />
                </svg>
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
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                >
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            </div>
          </div>

          <SplitMiniMap pile={selectedPile} status={status} tall={true} />

          <div className="pt-2.5 bg-white">
            <table className="w-full table-fixed text-left border-collapse text-[13px] tabular-nums">
              <colgroup>
                <col className="w-[20%]" />
                <col className="w-[25%]" />
                <col className="w-[29%]" />
                <col className="w-[26%]" />
              </colgroup>
              <thead>
                <tr className="border-b border-black/[0.07] text-[12px] text-[#8E8E93] font-normal">
                  <th className="py-2 pl-2.5 pr-1 font-normal">端口</th>
                  <th className="py-2 px-1.5 font-normal">状态</th>
                  <th className="py-2 px-1.5 font-normal">功率</th>
                  <th className="py-2 pl-1.5 pr-2 font-normal">时长</th>
                </tr>
              </thead>
              <tbody>
                {status?.ports?.length
                  ? status.ports.map((p) => (
                      <tr
                        key={p.port}
                        className="border-b border-black/[0.04] last:border-b-0 hover:bg-black/[0.015] transition-colors"
                      >
                        <td className="py-1.5 pl-2.5 pr-1 text-[#161617] font-medium">
                          {p.port}
                        </td>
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
          </div>
        </aside>
      );
    }

    const dotR = campus === 'nh' ? 23 : 16;
    const labelFont = campus === 'nh' ? 34 : 24;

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
          <svg
            viewBox={OVERVIEW_VIEWBOX[campus]}
            preserveAspectRatio="xMidYMid meet"
            className="w-full h-full block"
          >
            <path
              d={campusGeo.c}
              fill="#FCFBF8"
              stroke="#CBD5E1"
              strokeWidth="4"
              strokeDasharray="14 9"
            />
            {campusGeo.p && <path d={campusGeo.p} fill="#E2F1E6" fillRule="evenodd" />}
            {campusGeo.pl && <path d={campusGeo.pl} fill="#EFECE6" />}
            {campusGeo.w && <path d={campusGeo.w} fill="#D5EBFA" fillRule="evenodd" />}
            {campusGeo.mr && (
              <path
                d={campusGeo.mr}
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {campusGeo.cr && (
              <path
                d={campusGeo.cr}
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="11"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {campusGeo.b && (
              <path
                d={campusGeo.b}
                fill="#E5E8EC"
                fillRule="evenodd"
                stroke="#CBD5E1"
                strokeWidth="1.5"
              />
            )}

            {campusGeo.l
              .filter(([, , , tier]) => (tier ?? 2) === 1)
              .map(([lx, ly, label], idx) => (
                <text
                  key={idx}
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

            {overviewGroups.map((g) => {
              const isHovered = hoveredGroupKey === g.key;
              return (
                <g
                  key={g.key}
                  onMouseEnter={() => setHoveredGroupKey(g.key)}
                  onMouseLeave={() =>
                    setHoveredGroupKey((prev) => (prev === g.key ? null : prev))
                  }
                  onClick={() => onSelectPile(g.firstSuid)}
                  className="cursor-pointer"
                >
                  <circle cx={g.x} cy={g.y} r={dotR * 1.9} fill="transparent" />
                  {isHovered && (
                    <circle cx={g.x} cy={g.y} r={dotR * 1.85} fill={g.color} opacity="0.24" />
                  )}
                  <circle
                    cx={g.x}
                    cy={g.y}
                    r={isHovered ? dotR * 1.2 : dotR}
                    fill={g.color}
                    stroke="#FFFFFF"
                    strokeWidth={dotR * 0.26}
                  />
                </g>
              );
            })}
          </svg>

          {hoveredGroupKey && (
            <div className="absolute bottom-2.5 left-3 pointer-events-none px-2.5 py-1 rounded-md bg-white/90 backdrop-blur-sm border border-black/[0.06] text-[12px] text-[#161617] shadow-sm">
              {(() => {
                const g = overviewGroups.find((item) => item.key === hoveredGroupKey);
                return g ? `${g.baseName}（${g.count}台）· 点击查看` : '';
              })()}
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
