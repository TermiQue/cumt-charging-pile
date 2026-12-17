import React, { useMemo } from 'react';
import { ChargingPileItem, PileLiveStatus } from '../types';
import { useCampusVectorLayer } from '../utils/campusVectorLoader';
import { CampusBasemapSvg } from './map/CampusBasemapSvg';
import { MiniProgramActions } from './MiniProgramActions';

interface SplitMiniMapProps {
  pile: ChargingPileItem;
  status: PileLiveStatus | undefined;
  tall?: boolean;
}

/**
 * 局部小地图画布层：与实时 status 解耦，20 秒状态心跳不触发底图 SVG 与标注的重算重绘
 */
const MiniMapCanvas: React.FC<{ pile: ChargingPileItem }> = React.memo(({ pile }) => {
  const campusGeo = useCampusVectorLayer(pile.campusCode);
  const cx = pile.mapX;
  const cy = pile.mapY;
  const spanX = pile.campusCode === 'nh' ? 450 : 460;
  const spanY = pile.campusCode === 'nh' ? 288 : 294;
  const vb = `${(cx - spanX / 2).toFixed(1)} ${(cy - spanY / 2).toFixed(1)} ${spanX} ${spanY}`;

  const visibleLabels = useMemo(() => {
    if (!campusGeo) return [];
    const maxDx = spanX * 0.62;
    const maxDy = spanY * 0.62;
    return campusGeo.l.filter(
      ([lx, ly]) => Math.abs(lx - cx) <= maxDx && Math.abs(ly - cy) <= maxDy
    );
  }, [campusGeo, cx, cy, spanX, spanY]);

  const nearbyPiles = useMemo(() => {
    if (!campusGeo) return [];
    const maxDx = spanX * 0.58;
    const maxDy = spanY * 0.58;
    return campusGeo.piles.filter(
      ([suid, px, py]) =>
        suid !== pile.suid && Math.abs(px - cx) <= maxDx && Math.abs(py - cy) <= maxDy
    );
  }, [campusGeo, pile.suid, cx, cy, spanX, spanY]);

  if (!campusGeo) {
    return <div className="absolute inset-0 bg-[#F3F5F3] animate-pulse" />;
  }

  return (
    <svg
      viewBox={vb}
      preserveAspectRatio="xMidYMid slice"
      className="absolute inset-0 w-full h-full block"
      aria-label={`${pile.name} 位置小地图`}
    >
      <CampusBasemapSvg campusGeo={campusGeo} variant="mini" />

      {visibleLabels.map(([lx, ly, label], idx) => (
        <text
          key={`${lx}-${ly}-${idx}`}
          x={lx}
          y={ly}
          fontSize="14.5"
          fontWeight="500"
          fill="#64748B"
          textAnchor="middle"
        >
          {label}
        </text>
      ))}

      {nearbyPiles.map(([suid, px, py]) => (
        <circle key={suid} cx={px} cy={py} r="3.8" fill="#94A3B8" opacity="0.72" />
      ))}

      <circle cx={cx} cy={cy} r="15" fill="#428675" opacity="0.20" />
      <circle cx={cx} cy={cy} r="6.5" fill="#428675" stroke="#FFFFFF" strokeWidth="2.1" />
    </svg>
  );
});
MiniMapCanvas.displayName = 'MiniMapCanvas';

export const SplitMiniMap: React.FC<SplitMiniMapProps> = React.memo(
  ({ pile, status, tall = false }) => {
    const totalPorts = status?.portCount || pile.portCount || 12;
    const hasCounts = Boolean(status?.ports?.length);

    return (
      <div className="grid grid-cols-12 border-t border-b border-black/[0.06] bg-white">
        {/* 左侧分割：高精局部矢量小地图 */}
        <div
          className={`col-span-7 sm:col-span-8 lg:col-span-7 relative ${
            tall ? 'min-h-[178px]' : 'min-h-[144px]'
          } h-full overflow-hidden border-r border-black/[0.06] bg-[#F3F5F3]`}
        >
          <MiniMapCanvas pile={pile} />
        </div>

        {/* 右侧分割：纯白底，展示【可用 X/12、将满 Y/12】、【小程序跳转文字按钮】与底部【桩号 suid】 */}
        <div className="col-span-5 sm:col-span-4 lg:col-span-5 px-2.5 sm:px-3 py-2.5 sm:py-3 bg-white flex flex-col justify-between gap-1.5 text-xs">
          <div className="space-y-1.5 tabular-nums">
            <div className="flex items-baseline gap-1.5 text-[13px] leading-snug">
              <span className="text-[#428675] font-medium">可用</span>
              <span className="text-[#161617] font-semibold">
                {hasCounts ? status!.availableCount : '—'}/{totalPorts}
              </span>
            </div>
            <div className="flex items-baseline gap-1.5 text-[13px] leading-snug">
              <span className="text-[#007AFF] font-medium">将满</span>
              <span className="text-[#161617] font-semibold">
                {hasCounts ? status!.almostFullCount : '—'}/{totalPorts}
              </span>
            </div>
          </div>

          <MiniProgramActions pile={pile} layout="stacked" />

          <div className="pt-1.5 border-t border-black/[0.05]">
            <div className="text-[10.5px] text-[#8E8E93] font-mono break-all leading-tight">
              {pile.suid}
            </div>
          </div>
        </div>
      </div>
    );
  }
);
SplitMiniMap.displayName = 'SplitMiniMap';
