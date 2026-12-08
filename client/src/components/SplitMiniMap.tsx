import React from 'react';
import miniMapData from '../data/campusMiniMap.json';
import { ChargingPileItem } from '../types';

interface SplitMiniMapProps {
  pile: ChargingPileItem;
}

function formatOptionalDistance(meters: number | null): string | null {
  if (meters === null) return null;
  if (meters < 1000) return `${meters}m`;
  return `${(meters / 1000).toFixed(1)}km`;
}

export const SplitMiniMap: React.FC<SplitMiniMapProps> = ({ pile }) => {
  const campusGeo = pile.campusCode === 'nh' ? miniMapData.nh : miniMapData.wc;
  const cx = pile.mapX;
  const cy = pile.mapY;
  // 缩小比例尺（扩大视窗跨度），展示更大范围的周边道路、水系、楼宇与相邻充电桩
  const spanX = pile.campusCode === 'nh' ? 460 : 470;
  const spanY = pile.campusCode === 'nh' ? 295 : 300;
  const vb = `${(cx - spanX / 2).toFixed(1)} ${(cy - spanY / 2).toFixed(1)} ${spanX} ${spanY}`;
  const optionalDist = formatOptionalDistance(pile.distanceMeters);

  return (
    <div className="grid grid-cols-12 border-t border-b border-black/[0.06] bg-white">
      {/* 左侧分割：局部矢量小地图（较小比例尺，更大视野） */}
      <div className="col-span-7 sm:col-span-8 relative h-[136px] overflow-hidden border-r border-black/[0.06] bg-[#F4F6F4]">
        <svg
          viewBox={vb}
          preserveAspectRatio="xMidYMid slice"
          className="w-full h-full block"
          aria-label={`${pile.name} 位置小地图`}
        >
          <path d={campusGeo.c} fill="#FCFBF8" stroke="#CBD5E1" strokeWidth="2" strokeDasharray="6 4" />
          {campusGeo.p && <path d={campusGeo.p} fill="#E3F2E7" />}
          {campusGeo.w && <path d={campusGeo.w} fill="#D6ECFA" />}
          {campusGeo.cr && (
            <path
              d={campusGeo.cr}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="5.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {campusGeo.b && <path d={campusGeo.b} fill="#E5E7EB" stroke="#CBD5E1" strokeWidth="1" />}

          {/* 周边楼宇文字 */}
          {(campusGeo.l as Array<[number, number, string]>).map(([lx, ly, label], idx) => {
            if (Math.abs(lx - cx) > spanX * 0.62 || Math.abs(ly - cy) > spanY * 0.62) return null;
            return (
              <text
                key={idx}
                x={lx}
                y={ly}
                fontSize="15.5"
                fontWeight="500"
                fill="#64748B"
                textAnchor="middle"
              >
                {label}
              </text>
            );
          })}

          {/* 同区域相邻充电桩浅点 */}
          {(campusGeo.piles as Array<[string, string, number, number]>).map(([suid, , px, py]) => {
            if (suid === pile.suid) return null;
            if (Math.abs(px - cx) > spanX * 0.58 || Math.abs(py - cy) > spanY * 0.58) return null;
            return <circle key={suid} cx={px} cy={py} r="4" fill="#94A3B8" opacity="0.7" />;
          })}

          {/* 当前选中充电桩定位点 */}
          <circle cx={cx} cy={cy} r="16" fill="#428675" opacity="0.20" />
          <circle cx={cx} cy={cy} r="6.8" fill="#428675" stroke="#FFFFFF" strokeWidth="2.2" />
        </svg>
      </div>

      {/* 右侧分割：纯白底，仅显示校区、设备名、suid 及可选的距离 */}
      <div className="col-span-5 sm:col-span-4 px-3 py-2.5 bg-white flex flex-col justify-between text-xs">
        <div className="space-y-1">
          <div className="text-[11px] text-[#8E8E93]">{pile.campusName}校区</div>
          <div className="text-[13px] font-medium text-[#161617] leading-snug">{pile.name}</div>
        </div>

        <div className="space-y-1 pt-1.5 border-t border-black/[0.05]">
          <div className="text-[10.5px] text-[#8E8E93] font-mono break-all leading-tight">{pile.suid}</div>
          {optionalDist && (
            <div className="text-[11.5px] font-medium text-[#428675] tabular-nums">{optionalDist}</div>
          )}
        </div>
      </div>
    </div>
  );
};
