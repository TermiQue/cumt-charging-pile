import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { reportSiteVisit } from './api';
import { FloatingActionControls } from './components/FloatingActionControls';
import { PileListSection } from './components/home/PileListSection';
import { SearchAndFilterBar } from './components/home/SearchAndFilterBar';
import { TopNav } from './components/TopNav';
import { useAuthSession } from './hooks/useAuthSession';
import { INITIAL_RENDER_SLICE, useCampusPiles } from './hooks/useCampusPiles';
import { useIsDesktop } from './hooks/useMediaQuery';
import { usePileStatusLoader } from './hooks/usePileStatusLoader';
import {
  AuthSessionResponse,
  CampusCode,
  ChargingPileItem,
  PileCatalogBrief,
  StartPageMode,
} from './types';
import { formatUpdateClock, solveSmoothBezier } from './utils/pileUtils';
import {
  emitTelemetryBehavior,
  notifyDetailCollapsed,
  notifyDetailExpanded,
  syncTelemetryRuntimeContext,
} from './utils/telemetry';

const LazyCampusMapMode = React.lazy(() =>
  import('./components/CampusMapMode').then((m) => ({ default: m.CampusMapMode }))
);

const LazyDesktopDetailPane = React.lazy(() =>
  import('./components/DesktopDetailPane').then((m) => ({
    default: m.DesktopDetailPane,
  }))
);

const LazyHelpPage = React.lazy(() =>
  import('./components/HelpPage').then((m) => ({
    default: m.HelpPage,
  }))
);

const RENDER_STEP = 16;
const TOP_NAV_HEIGHT_PX = 48;
const VISIT_SESSION_GAP_MS = 30 * 60 * 1000;

let lastVisitReportedAt = 0;

