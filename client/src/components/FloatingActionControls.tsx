import React from 'react';
import { CampusCode } from '../types';
import { SwapCampusIcon } from './ui/Icons';

const FLOATING_BOTTOM_STYLE: React.CSSProperties = {
  bottom: 'max(20px, env(safe-area-inset-bottom))',
};

const FLOATING_ABOVE_REFRESH_STYLE: React.CSSProperties = {
  bottom: 'calc(max(20px, env(safe-area-inset-bottom)) + 46px)',
};

const DESKTOP_FLOATING_LEFT_STYLE: React.CSSProperties = {
  ...FLOATING_BOTTOM_STYLE,
  left: 'max(16px, calc(50% - 610px))',
};

const DESKTOP_FLOATING_RIGHT_BOTTOM_STYLE: React.CSSProperties = {
  ...FLOATING_BOTTOM_STYLE,
  right: 'max(16px, calc(50% - 610px))',
};

const DESKTOP_FLOATING_RIGHT_ABOVE_STYLE: React.CSSProperties = {
  ...FLOATING_ABOVE_REFRESH_STYLE,
  right: 'max(16px, calc(50% - 610px))',
};

interface FloatingActionControlsProps {
  activePage: 'home' | 'map';
  isDesktop: boolean;
  campus: CampusCode;
  switchSpinToggle: boolean;
  isRefreshing: boolean;
  onSwitchCampus: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onScrollToTop: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onManualRefresh: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

export const FloatingActionControls: React.FC<FloatingActionControlsProps> = React.memo(
  ({
    activePage,
    isDesktop,
    campus,
    switchSpinToggle,
    isRefreshing,
    onSwitchCampus,
    onScrollToTop,
    onManualRefresh,
  }) => {
    const isDesktopHome = isDesktop && activePage === 'home';

    return (
      <>
        <button
          type="button"
          onClick={onSwitchCampus}
          aria-label={campus === 'nh' ? '切换至文昌校区' : '切换至南湖校区'}
          title={
            campus === 'nh'
              ? '当前南湖校区，点击切换至文昌校区'
              : '当前文昌校区，点击切换至南湖校区'
          }
          style={isDesktopHome ? DESKTOP_FLOATING_LEFT_STYLE : FLOATING_BOTTOM_STYLE}
          className="floating-glass-btn fixed left-4 z-30 w-9 h-9 rounded-[10px] flex items-center justify-center shadow-sm select-none focus:outline-none"
        >
          <SwapCampusIcon
            size={16}
            className={`transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
              switchSpinToggle ? 'rotate-180' : 'rotate-0'
            }`}
          />
        </button>

        {activePage === 'home' && (
          <button
            type="button"
            onClick={onScrollToTop}
            aria-label="返回顶部"
            title="返回页面顶部"
            style={
              isDesktopHome ? DESKTOP_FLOATING_RIGHT_ABOVE_STYLE : FLOATING_ABOVE_REFRESH_STYLE
            }
            className="floating-glass-btn fixed right-4 z-30 w-9 h-9 rounded-[10px] flex items-center justify-center shadow-sm select-none focus:outline-none"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="5" y1="4" x2="19" y2="4" />
              <polyline points="6 14 12 8 18 14" />
              <line x1="12" y1="8" x2="12" y2="20" />
            </svg>
          </button>
        )}

        <button
          type="button"
          onClick={onManualRefresh}
          aria-busy={isRefreshing}
          aria-label="刷新充电桩实时状态"
          title="刷新实时充电状态"
          style={isDesktopHome ? DESKTOP_FLOATING_RIGHT_BOTTOM_STYLE : FLOATING_BOTTOM_STYLE}
          className="floating-glass-btn fixed right-4 z-30 w-9 h-9 rounded-[10px] flex items-center justify-center shadow-sm select-none focus:outline-none"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={isRefreshing ? 'animate-spin' : ''}
          >
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <polyline points="21 3 21 9 15 9" />
          </svg>
        </button>
      </>
    );
  }
);
FloatingActionControls.displayName = 'FloatingActionControls';
