import React, { Suspense, useEffect, useState } from 'react';
import {
  AuthSessionResponse,
  AuthUser,
  CampusCode,
  CampusSearchHistory,
  DefaultCampusMode,
  PinnedPileSummary,
  SortMode,
  StartPageMode,
} from '../types';
import { BrandLogoIcon } from './ui/Icons';

const LazyMenuDrawer = React.lazy(() =>
  import('./nav/MenuDrawer').then((m) => ({ default: m.MenuDrawer }))
);

interface TopNavProps {
  activePage: 'home' | 'map' | 'help';
  lastMainPage: 'home' | 'map';
  menuExpanded: boolean;
  authToken: string | null;
  currentUser: AuthUser | null;
  defaultStartPage: StartPageMode;
  defaultSortMode: SortMode;
  defaultCampusMode: DefaultCampusMode;
  pinnedPiles: PinnedPileSummary[];
  campusPinnedCounts: Record<CampusCode, number>;
  campusPinnedRanks: Map<string, number>;
  searchHistory: CampusSearchHistory;
  pinBusy: boolean;
  onToggleMenu: () => void;
  onToggleHelpPage: () => void;
  onToggleMapPage: () => void;
  onGoHome: () => void;
  onAuthSuccess: (session: AuthSessionResponse) => void;
  onLogout: () => void;
  onChangeDefaultStartPage: (mode: StartPageMode) => void;
  onChangeDefaultSortMode: (mode: SortMode) => void;
  onChangeDefaultCampusMode: (mode: DefaultCampusMode) => void;
  onUnpinPile: (suid: string) => void;
  onMovePinnedPile: (suid: string, direction: 'up' | 'down') => void;
  onSelectHistoryKeyword: (campus: CampusCode, keyword: string) => void;
  onDeleteHistoryKeyword: (campus: CampusCode, keyword: string) => void;
  onClearSearchHistory: () => Promise<void>;
}

