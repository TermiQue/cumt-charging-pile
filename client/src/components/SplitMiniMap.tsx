import React from 'react';
import miniMapData from '../data/campusMiniMap.json';
import { ChargingPileItem } from '../types';

interface SplitMiniMapProps {
  pile: ChargingPileItem;
}

function formatDistance(meters: number | null): string {
  if (meters === null) return '未获取定位';
  if (meters < 1000) return `距您 ${meters}m`;
  return `距您 ${(meters / 1000).toFixed(1)}km`;
}

export const SplitMiniMap: React.FC<SplitMiniMapProps> = ({ pile }) => {
  const campusGeo = pile.campusCode === 'nh' ? miniMapData.nh : miniMapData.wc;
  const cx = pile.mapX;
  const cy = pile.mapY;
  const spanX = pile.campusCode === 'nh' ? 250 : 280;
  const spanY = pile.campusCode === 'nh' ? 140 : 156;
  const vb = `${(cx - spanX / 2).toFixed(1)} ${(cy - spanY / 2).toFixed(1)} ${spanX} ${spanY}`;

  return (
    <div className="grid grid-cols-12 border-t border-b border-black/[0.06] bg-[#FAFAFB]">
      {/* 左侧分割：局部矢量小地图 */}
      <div className="col-span-7 sm:col-span-8 relative h-[126px] overflow-hidden border-r border-black/[0.06] bg-[#F4F6F4]">
        <svg viewBox={vb} className="w-full h-full block" aria-label={`${pile.name} 位置小地图`}>
          <path d={campusGeo.c} fill="#FCFBF8" stroke="#CBD5E1" strokeWidth="1.5" strokeDasharray="5 3" />
          {campusGeo.p && <path d={campusGeo.p} fill="#E3F2E7" />}
          {campusGeo.w && <path d={campusGeo.w} fill="#D6ECFA" />}
          {campusGeo.cr && (
            <path
              d={campusGeo.cr}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="4.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {campusGeo.b && <path d={campusGeo.b} fill="#E5E7EB" stroke="#CBD5E1" strokeWidth="0.8" />}

          {/* 周边楼宇文字 */}
          {(campusGeo.l as Array<[number, number, string]>).map(([lx, ly, label], idx) => {
            if (Math.abs(lx - cx) > spanX * 0.65 || Math.abs(ly - cy) > spanY * 0.65) return null;
            return (
              <text
                key={idx}
                x={lx}
                y={ly}
                fontSize="9.5"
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
            if (Math.abs(px - cx) > spanX * 0.6 || Math.abs(py - cy) > spanY * 0.6) return null;
            return <circle key={suid} cx={px} cy={py} r="2.6" fill="#94A3B8" opacity="0.65" />;
          })}

          {/* 当前选中充电桩定位点 */}
          <circle cx={cx} cy={cy} r="10" fill="#428675" opacity="0.20" />
          <circle cx={cx} cy={cy} r="4.8" fill="#428675" stroke="#FFFFFF" strokeWidth="1.6" />
        </svg>
      </div>

      {/* 右侧分割：位置与站点简明信息 */}
      <div className="col-span-5 sm:col-span-4 px-3 py-2.5 flex flex-col justify-between text-xs">
        <div className="space-y-1">
          <div className="text-[11px] text-[#8E8E93]">
            {pile.campusName}校区 · {pile.regionName}
          </div>
          <div className="text-[13px] font-medium text-[#161617] leading-snug">{pile.name}</div>
          {pile.backendName !== pile.name && (
            <div className="text-[11px] text-[#8E8E93] leading-snug">后台：{pile.backendName}</div>
          )}
        </div>
        <div className="space-y-0.5 pt-1 border-t border-black/[0.05]">
          <div className="text-[11.5px] font-medium text-[#428675]">{formatDistance(pile.distanceMeters)}</div>
          <div className="text-[10.5px] text-[#8E8E93] font-mono truncate" title={pile.suid}>
            {pile.suid}
          </div>
        </div>
      </div>
    </div>
  );
};
