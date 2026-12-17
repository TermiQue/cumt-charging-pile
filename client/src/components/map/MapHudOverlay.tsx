import React from 'react';

interface MapHudOverlayProps {
  isDesktop: boolean;
  panelOpen: boolean;
  drawerWidth: number;
  isDraggingDrawer: boolean;
  hasUserLocation: boolean;
  updateTimeText: string;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetOverview: () => void;
}

export const MapHudOverlay: React.FC<MapHudOverlayProps> = React.memo(
  ({
    isDesktop,
    panelOpen,
    drawerWidth,
    isDraggingDrawer,
    hasUserLocation,
    updateTimeText,
    onZoomIn,
    onZoomOut,
    onResetOverview,
  }) => (
    <>
      {/* 地图模式右上角实时数据更新时间（桌面端打开右侧栏时同步向左避让，永不遮挡） */}
      <div
        data-map-update-time="true"
        style={{
          right: isDesktop && panelOpen ? `${drawerWidth + 16}px` : '14px',
          transition: isDraggingDrawer
            ? 'none'
            : 'right 300ms cubic-bezier(0.32, 0.72, 0, 1)',
        }}
        className="absolute top-2.5 lg:top-3.5 z-20 pointer-events-none px-2.5 py-1 rounded-md bg-white/85 backdrop-blur-sm text-[11.5px] text-[#6E6E73] tabular-nums shadow-[0_1px_4px_rgba(0,0,0,0.06)] flex items-center gap-3"
      >
        {isDesktop && (
          <span className="inline-flex items-center gap-2.5 pr-2.5 border-r border-black/[0.08] text-[11px]">
            <span className="inline-flex items-center gap-1">
              <i className="w-2 h-2 rounded-full bg-[#428675] inline-block" />
              可用
            </span>
            <span className="inline-flex items-center gap-1">
              <i className="w-2 h-2 rounded-full bg-[#007AFF] inline-block" />
              将满
            </span>
            <span className="inline-flex items-center gap-1">
              <i className="w-2 h-2 rounded-full bg-[#AB372F] inline-block" />
              占用
            </span>
            {hasUserLocation && (
              <span className="inline-flex items-center gap-1">
                <i className="w-2 h-2 rounded-full border-[1.8px] border-[#161617] bg-white inline-block" />
                我的位置
              </span>
            )}
          </span>
        )}
        <span>{updateTimeText}</span>
      </div>

      {/* PC 桌面端左上角缩放与全图复位控件 */}
      {isDesktop && (
        <div className="absolute top-3.5 left-4 z-20 flex flex-col gap-1.5">
          <button
            type="button"
            aria-label="放大地图"
            title="放大地图"
            onClick={onZoomIn}
            className="floating-glass-btn w-9 h-9 rounded-[10px] flex items-center justify-center shadow-sm focus:outline-none"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <path d="M8 3.5v9M3.5 8h9" />
            </svg>
          </button>
          <button
            type="button"
            aria-label="缩小地图"
            title="缩小地图"
            onClick={onZoomOut}
            className="floating-glass-btn w-9 h-9 rounded-[10px] flex items-center justify-center shadow-sm focus:outline-none"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <path d="M3.5 8h9" />
            </svg>
          </button>
          <button
            type="button"
            aria-label="重置全图视野"
            title="重置全图视野"
            onClick={onResetOverview}
            className="floating-glass-btn w-9 h-9 rounded-[10px] flex items-center justify-center shadow-sm focus:outline-none text-[11px] font-medium"
          >
            全图
          </button>
        </div>
      )}
    </>
  )
);
MapHudOverlay.displayName = 'MapHudOverlay';
