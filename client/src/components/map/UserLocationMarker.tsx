import React from 'react';
import { ProjectedUserMapLocation } from '../../utils/pileUtils';

interface UserLocationMarkerProps {
  location: ProjectedUserMapLocation;
  scale: number;
}

/**
 * 当前用户位置标注：采用纯 CSS GPU 合成脉冲动画（.map-loc-pulse）替代持续触发主线程重排的 SVG SMIL <animate>
 */
export const UserLocationMarker: React.FC<UserLocationMarkerProps> = React.memo(
  ({ location, scale }) => {
    const invScale = 1 / Math.max(0.08, scale);
    const { x, y, accuracyMapRadius, heading } = location;

    const showAccuracyRing =
      accuracyMapRadius !== null &&
      accuracyMapRadius <= 115 &&
      accuracyMapRadius > 13 * invScale;

    const coneLen = 22 * invScale;
    const coneHalfWidth = 10.5 * invScale;

    return (
      <g
        data-user-location="true"
        aria-label="我的当前位置"
        className="pointer-events-none"
      >
        {showAccuracyRing && (
          <circle
            cx={x}
            cy={y}
            r={accuracyMapRadius!}
            fill="#161617"
            fillOpacity="0.045"
            stroke="#161617"
            strokeOpacity="0.14"
            strokeWidth={1 * invScale}
          />
        )}

        {heading !== null && (
          <path
            d={`M ${x} ${y} L ${x - coneHalfWidth} ${y - coneLen} A ${coneLen} ${coneLen} 0 0 1 ${x + coneHalfWidth} ${y - coneLen} Z`}
            fill="#161617"
            fillOpacity="0.14"
            transform={`rotate(${heading.toFixed(1)} ${x} ${y})`}
          />
        )}

        <circle
          cx={x}
          cy={y}
          r={7.5 * invScale}
          fill="#161617"
          className="map-loc-pulse"
        />

        <circle cx={x} cy={y} r={8.4 * invScale} fill="#FFFFFF" />
        <circle cx={x} cy={y} r={6.5 * invScale} fill="#161617" />
        <circle cx={x} cy={y} r={3.6 * invScale} fill="#FFFFFF" />
        <circle cx={x} cy={y} r={2.1 * invScale} fill="#161617" />
      </g>
    );
  }
);
UserLocationMarker.displayName = 'UserLocationMarker';
