import React from 'react';
import miniMapData from '../data/campusMiniMap.json';
import { CampusCode, ChargingPileItem, PileLiveStatus } from '../types';
import { clamp } from '../utils/pileUtils';

export interface CampusVectorLayer {
  c: string;
  p: string;
  pl?: string;
  w: string;
  cr: string;
  mr?: string;
  fp?: string;
  b: string;
  l: Array<[number, number, string, number?]>;
  piles: Array<[string, string, number, number]>;
}

export interface PileGroupCluster {
  key: string;
  baseName: string;
  x: number;
  y: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  piles: ChargingPileItem[];
}

export interface GroupStatusSummary {
  color: string;
  loaded: boolean;
  available: number;
  almostFull: number;
  totalPorts: number;
}

interface CampusVectorLayersProps {
  campus: CampusCode;
  scale: number;
  fitScale: number;
  groups: PileGroupCluster[];
  groupStatusMeta: Map<string, GroupStatusSummary>;
  statuses: Record<string, PileLiveStatus>;
  selectedGroupKey: string | null;
  focusedPileSuid?: string | null;
}

/**
 * 经过 React.memo 隔离的矢量地图几何与标注图层：
 * 在单指/鼠标拖拽平移（仅 tx, ty 改变而 scale 不变）时完全跳过 70KB SVG 路径与标注的 React diff，保证 120fps 丝滑帧率。
 */