export const App: React.FC = () => {
  const isDesktop = useIsDesktop();
  const isDesktopRef = useRef<boolean>(isDesktop);
  isDesktopRef.current = isDesktop;

  const [activePage, setActivePage] = useState<'home' | 'map' | 'help'>('home');
  const [lastMainPage, setLastMainPage] = useState<'home' | 'map'>('home');
  const [menuExpanded, setMenuExpanded] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [renderedCount, setRenderedCount] = useState(INITIAL_RENDER_SLICE);
  const [expandedSuid, setExpandedSuid] = useState<string | null>(null);
  const [mapExpandedSuid, setMapExpandedSuid] = useState<string | null>(null);
  const [switchSpinToggle, setSwitchSpinToggle] = useState(false);

  const activePageRef = useRef(activePage);
  activePageRef.current = activePage;
  const lastMainPageRef = useRef(lastMainPage);
  lastMainPageRef.current = lastMainPage;
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const expandedSuidRef = useRef(expandedSuid);
  expandedSuidRef.current = expandedSuid;

  const hasManualNavChoiceRef = useRef(false);
  const searchCommitTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mapFocusSuidsRef = useRef<string[]>([]);
  const scrollAnimCleanupRef = useRef<(() => void) | null>(null);

  // Hook 间解耦桥接 Ref，避免循环依赖并保持所有回调引用稳定
  const resetStatusesRef = useRef<() => void>(() => {});
  const scheduleLazyFlushRef = useRef<() => void>(() => {});
  const snapshotFrequencyOrderRef = useRef<() => void>(() => {});
  const flushDeferredPinOrderRef = useRef<() => void>(() => {});

  useEffect(() => {
    return () => {
      scrollAnimCleanupRef.current?.();
      if (searchCommitTimerRef.current !== null) {
        window.clearTimeout(searchCommitTimerRef.current);
      }
    };
  }, []);

  // 首屏浏览器空闲时按需预热常用懒加载分包（尊重用户的省流量模式 saveData）
  useEffect(() => {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (conn?.saveData) return;

    const prefetch = () => {
      void import('./components/SplitMiniMap');
      if (isDesktopRef.current) {
        void import('./components/DesktopDetailPane');
      }
    };

    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch, { timeout: 2800 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(prefetch, 1800);
    return () => window.clearTimeout(timer);
  }, []);

  // 静默上报单次访问人次（防 StrictMode 双次挂载重复计数；后台挂起超过 30 分钟重新唤醒记为新一次访问）
  useEffect(() => {
    const maybeReportVisit = () => {
      const now = Date.now();
      if (now - lastVisitReportedAt >= VISIT_SESSION_GAP_MS) {
        lastVisitReportedAt = now;
        void reportSiteVisit();
      }
    };
    maybeReportVisit();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        maybeReportVisit();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  const handleCampusClearedUi = useCallback((slice: number) => {
    setSearchQuery('');
    setExpandedSuid(null);
    setMapExpandedSuid(null);
    setRenderedCount(slice);
  }, []);

  const handleSortChangedUi = useCallback((slice: number) => {
    setExpandedSuid(null);
    setRenderedCount(slice);
  }, []);

  const {
    campus,
    campusRef,
    sortBy,
    piles,
    catalogBriefs,
    userCoords,
    isInitialLoading,
    isLocatingSort,
    sortNotice,
    errorMsg,
    setErrorMsg,
    hasManualCampusChoiceRef,
    flashSortNotice,
    ensureCatalogLoaded,
    loadCampusFlow,
    handleSelectSort,
    handleSyncPreferredSort,
    handleSyncPreferredCampus,
    handleFallbackSortFromFrequency,
    refreshLocationSilently,
  } = useCampusPiles({
    activePage,
    isDesktopRef,
    onResetForCampusSwitch: () => resetStatusesRef.current(),
    onScheduleLazyFlush: () => scheduleLazyFlushRef.current(),
    onSnapshotFrequencyOrder: () => snapshotFrequencyOrderRef.current(),
    onFlushDeferredPinOrder: () => flushDeferredPinOrderRef.current(),
    onCampusClearedUi: handleCampusClearedUi,
    onSortChangedUi: handleSortChangedUi,
    onRenderSliceChange: setRenderedCount,
  });

  const {
    statuses,
    lastUpdatedAt,
    isRefreshing,
    scheduleLazyFlush,
    resetForCampusSwitch,
    handleObserveChange,
    enqueueSuidIfNeeded,
    refreshActivePiles,
  } = usePileStatusLoader({
    activePage,
    menuExpanded,
    isDesktop,
    isInitialLoading,
    piles,
    expandedSuid,
    mapFocusSuidsRef,
  });

  resetStatusesRef.current = resetForCampusSwitch;
  scheduleLazyFlushRef.current = scheduleLazyFlush;

  const catalogMap = useMemo(() => {
    const map = new Map<string, PileCatalogBrief>();
    for (const item of catalogBriefs) {
      map.set(item.suid, item);
    }
    for (const p of piles) {
      map.set(p.suid, { suid: p.suid, name: p.name, campusCode: p.campusCode });
    }
    return map;
  }, [catalogBriefs, piles]);

  const smoothScrollRowToTop = useCallback((rowEl: HTMLElement, initialViewportTop: number) => {
    scrollAnimCleanupRef.current?.();

    let rafId = 0;
    let cancelled = false;

    const cleanupListeners = () => {
      window.removeEventListener('wheel', cancelOnUserInput);
      window.removeEventListener('touchmove', cancelOnUserInput);
    };

    const cancelOnUserInput = () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      cleanupListeners();
    };

    window.addEventListener('wheel', cancelOnUserInput, { passive: true });
    window.addEventListener('touchmove', cancelOnUserInput, { passive: true });

    scrollAnimCleanupRef.current = () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      cleanupListeners();
    };

    const startTime = performance.now();
    const durationMs = 300;
    const settleUntilMs = 340;

    const step = (now: number) => {
      if (cancelled) return;
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / durationMs);
      const ease = solveSmoothBezier(progress);

      const desiredViewportTop =
        initialViewportTop + (TOP_NAV_HEIGHT_PX - initialViewportTop) * ease;
      const currentViewportTop = rowEl.getBoundingClientRect().top;
      const delta = currentViewportTop - desiredViewportTop;

      if (Math.abs(delta) > 0.2) {
        window.scrollTo(0, Math.max(0, window.scrollY + delta));
      }

      if (elapsed < settleUntilMs) {
        rafId = window.requestAnimationFrame(step);
      } else {
        cleanupListeners();
      }
    };

    rafId = window.requestAnimationFrame(step);
  }, []);

  const handleSyncInitialPage = useCallback((prefPage: StartPageMode) => {
    if (!hasManualNavChoiceRef.current) {
      setActivePage(prefPage);
      setLastMainPage(prefPage);
    }
  }, []);

  const handleScrollPinnedExpandedOnHome = useCallback(
    (suid: string) => {
      if (
        isDesktopRef.current ||
        activePageRef.current !== 'home' ||
        expandedSuidRef.current !== suid ||
        menuExpanded
      ) {
        return;
      }
      window.requestAnimationFrame(() => {
        const rowEl = document.querySelector<HTMLElement>(
          `[data-suid="${CSS.escape(suid)}"]`
        );
        if (rowEl) {
          smoothScrollRowToTop(rowEl, rowEl.getBoundingClientRect().top);
        }
      });
    },
    [menuExpanded, smoothScrollRowToTop]
  );

  const openAuthMenu = useCallback(() => setMenuExpanded(true), []);
  const activeExpandedSuid = activePage === 'map' ? mapExpandedSuid : expandedSuid;

  const {
    authToken,
    currentUser,
    defaultStartPage,
    defaultSortMode,
    defaultCampusMode,
    sortPinnedSuids,
    pinnedSet,
    pinBusy,
    allPinnedSummaries,
    campusPinnedCounts,
    campusPinnedRanks,
    searchHistory,
    freqSortSnapshot,
    clearingFreq,
    freqClearedFlash,
    flushDeferredPinOrderNow,
    snapshotFrequencyOrder,
    handleAuthSuccess,
    handleLogout,
    handleChangeDefaultStartPage,
    handleChangeDefaultSortMode,
    handleChangeDefaultCampusMode,
    trackUsage,
    handleInspectPort,
    handleTrackMapGroupVisit,
    commitSearchKeyword,
    handleDeleteSearchKeyword,
    handleClearSearchHistory,
    handleClearFrequencyRecords,
    handlePinToggle,
    handlePinMove,
  } = useAuthSession({
    catalogMap,
    activeExpandedSuid,
    menuExpanded,
    onSyncInitialPage: handleSyncInitialPage,
    onSyncPreferredSort: handleSyncPreferredSort,
    onSyncPreferredCampus: handleSyncPreferredCampus,
    onScheduleLazyFlush: scheduleLazyFlush,
    onOpenAuthMenu: openAuthMenu,
    onNotice: flashSortNotice,
    onFallbackSortFromFrequency: handleFallbackSortFromFrequency,
    onScrollPinnedExpandedOnHome: handleScrollPinnedExpandedOnHome,
  });

  snapshotFrequencyOrderRef.current = snapshotFrequencyOrder;
  flushDeferredPinOrderRef.current = flushDeferredPinOrderNow;

  // 仅当打开菜单或存在当前校区外的置顶桩时才按需拉取全校目录
  useEffect(() => {
    if (menuExpanded) {
      ensureCatalogLoaded();
      return;
    }
    if (pinnedSet.size === 0 || piles.length === 0) return;
    const currentSet = new Set(piles.map((p) => p.suid));
    for (const s of pinnedSet) {
      if (!currentSet.has(s)) {
        ensureCatalogLoaded();
        return;
      }
    }
  }, [menuExpanded, pinnedSet, piles, ensureCatalogLoaded]);

  // PC 桌面端全局键盘快捷键：按 `/` 快速聚焦搜索框，按 `Esc` 收起展开详情或失焦搜索
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (menuExpanded || activePage !== 'home') return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable;

      if (e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (e.key === 'Escape') {
        if (isEditable) {
          target.blur();
        } else if (expandedSuidRef.current !== null) {
          setExpandedSuid(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuExpanded, activePage]);

  const orderedPiles = useMemo(() => {
    let base: ChargingPileItem[];
    if (sortBy === 'alphabetical') {
      base = piles.slice().sort((a, b) => (a.alphaRank ?? 0) - (b.alphaRank ?? 0));
    } else if (sortBy === 'frequency') {
      base = piles.slice().sort((a, b) => {
        const sa = freqSortSnapshot[a.suid] ?? 0;
        const sb = freqSortSnapshot[b.suid] ?? 0;
        if (sb !== sa) return sb - sa;
        return 0;
      });
    } else {
      base = piles;
    }

    if (sortPinnedSuids.length === 0) return base;

    const pinRankMap = new Map<string, number>();
    sortPinnedSuids.forEach((s, idx) => pinRankMap.set(s, idx));

    const pinnedGroup: ChargingPileItem[] = [];
    const unpinnedGroup: ChargingPileItem[] = [];

    for (const item of base) {
      if (pinRankMap.has(item.suid)) {
        pinnedGroup.push(item);
      } else {
        unpinnedGroup.push(item);
      }
    }

    pinnedGroup.sort((a, b) => (pinRankMap.get(a.suid) ?? 0) - (pinRankMap.get(b.suid) ?? 0));
    return [...pinnedGroup, ...unpinnedGroup];
  }, [piles, sortBy, freqSortSnapshot, sortPinnedSuids]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredPiles = useMemo(() => {
    if (!normalizedQuery) return orderedPiles;
    return orderedPiles.filter(
      (p) =>
        p.name.toLowerCase().includes(normalizedQuery) ||
        p.regionName.toLowerCase().includes(normalizedQuery) ||
        p.suid.toLowerCase().includes(normalizedQuery)
    );
  }, [orderedPiles, normalizedQuery]);

  const filteredPilesRef = useRef(filteredPiles);
  filteredPilesRef.current = filteredPiles;

  // 在 useEffect 中同步遥测上下文（严禁在渲染阶段执行外部模块状态突变）
  const onMiniProgramUsage = useCallback(
    (suid: string) => {
      trackUsage([suid], 'launch_miniprogram');
    },
    [trackUsage]
  );

  useEffect(() => {
    syncTelemetryRuntimeContext({
      campus,
      pageMode: activePage,
      sortMode: sortBy,
      authToken,
      coords: userCoords,
      displayedPiles: filteredPiles,
      statuses,
      onMiniProgramUsage,
    });
  }, [campus, activePage, sortBy, authToken, userCoords, filteredPiles, statuses, onMiniProgramUsage]);

  // 统一采集单桩展开曝光与停留时长 dwell_ms
  const prevTelemetryExpandedRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevTelemetryExpandedRef.current;
    if (prev === activeExpandedSuid) return;
    prevTelemetryExpandedRef.current = activeExpandedSuid;
    if (prev) {
      notifyDetailCollapsed(prev);
    }
    if (activeExpandedSuid) {
      notifyDetailExpanded(activeExpandedSuid);
    }
  }, [activeExpandedSuid]);

  useEffect(() => {
    if (searchCommitTimerRef.current !== null) {
      window.clearTimeout(searchCommitTimerRef.current);
      searchCommitTimerRef.current = null;
    }
    const clean = searchQuery.trim();
    if (!clean || filteredPiles.length === 0) return;

    searchCommitTimerRef.current = window.setTimeout(() => {
      commitSearchKeyword(
        campusRef.current,
        clean,
        filteredPiles.slice(0, 4).map((p) => p.suid)
      );
    }, 1100);
  }, [searchQuery, filteredPiles, commitSearchKeyword, campusRef]);

  const currentCampusPinCount = useMemo(() => {
    let cnt = 0;
    for (const s of sortPinnedSuids) {
      if (catalogMap.get(s)?.campusCode === campus) cnt += 1;
    }
    return cnt;
  }, [sortPinnedSuids, catalogMap, campus]);

  const effectiveRenderLimit = Math.max(renderedCount, currentCampusPinCount + 4);
  const visiblePilesSlice = useMemo(() => {
    if (normalizedQuery) return filteredPiles;
    return filteredPiles.slice(0, effectiveRenderLimit);
  }, [filteredPiles, normalizedQuery, effectiveRenderLimit]);

  const visiblePilesSliceRef = useRef(visiblePilesSlice);
  visiblePilesSliceRef.current = visiblePilesSlice;

  // 彻底移除 searchQuery / expandedSuid 依赖与 state updater 内副作用，确保所有 PileRow 的 React.memo 100% 命中
  const handleToggleExpand = useCallback(
    (suid: string) => {
      const desktopMode = isDesktopRef.current;
      const openNext = expandedSuidRef.current !== suid;

      if (openNext) {
        const rowEl = !desktopMode
          ? document.querySelector<HTMLElement>(`[data-suid="${CSS.escape(suid)}"]`)
          : null;
        const initialTop = rowEl ? rowEl.getBoundingClientRect().top : null;

        setExpandedSuid(suid);
        trackUsage([suid], 'expand');
        const trimmedSearch = searchQueryRef.current.trim();
        if (trimmedSearch) {
          commitSearchKeyword(campusRef.current, trimmedSearch);
        }
        if (!desktopMode && rowEl && initialTop !== null) {
          smoothScrollRowToTop(rowEl, initialTop);
        }
      } else {
        scrollAnimCleanupRef.current?.();
        setExpandedSuid(null);
      }

      enqueueSuidIfNeeded(suid);
    },
    [trackUsage, commitSearchKeyword, campusRef, smoothScrollRowToTop, enqueueSuidIfNeeded]
  );

  const handleSelectPileFromDesktopOverview = useCallback(
    (suid: string) => {
      const list = filteredPilesRef.current;
      const idxInFiltered = list.findIndex((p) => p.suid === suid);
      setRenderedCount((prev) =>
        idxInFiltered >= prev ? Math.min(list.length, idxInFiltered + 8) : prev
      );
      setExpandedSuid(suid);
      trackUsage([suid], 'expand');
      enqueueSuidIfNeeded(suid);
      window.requestAnimationFrame(() => {
        const rowEl = document.querySelector<HTMLElement>(`[data-suid="${CSS.escape(suid)}"]`);
        rowEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    },
    [trackUsage, enqueueSuidIfNeeded]
  );

  const handleMapActiveFocusChange = useCallback(
    (focusSuids: string[], nextMapExpanded: string | null) => {
      mapFocusSuidsRef.current = focusSuids;
      setMapExpandedSuid(nextMapExpanded);
    },
    []
  );

  const handleSelectHistoryFromMenu = useCallback(
    (targetCampus: CampusCode, keyword: string) => {
      hasManualNavChoiceRef.current = true;
      setMenuExpanded(false);
      searchInputRef.current?.blur();
      setActivePage('home');
      setExpandedSuid(null);
      flushDeferredPinOrderNow();
      if (targetCampus !== campusRef.current) {
        hasManualCampusChoiceRef.current = true;
        campusRef.current = targetCampus;
        void loadCampusFlow({ targetCampus, acquireLocation: false }).then(() => {
          setSearchQuery(keyword);
        });
      } else {
        setSearchQuery(keyword);
      }
    },
    [campusRef, hasManualCampusChoiceRef, loadCampusFlow, flushDeferredPinOrderNow]
  );

  const handleScrollToTop = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    scrollAnimCleanupRef.current?.();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const triggerCampusSwitch = useCallback(() => {
    const nextCampus: CampusCode = campusRef.current === 'nh' ? 'wc' : 'nh';
    hasManualCampusChoiceRef.current = true;
    campusRef.current = nextCampus;
    emitTelemetryBehavior({ eventType: 'switch_campus', channel: nextCampus });
    setSwitchSpinToggle((v) => !v);
    setSearchQuery('');
    setExpandedSuid(null);
    setMapExpandedSuid(null);
    flushDeferredPinOrderNow();
    scrollAnimCleanupRef.current?.();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    void loadCampusFlow({ targetCampus: nextCampus, acquireLocation: false });
  }, [campusRef, hasManualCampusChoiceRef, flushDeferredPinOrderNow, loadCampusFlow]);

  const handleSwitchCampus = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.currentTarget.blur();
      triggerCampusSwitch();
    },
    [triggerCampusSwitch]
  );

  const handleManualRefresh = useCallback(
    async (e: React.MouseEvent<HTMLButtonElement>) => {
      e.currentTarget.blur();
      if (isRefreshing || isInitialLoading) return;

      if (piles.length === 0) {
        await loadCampusFlow({ targetCampus: campusRef.current, acquireLocation: false });
        return;
      }

      if (activePageRef.current === 'map') {
        if (mapFocusSuidsRef.current.length > 0) {
          trackUsage(mapFocusSuidsRef.current, 'refresh_focus');
          emitTelemetryBehavior({
            eventType: 'refresh_focus',
            targetSuid: mapFocusSuidsRef.current[0],
            relatedSuids: mapFocusSuidsRef.current,
          });
        }
      } else if (expandedSuidRef.current) {
        trackUsage([expandedSuidRef.current], 'refresh_focus');
        emitTelemetryBehavior({
          eventType: 'refresh_focus',
          targetSuid: expandedSuidRef.current,
        });
      }

      setErrorMsg(null);
      refreshLocationSilently();

      try {
        await refreshActivePiles(visiblePilesSliceRef.current.map((p) => p.suid));
      } catch {
        setErrorMsg('实时状态刷新失败，请稍后重试');
      }
    },
    [
      isRefreshing,
      isInitialLoading,
      piles.length,
      campusRef,
      loadCampusFlow,
      trackUsage,
      setErrorMsg,
      refreshLocationSilently,
      refreshActivePiles,
    ]
  );

  const handleManualRefreshClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      void handleManualRefresh(e);
    },
    [handleManualRefresh]
  );

  // 全部顶级稳定回调（严格保护 TopNav / HelpPage / CampusMapMode / DesktopDetailPane / SearchAndFilterBar 的 React.memo）
  const handleToggleMenu = useCallback(() => setMenuExpanded((v) => !v), []);

  const handleToggleHelpPage = useCallback(() => {
    hasManualNavChoiceRef.current = true;
    setMenuExpanded(false);
    flushDeferredPinOrderNow();
    if (activePageRef.current === 'help') {
      setActivePage(lastMainPageRef.current);
    } else {
      setLastMainPage(activePageRef.current);
      setActivePage('help');
    }
  }, [flushDeferredPinOrderNow]);

  const handleToggleMapPage = useCallback(() => {
    hasManualNavChoiceRef.current = true;
    setMenuExpanded(false);
    flushDeferredPinOrderNow();
    const cur = activePageRef.current;
    const base = cur === 'help' ? lastMainPageRef.current : cur;
    const next = base === 'map' ? 'home' : 'map';
    emitTelemetryBehavior({ eventType: 'switch_page', channel: next });
    setLastMainPage(next);
    setActivePage(next);
  }, [flushDeferredPinOrderNow]);

  const handleGoHome = useCallback(() => {
    hasManualNavChoiceRef.current = true;
    setMenuExpanded(false);
    flushDeferredPinOrderNow();
    setLastMainPage('home');
    setActivePage('home');
  }, [flushDeferredPinOrderNow]);

  const handleNavAuthSuccess = useCallback(
    (session: AuthSessionResponse) => {
      handleAuthSuccess(session);
      setMenuExpanded(false);
    },
    [handleAuthSuccess]
  );

  const handleUnpinFromMenu = useCallback(
    (suid: string) => {
      void handlePinToggle(suid, true);
    },
    [handlePinToggle]
  );

  const handleMovePinFromMenu = useCallback(
    (suid: string, dir: 'up' | 'down') => {
      void handlePinMove(suid, dir);
    },
    [handlePinMove]
  );

  const handleBackFromHelp = useCallback(() => {
    setActivePage(lastMainPageRef.current);
  }, []);

  const handleTrackMapExpand = useCallback(
    (suid: string) => {
      trackUsage([suid], 'expand');
    },
    [trackUsage]
  );

  const handlePinToggleCallback = useCallback(
    (suid: string, pinned: boolean) => {
      void handlePinToggle(suid, pinned);
    },
    [handlePinToggle]
  );

  const handleCloseDesktopSelection = useCallback(() => setExpandedSuid(null), []);

  const handleOpenMapFromOverview = useCallback(() => {
    hasManualNavChoiceRef.current = true;
    flushDeferredPinOrderNow();
    setLastMainPage('map');
    setActivePage('map');
  }, [flushDeferredPinOrderNow]);

  const handleSubmitSearch = useCallback(() => {
    const clean = searchQueryRef.current.trim();
    if (clean) {
      commitSearchKeyword(
        campusRef.current,
        clean,
        filteredPilesRef.current.slice(0, 4).map((p) => p.suid)
      );
    }
  }, [commitSearchKeyword, campusRef]);

  const handleLoadMorePiles = useCallback(() => {
    setRenderedCount((prev) => Math.min(filteredPilesRef.current.length, prev + RENDER_STEP));
  }, []);

  const handleClearFreqClick = useCallback(() => {
    void handleClearFrequencyRecords();
  }, [handleClearFrequencyRecords]);

  const handleSortClick = useCallback(
    (mode: 'distance' | 'alphabetical' | 'frequency') => {
      void handleSelectSort(mode);
    },
    [handleSelectSort]
  );

  const selectedDesktopPile = useMemo(
    () =>
      isDesktop && expandedSuid
        ? orderedPiles.find((p) => p.suid === expandedSuid) || null
        : null,
    [isDesktop, expandedSuid, orderedPiles]
  );

  const currentCampusHistory = searchHistory[campus] || [];
  const updateTimeText =
    isRefreshing || (lastUpdatedAt === null && isInitialLoading)
      ? '更新中...'
      : lastUpdatedAt !== null
      ? `更新于 ${formatUpdateClock(lastUpdatedAt)}`
      : '等待加载';

  return (
    <div className="min-h-dvh bg-white text-[#161617]">
      <TopNav
        activePage={activePage}
        lastMainPage={lastMainPage}
        menuExpanded={menuExpanded}
        authToken={authToken}
        currentUser={currentUser}
        defaultStartPage={defaultStartPage}
        defaultSortMode={defaultSortMode}
        defaultCampusMode={defaultCampusMode}
        pinnedPiles={allPinnedSummaries}
        campusPinnedCounts={campusPinnedCounts}
        campusPinnedRanks={campusPinnedRanks}
        searchHistory={searchHistory}
        pinBusy={pinBusy}
        onToggleMenu={handleToggleMenu}
        onToggleHelpPage={handleToggleHelpPage}
        onToggleMapPage={handleToggleMapPage}
        onGoHome={handleGoHome}
        onAuthSuccess={handleNavAuthSuccess}
        onLogout={handleLogout}
        onChangeDefaultStartPage={handleChangeDefaultStartPage}
        onChangeDefaultSortMode={handleChangeDefaultSortMode}
        onChangeDefaultCampusMode={handleChangeDefaultCampusMode}
        onUnpinPile={handleUnpinFromMenu}
        onMovePinnedPile={handleMovePinFromMenu}
        onSelectHistoryKeyword={handleSelectHistoryFromMenu}
        onDeleteHistoryKeyword={handleDeleteSearchKeyword}
        onClearSearchHistory={handleClearSearchHistory}
      />

      <div className="pt-12 min-h-dvh flex flex-col bg-white">
        {(isInitialLoading || isRefreshing) && (
          <div className="fixed top-12 left-0 right-0 h-[2px] bg-white overflow-hidden z-40">
            <div className="h-full w-1/2 bg-[#428675] entry-loader-bar" />
          </div>
        )}

        {activePage === 'help' ? (
          <Suspense
            fallback={
              <div className="w-full max-w-[640px] lg:max-w-[880px] mx-auto px-4 lg:px-8 pt-8 flex-1 bg-white animate-pulse">
                <div className="h-7 w-48 bg-black/[0.06] rounded" />
              </div>
            }
          >
            <LazyHelpPage onBack={handleBackFromHelp} />
          </Suspense>
        ) : activePage === 'map' ? (
          <Suspense
            fallback={
              <div className="fixed top-12 inset-x-0 bottom-0 bg-[#F3F5F3] animate-pulse" />
            }
          >
            <LazyCampusMapMode
              campus={campus}
              piles={orderedPiles}
              statuses={statuses}
              userCoords={userCoords}
              updateTimeText={updateTimeText}
              pinnedSet={pinnedSet}
              pinBusy={pinBusy}
              onObserveChange={handleObserveChange}
              onPinToggle={handlePinToggleCallback}
              onInspectPort={handleInspectPort}
              onTrackExpand={handleTrackMapExpand}
              onTrackGroupVisit={handleTrackMapGroupVisit}
              onActiveFocusChange={handleMapActiveFocusChange}
            />
          </Suspense>
        ) : (
          <main className="w-full max-w-[640px] lg:max-w-[1180px] xl:max-w-[1260px] mx-auto px-4 lg:px-8 flex-1 bg-white">
            <SearchAndFilterBar
              campus={campus}
              sortBy={sortBy}
              searchQuery={searchQuery}
              currentCampusHistory={currentCampusHistory}
              isLocatingSort={isLocatingSort}
              clearingFreq={clearingFreq}
              freqClearedFlash={freqClearedFlash}
              sortNotice={sortNotice}
              updateTimeText={updateTimeText}
              searchInputRef={searchInputRef}
              onSearchQueryChange={setSearchQuery}
              onSubmitSearch={handleSubmitSearch}
              onSelectQuickHistory={setSearchQuery}
              onDeleteHistoryKeyword={handleDeleteSearchKeyword}
              onSwitchCampus={triggerCampusSwitch}
              onSelectSort={handleSortClick}
              onClearFrequencyRecords={handleClearFreqClick}
            />

            <div className="pile-divider" />

            {errorMsg && (
              <div className="py-6 text-center text-sm text-[#AB372F] bg-white">{errorMsg}</div>
            )}

            {/* 主工作区：移动端单列手风琴，PC 桌面端纯白平铺双栏 */}
            <div className="lg:grid lg:grid-cols-12 lg:gap-10 lg:pt-2">
              <div className="lg:col-span-7 min-w-0">
                <PileListSection
                  isInitialLoading={isInitialLoading}
                  totalPilesCount={piles.length}
                  visiblePilesSlice={visiblePilesSlice}
                  filteredTotalCount={filteredPiles.length}
                  effectiveRenderLimit={effectiveRenderLimit}
                  hasSearchQuery={Boolean(normalizedQuery)}
                  statuses={statuses}
                  expandedSuid={expandedSuid}
                  isDesktop={isDesktop}
                  pinnedSet={pinnedSet}
                  pinBusy={pinBusy}
                  onToggleExpand={handleToggleExpand}
                  onObserveChange={handleObserveChange}
                  onPinToggle={handlePinToggleCallback}
                  onInspectPort={handleInspectPort}
                  onLoadMore={handleLoadMorePiles}
                />
              </div>

              {isDesktop && (
                <div className="hidden lg:block lg:col-span-5 lg:border-l lg:border-black/[0.07] lg:pl-8 pt-2">
                  <Suspense
                    fallback={
                      <div className="h-[360px] bg-[#F3F5F3] rounded animate-pulse" />
                    }
                  >
                    <LazyDesktopDetailPane
                      campus={campus}
                      piles={orderedPiles}
                      selectedPile={selectedDesktopPile}
                      statuses={statuses}
                      isPinned={
                        selectedDesktopPile ? pinnedSet.has(selectedDesktopPile.suid) : false
                      }
                      pinBusy={pinBusy}
                      onSelectPile={handleSelectPileFromDesktopOverview}
                      onCloseSelection={handleCloseDesktopSelection}
                      onOpenMapMode={handleOpenMapFromOverview}
                      onPinToggle={handlePinToggleCallback}
                    />
                  </Suspense>
                </div>
              )}
            </div>
          </main>
        )}

        {(activePage === 'home' || activePage === 'help') && (
          <footer
            style={{ paddingBottom: 'max(26px, calc(env(safe-area-inset-bottom, 0px) + 18px))' }}
            className="w-full max-w-[640px] lg:max-w-[1180px] xl:max-w-[1260px] mx-auto px-4 lg:px-8 mt-auto pt-8 bg-white text-center select-none"
          >
            <div className="pile-divider mb-5" />
            <p className="text-[12px] text-[#8E8E93] tracking-wide">由 TermiQue 开发</p>
          </footer>
        )}
      </div>

      {(activePage === 'home' || activePage === 'map') && !menuExpanded && (
        <FloatingActionControls
          activePage={activePage}
          isDesktop={isDesktop}
          campus={campus}
          switchSpinToggle={switchSpinToggle}
          isRefreshing={isRefreshing}
          onSwitchCampus={handleSwitchCampus}
          onScrollToTop={handleScrollToTop}
          onManualRefresh={handleManualRefreshClick}
        />
      )}
    </div>
  );
};
