import React from 'react';
import { CampusVectorLayer } from '../../utils/campusVectorLoader';

interface CampusBasemapSvgProps {
  campusGeo: CampusVectorLayer;
  variant: 'interactive' | 'overview' | 'mini';
  showFootpaths?: boolean;
}

/**
 * 彻底隔离的纯静态校区底图 SVG 几何层（CampusMapMode / DesktopDetailPane / SplitMiniMap 三方共享）：
 * 交互地图使用 vectorEffect="non-scaling-stroke"，使缩放、拖拽、悬停、实时状态心跳全程跳过 360 条静态路径的 React diff 与重栅格化。
 */
export const CampusBasemapSvg: React.FC<CampusBasemapSvgProps> = React.memo(
  ({ campusGeo, variant, showFootpaths = false }) => {
    if (variant === 'overview') {
      return (
        <>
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
        </>
      );
    }

    if (variant === 'mini') {
      return (
        <>
          <path
            d={campusGeo.c}
            fill="#FCFBF8"
            stroke="#CBD5E1"
            strokeWidth="1.8"
            strokeDasharray="6 4"
          />
          {campusGeo.p && <path d={campusGeo.p} fill="#E2F1E6" fillRule="evenodd" />}
          {campusGeo.pl && <path d={campusGeo.pl} fill="#EFECE6" />}
          {campusGeo.w && <path d={campusGeo.w} fill="#D5EBFA" fillRule="evenodd" />}
          {campusGeo.fp && (
            <path
              d={campusGeo.fp}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0.85"
            />
          )}
          {campusGeo.mr && (
            <path
              d={campusGeo.mr}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="7.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {campusGeo.cr && (
            <path
              d={campusGeo.cr}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {campusGeo.b && (
            <path
              d={campusGeo.b}
              fill="#E5E7EB"
              fillRule="evenodd"
              stroke="#CBD5E1"
              strokeWidth="0.9"
            />
          )}
        </>
      );
    }

    // interactive 全屏地图模式：vectorEffect="non-scaling-stroke" 彻底脱离 scale 依赖
    return (
      <>
        <path
          d={campusGeo.c}
          fill="#FCFBF8"
          stroke="#CBD5E1"
          strokeWidth={1.6}
          strokeDasharray="5 3.5"
          vectorEffect="non-scaling-stroke"
        />
        {campusGeo.p && <path d={campusGeo.p} fill="#E2F1E6" fillRule="evenodd" />}
        {campusGeo.pl && <path d={campusGeo.pl} fill="#EFECE6" />}
        {campusGeo.w && (
          <path
            d={campusGeo.w}
            fill="#D5EBFA"
            fillRule="evenodd"
            stroke="#BFE0F5"
            strokeWidth={0.8}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {campusGeo.fp && showFootpaths && (
          <path
            d={campusGeo.fp}
            fill="none"
            stroke="#FFFFFF"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.78}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {campusGeo.mr && (
          <>
            <path
              d={campusGeo.mr}
              fill="none"
              stroke="#E2E8F0"
              strokeWidth={4.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={campusGeo.mr}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth={3.0}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </>
        )}
        {campusGeo.cr && (
          <>
            <path
              d={campusGeo.cr}
              fill="none"
              stroke="#E2E8F0"
              strokeWidth={5.6}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={campusGeo.cr}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth={4.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </>
        )}
        {campusGeo.b && (
          <path
            d={campusGeo.b}
            fill="#E5E8EC"
            fillRule="evenodd"
            stroke="#CBD5E1"
            strokeWidth={0.9}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </>
    );
  }
);
CampusBasemapSvg.displayName = 'CampusBasemapSvg';
