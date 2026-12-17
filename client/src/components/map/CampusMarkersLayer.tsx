import React, { useMemo } from 'react';
import { PileLiveStatus } from '../../types';
import {
  GroupStatusSummary,
  PileGroupCluster,
  resolvePileDotColor,
} from '../../utils/pileGrouping';

interface CampusMarkersLayerProps {
  groups: PileGroupCluster[];
  groupStatusMeta: Map<string, GroupStatusSummary>;
  statuses: Record<string, PileLiveStatus>;
  scale: number;
  zoomRatio: number;
  selectedGroupKey: string | null;
  focusedPileSuid: string | null;
}

/**
 * 隔离的充电桩组与单桩标记层：
 * 仅在缩放、实时状态更新或选桩切换时重绘轻量圆点，绝不牵连 360 条静态底图路径与地标文本。
 */
export const CampusMarkersLayer: React.FC<CampusMarkersLayerProps> = React.memo(
  ({
    groups,
    groupStatusMeta,
    statuses,
    scale,
    zoomRatio,
    selectedGroupKey,
    focusedPileSuid,
  }) => {
    const invScale = 1 / Math.max(0.08, scale);
    const showIndividualSubPiles = zoomRatio >= 2.25;

    const focusedPile = useMemo(() => {
      if (!focusedPileSuid) return null;
      for (const g of groups) {
        for (const p of g.piles) {
          if (p.suid === focusedPileSuid) return p;
        }
      }
      return null;
    }, [groups, focusedPileSuid]);

    const orderedGroups = useMemo(
      () =>
        groups
          .slice()
          .sort((a, b) =>
            a.key === selectedGroupKey ? 1 : b.key === selectedGroupKey ? -1 : 0
          ),
      [groups, selectedGroupKey]
    );

    if (focusedPile) {
      const focusedColor = resolvePileDotColor(statuses[focusedPile.suid], '#428675');
      return (
        <>
          {groups.map((g) => {
            const isSameGroup = g.key === selectedGroupKey;
            return g.piles.map((p) => {
              if (p.suid === focusedPile.suid) return null;
              if (isSameGroup) {
                const siblingColor = resolvePileDotColor(statuses[p.suid], '#94A3B8');
                return (
                  <g
                    key={p.suid}
                    data-pile-suid={p.suid}
                    role="button"
                    aria-label={p.name}
                    className="cursor-pointer"
                  >
                    <circle cx={p.mapX} cy={p.mapY} r={13 * invScale} fill="transparent" />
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
        </>
      );
    }

    return (
      <>
        {groups.map((g) => {
          const isSelected = selectedGroupKey === g.key;
          if (!isSelected && (!showIndividualSubPiles || g.piles.length <= 1)) {
            return null;
          }
          return g.piles.map((p) => {
            const dotColor = resolvePileDotColor(statuses[p.suid], '#94A3B8');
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
                <circle cx={g.x} cy={g.y} r={18 * invScale} fill={color} opacity="0.24" />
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
    );
  }
);
CampusMarkersLayer.displayName = 'CampusMarkersLayer';