export const CampusVectorLayers: React.FC<CampusVectorLayersProps> = React.memo(
  ({
    campus,
    scale,
    fitScale,
    groups,
    groupStatusMeta,
    statuses,
    selectedGroupKey,
    focusedPileSuid = null,
  }) => {
    const campusGeo = (
      campus === 'nh' ? miniMapData.nh : miniMapData.wc
    ) as unknown as CampusVectorLayer;

    const invScale = 1 / Math.max(0.08, scale);
    const zoomRatio = scale / Math.max(0.08, fitScale);
    const showTier2Labels = zoomRatio >= 1.35;
    const showTier3Labels = zoomRatio >= 2.15;
    const showIndividualSubPiles = zoomRatio >= 2.25;

    const focusedPile = React.useMemo(() => {
      if (!focusedPileSuid) return null;
      for (const g of groups) {
        for (const p of g.piles) {
          if (p.suid === focusedPileSuid) return p;
        }
      }
      return null;
    }, [groups, focusedPileSuid]);

    const resolvePileDotColor = (suid: string, fallback = '#94A3B8'): string => {
      const st = statuses[suid];
      if (st && st.ports && st.ports.length > 0) {
        if (st.availableCount > 0) return '#428675';
        if (st.almostFullCount > 0) return '#007AFF';
        return '#AB372F';
      }
      return fallback;
    };
    const orderedGroups = React.useMemo(
      () =>
        groups
          .slice()
          .sort((a, b) =>
            a.key === selectedGroupKey ? 1 : b.key === selectedGroupKey ? -1 : 0
          ),
      [groups, selectedGroupKey]
    );

    return (
      <>
        <path
          d={campusGeo.c}
          fill="#FCFBF8"
          stroke="#CBD5E1"
          strokeWidth={1.6 * invScale}
          strokeDasharray={`${5 * invScale} ${3.5 * invScale}`}
        />

        {campusGeo.p && <path d={campusGeo.p} fill="#E2F1E6" fillRule="evenodd" />}
        {campusGeo.pl && <path d={campusGeo.pl} fill="#EFECE6" />}

        {campusGeo.w && (
          <path
            d={campusGeo.w}
            fill="#D5EBFA"
            fillRule="evenodd"
            stroke="#BFE0F5"
            strokeWidth={0.7 * invScale}
          />
        )}

        {campusGeo.fp && zoomRatio >= 1.15 && (
          <path
            d={campusGeo.fp}
            fill="none"
            stroke="#FFFFFF"
            strokeWidth={Math.max(1.2, 1.5 * invScale)}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={clamp((zoomRatio - 1.05) * 0.85, 0.35, 0.9)}
          />
        )}

        {campusGeo.mr && (
          <>
            <path
              d={campusGeo.mr}
              fill="none"
              stroke="#E2E8F0"
              strokeWidth={Math.max(3.6, 3.8 * invScale)}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={campusGeo.mr}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth={Math.max(2.6, 2.8 * invScale)}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        )}

        {campusGeo.cr && (
          <>
            <path
              d={campusGeo.cr}
              fill="none"
              stroke="#E2E8F0"
              strokeWidth={Math.max(5.2, 5.2 * invScale)}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={campusGeo.cr}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth={Math.max(3.8, 4.0 * invScale)}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        )}

        {campusGeo.b && (
          <path
            d={campusGeo.b}
            fill="#E5E8EC"
            fillRule="evenodd"
            stroke="#CBD5E1"
            strokeWidth={Math.min(1.0, 0.85 * invScale)}
          />
        )}

        {campusGeo.l.map(([lx, ly, label, rawTier], idx) => {
          const tier = rawTier ?? 2;
          if (tier === 2 && !showTier2Labels) return null;
          if (tier >= 3 && !showTier3Labels) return null;
          const fontPx = tier === 1 ? 11.2 : tier === 2 ? 10.4 : 9.8;
          return (
            <text
              key={idx}
              x={lx}
              y={ly}
              fontSize={fontPx * invScale}
              fontWeight={tier === 1 ? '600' : '500'}
              fill={tier === 1 ? '#475569' : '#64748B'}
              stroke="#FCFBF8"
              strokeWidth={2.6 * invScale}
              paintOrder="stroke"
              textAnchor="middle"
              className="pointer-events-none"
            >
              {label}
            </text>
          );
        })}

        {focusedPile ? (
          /* 单桩详情展开态：隐藏所有桩组聚合大圆点避免遮挡，展示单桩级精细点位并高亮聚焦当前充电桩 */
          <>
            {groups.map((g) => {
              const isSameGroup = g.key === selectedGroupKey;
              return g.piles.map((p) => {
                if (p.suid === focusedPile.suid) return null;
                if (isSameGroup) {
                  const siblingColor = resolvePileDotColor(p.suid, '#94A3B8');
                  return (
                    <g
                      key={p.suid}
                      data-pile-suid={p.suid}
                      role="button"
                      aria-label={p.name}
                      className="cursor-pointer"
                    >
                      <circle
                        cx={p.mapX}
                        cy={p.mapY}
                        r={13 * invScale}
                        fill="transparent"
                      />
                      <circle
                        cx={p.mapX}
                        cy={p.mapY}
                        r={4.6 * invScale}
                        fill={siblingColor}
                        stroke="#FFFFFF"
                        strokeWidth={1.4 * invScale}
                        opacity={0.88}
                      />
                    </g>
                  );
                }
                return (
                  <circle
                    key={p.suid}
                    cx={p.mapX}
                    cy={p.mapY}
                    r={3.5 * invScale}
                    fill="#94A3B8"
                    stroke="#FFFFFF"
                    strokeWidth={1 * invScale}
                    opacity={0.65}
                    className="pointer-events-none"
                  />
                );
              });
            })}

            {(() => {
              const focusedColor = resolvePileDotColor(focusedPile.suid, '#428675');
              return (
                <g
                  key={focusedPile.suid}
                  data-focused-pile={focusedPile.suid}
                  aria-label={`当前选中充电桩 ${focusedPile.name}`}
                  className="pointer-events-none"
                >
                  <circle
                    cx={focusedPile.mapX}
                    cy={focusedPile.mapY}
                    r={16.5 * invScale}
                    fill={focusedColor}
                    opacity="0.24"
                  />
                  <circle
                    cx={focusedPile.mapX}
                    cy={focusedPile.mapY}
                    r={7.5 * invScale}
                    fill={focusedColor}
                    stroke="#FFFFFF"
                    strokeWidth={2.3 * invScale}
                  />
                  <text
                    x={focusedPile.mapX}
                    y={focusedPile.mapY + 18.5 * invScale}
                    fontSize={11 * invScale}
                    fontWeight="600"
                    fill="#161617"
                    stroke="#FFFFFF"
                    strokeWidth={2.8 * invScale}
                    paintOrder="stroke"
                    textAnchor="middle"
                  >
                    {focusedPile.name}
                  </text>
                </g>
              );
            })()}
          </>
        ) : (
          /* 组团浏览态：展示桩组聚合点与选中组下属散点 */
          <>
            {groups.map((g) => {
              const isSelected = selectedGroupKey === g.key;
              if (!isSelected && (!showIndividualSubPiles || g.piles.length <= 1)) {
                return null;
              }
              return g.piles.map((p) => {
                const dotColor = resolvePileDotColor(p.suid, '#94A3B8');
                return (
                  <circle
                    key={p.suid}
                    cx={p.mapX}
                    cy={p.mapY}
                    r={(isSelected ? 4.2 : 3.2) * invScale}
                    fill={dotColor}
                    stroke="#FFFFFF"
                    strokeWidth={1.2 * invScale}
                    opacity={isSelected ? 0.92 : 0.78}
                    className="pointer-events-none"
                  />
                );
              });
            })}

            {orderedGroups.map((g) => {
              const meta = groupStatusMeta.get(g.key);
              const color = meta?.color || '#94A3B8';
              const isSelected = selectedGroupKey === g.key;
              const baseScreenR = isSelected ? 9.5 : g.piles.length > 1 ? 7.8 : 6.8;
              const r = baseScreenR * invScale;

              return (
                <g
                  key={g.key}
                  data-group-key={g.key}
                  role="button"
                  aria-label={`${g.baseName} 充电桩组`}
                  className="cursor-pointer"
                >
                  <circle cx={g.x} cy={g.y} r={20 * invScale} fill="transparent" />

                  {isSelected && (
                    <circle
                      cx={g.x}
                      cy={g.y}
                      r={18 * invScale}
                      fill={color}
                      opacity="0.24"
                    />
                  )}

                  <circle
                    cx={g.x}
                    cy={g.y}
                    r={r}
                    fill={color}
                    stroke="#FFFFFF"
                    strokeWidth={(isSelected ? 2.4 : 1.9) * invScale}
                  />

                  {(isSelected || zoomRatio >= 1.85) && (
                    <text
                      x={g.x}
                      y={g.y + (baseScreenR + 11.5) * invScale}
                      fontSize={(isSelected ? 11.5 : 10.2) * invScale}
                      fontWeight={isSelected ? '600' : '500'}
                      fill="#161617"
                      stroke="#FFFFFF"
                      strokeWidth={3 * invScale}
                      paintOrder="stroke"
                      textAnchor="middle"
                      className="pointer-events-none"
                    >
                      {g.baseName}
                    </text>
                  )}
                </g>
              );
            })}
          </>
        )}
      </>
    );
  }
);
CampusVectorLayers.displayName = 'CampusVectorLayers';
