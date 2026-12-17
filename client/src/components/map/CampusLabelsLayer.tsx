import React, { useMemo } from 'react';
import { CampusVectorLayer } from '../../utils/campusVectorLoader';

interface CampusLabelsLayerProps {
  labels: CampusVectorLayer['l'];
  scale: number;
  zoomRatio: number;
}

/**
 * 隔离的校区地标文字层：
 * 1) 与实时桩状态、选中桩组完全解耦（20 秒心跳和点击切换组团零重绘）
 * 2) 按缩放层级档位（1/2/3）缓存当前可见子集
 */
export const CampusLabelsLayer: React.FC<CampusLabelsLayerProps> = React.memo(
  ({ labels, scale, zoomRatio }) => {
    const tierLevel = zoomRatio >= 2.15 ? 3 : zoomRatio >= 1.35 ? 2 : 1;
    const invScale = 1 / Math.max(0.08, scale);

    const visibleLabels = useMemo(
      () => labels.filter(([, , , rawTier]) => (rawTier ?? 2) <= tierLevel),
      [labels, tierLevel]
    );

    return (
      <>
        {visibleLabels.map(([lx, ly, label, rawTier], idx) => {
          const tier = rawTier ?? 2;
          const fontPx = tier === 1 ? 11.2 : tier === 2 ? 10.4 : 9.8;
          return (
            <text
              key={`${lx}-${ly}-${idx}`}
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
      </>
    );
  }
);
CampusLabelsLayer.displayName = 'CampusLabelsLayer';