export const TopNav: React.FC<TopNavProps> = React.memo(
  ({
    activePage,
    lastMainPage,
    menuExpanded,
    authToken,
    currentUser,
    defaultStartPage,
    defaultSortMode,
    defaultCampusMode,
    pinnedPiles,
    campusPinnedCounts,
    campusPinnedRanks,
    searchHistory,
    pinBusy,
    onToggleMenu,
    onToggleHelpPage,
    onToggleMapPage,
    onGoHome,
    onAuthSuccess,
    onLogout,
    onChangeDefaultStartPage,
    onChangeDefaultSortMode,
    onChangeDefaultCampusMode,
    onUnpinPile,
    onMovePinnedPile,
    onSelectHistoryKeyword,
    onDeleteHistoryKeyword,
    onClearSearchHistory,
  }) => {
    const [scrolled, setScrolled] = useState(false);
    const [mountMenuBody, setMountMenuBody] = useState(menuExpanded);

    useEffect(() => {
      const handleScroll = () => {
        const next = window.scrollY > 8;
        setScrolled((prev) => (prev === next ? prev : next));
      };
      handleScroll();
      window.addEventListener('scroll', handleScroll, { passive: true });
      return () => window.removeEventListener('scroll', handleScroll);
    }, []);

    useEffect(() => {
      if (menuExpanded) {
        setMountMenuBody(true);
        return;
      }
      const t = window.setTimeout(() => {
        setMountMenuBody(false);
      }, 360);
      return () => window.clearTimeout(t);
    }, [menuExpanded]);

    useEffect(() => {
      const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      if (meta) {
        meta.setAttribute('content', menuExpanded ? '#161617' : '#ffffff');
      }
    }, [menuExpanded]);

    useEffect(() => {
      if (!menuExpanded) return;

      const preventBgScroll = (e: Event) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('[data-menu-scrollable="true"]')) {
          return;
        }
        e.preventDefault();
      };

      window.addEventListener('wheel', preventBgScroll, { passive: false });
      window.addEventListener('touchmove', preventBgScroll, { passive: false });

      return () => {
        window.removeEventListener('wheel', preventBgScroll);
        window.removeEventListener('touchmove', preventBgScroll);
      };
    }, [menuExpanded]);

    // PC 端支持按 Esc 键快捷收起全屏展开菜单
    useEffect(() => {
      if (!menuExpanded) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          onToggleMenu();
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [menuExpanded, onToggleMenu]);

    const useGlass = !menuExpanded && scrolled && activePage !== 'map';
    const bgStyle: React.CSSProperties = {
      backgroundColor: useGlass ? 'rgba(22, 22, 23, 0.80)' : 'rgba(22, 22, 23, 1)',
      backdropFilter: useGlass ? 'saturate(180%) blur(14px)' : 'none',
      WebkitBackdropFilter: useGlass ? 'saturate(180%) blur(14px)' : 'none',
      height: menuExpanded ? '100dvh' : '48px',
      transition:
        'height 400ms cubic-bezier(0.32, 0.72, 0, 1), background-color 320ms ease, backdrop-filter 320ms ease',
    };

    const showListModeSwitch =
      activePage === 'map' || (activePage === 'help' && lastMainPage === 'map');

    return (
      <header className="fixed top-0 left-0 right-0 z-50 overflow-hidden select-none" style={bgStyle}>
        {/* 顶部 48px 导航条（移动端 640px 容器，PC 端自动对齐 1180px/1260px 平铺双栏容器） */}
        <div className="relative max-w-[640px] lg:max-w-[1180px] xl:max-w-[1260px] mx-auto h-12 px-4 lg:px-8 flex items-center justify-between">
          <button
            type="button"
            onClick={onGoHome}
            className={`group inline-flex items-center gap-2 text-[15px] font-medium tracking-tight text-white/80 hover:text-white active:text-white transition-all duration-200 ${
              menuExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100 delay-150'
            }`}
          >
            <BrandLogoIcon
              size={20}
              gradientId="topnavPileDiv"
              className="block shrink-0 opacity-90 group-hover:opacity-100 group-active:opacity-100 transition-opacity duration-200"
            />
            <span>拉煤车主 Tool</span>
          </button>

          <div className="flex items-center gap-1 lg:gap-2">
            {/* 帮助按钮：位于列表/地图切换按钮左侧 */}
            <button
              type="button"
              aria-label={activePage === 'help' ? '关闭帮助' : '使用帮助'}
              aria-pressed={activePage === 'help'}
              title={activePage === 'help' ? '返回主视图' : '使用帮助与网站信息'}
              onClick={onToggleHelpPage}
              className={`h-9 px-2 lg:px-2.5 rounded-lg flex items-center justify-center gap-1.5 transition-all duration-200 ${
                activePage === 'help'
                  ? 'text-white lg:bg-white/[0.12]'
                  : 'text-white/80 hover:text-white lg:hover:bg-white/[0.08] active:text-white'
              } ${menuExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100 delay-150'}`}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M9.35 9.1a2.65 2.65 0 0 1 5.15.9c0 1.75-2.5 2.35-2.5 3.7" />
                <circle cx="12" cy="17.1" r="0.95" fill="currentColor" stroke="none" />
              </svg>
              <span className="hidden lg:inline text-[13px] font-normal">帮助</span>
            </button>

            {/* 列表/地图切换按钮 */}
            <button
              type="button"
              aria-label={showListModeSwitch ? '列表界面' : '地图界面'}
              title={showListModeSwitch ? '切换至列表模式' : '切换至地图模式'}
              onClick={onToggleMapPage}
              className={`h-9 px-2 lg:px-2.5 rounded-lg flex items-center justify-center gap-1.5 text-white/80 hover:text-white lg:hover:bg-white/[0.08] active:text-white transition-all duration-200 ${
                menuExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100 delay-150'
              }`}
            >
              {showListModeSwitch ? (
                <>
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="4.5" cy="6" r="1.15" fill="currentColor" stroke="none" />
                    <line x1="9" y1="6" x2="20" y2="6" />
                    <circle cx="4.5" cy="12" r="1.15" fill="currentColor" stroke="none" />
                    <line x1="9" y1="12" x2="20" y2="12" />
                    <circle cx="4.5" cy="18" r="1.15" fill="currentColor" stroke="none" />
                    <line x1="9" y1="18" x2="20" y2="18" />
                  </svg>
                  <span className="hidden lg:inline text-[13px] font-normal">列表模式</span>
                </>
              ) : (
                <>
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21" />
                    <line x1="9" y1="3" x2="9" y2="18" />
                    <line x1="15" y1="6" x2="15" y2="21" />
                  </svg>
                  <span className="hidden lg:inline text-[13px] font-normal">地图模式</span>
                </>
              )}
            </button>

            <button
              type="button"
              aria-label={menuExpanded ? '关闭菜单' : '展开菜单'}
              aria-expanded={menuExpanded}
              onClick={onToggleMenu}
              className="w-9 h-9 flex items-center justify-center text-white/80 hover:text-white active:text-white transition-colors duration-150"
            >
              <span className="relative w-[18px] h-[18px] block">
                <span
                  className="absolute left-0 w-[18px] h-[1.6px] bg-current rounded-full transition-all duration-300 ease-out"
                  style={{
                    top: menuExpanded ? '8.2px' : '5px',
                    transform: menuExpanded ? 'rotate(45deg)' : 'rotate(0deg)',
                  }}
                />
                <span
                  className="absolute left-0 w-[18px] h-[1.6px] bg-current rounded-full transition-all duration-300 ease-out"
                  style={{
                    top: menuExpanded ? '8.2px' : '11.5px',
                    transform: menuExpanded ? 'rotate(-45deg)' : 'rotate(0deg)',
                  }}
                />
              </span>
            </button>
          </div>
        </div>

        {/* 全屏下拉菜单主体（懒加载） */}
        {mountMenuBody && (
          <Suspense fallback={<div className="w-full h-[calc(100dvh-48px)]" />}>
            <LazyMenuDrawer
              menuExpanded={menuExpanded}
              authToken={authToken}
              currentUser={currentUser}
              defaultStartPage={defaultStartPage}
              defaultSortMode={defaultSortMode}
              defaultCampusMode={defaultCampusMode}
              pinnedPiles={pinnedPiles}
              campusPinnedCounts={campusPinnedCounts}
              campusPinnedRanks={campusPinnedRanks}
              searchHistory={searchHistory}
              pinBusy={pinBusy}
              onAuthSuccess={onAuthSuccess}
              onLogout={onLogout}
              onChangeDefaultStartPage={onChangeDefaultStartPage}
              onChangeDefaultSortMode={onChangeDefaultSortMode}
              onChangeDefaultCampusMode={onChangeDefaultCampusMode}
              onUnpinPile={onUnpinPile}
              onMovePinnedPile={onMovePinnedPile}
              onSelectHistoryKeyword={onSelectHistoryKeyword}
              onDeleteHistoryKeyword={onDeleteHistoryKeyword}
              onClearSearchHistory={onClearSearchHistory}
            />
          </Suspense>
        )}
      </header>
    );
  }
);
TopNav.displayName = 'TopNav';
