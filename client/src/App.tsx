import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  fetchLazyPileStatuses,
  fetchPileCatalog,
  fetchPileNodes,
  getStoredDefaultStartPage,
  reportSiteVisit,
  requestUserLocationOnce,
  subscribeUserLocation,
  UserCoordinates,
} from './api';
import { PileRow } from './components/PileRow';
import { TopNav } from './components/TopNav';
import { useAuthSession } from './hooks/useAuthSession';
import { useIsDesktop } from './hooks/useMediaQuery';
import {
  CampusCode,
  ChargingPileItem,
  DefaultCampusMode,
  PileCatalogBrief,
  PileLiveStatus,
  SortMode,
  StartPageMode,
} from './types';
import {
  getInitialCampusPreference,
  getInitialSortPreference,
} from './utils/localActivityStorage';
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

const INITIAL_RENDER_SLICE = 16;
const RENDER_STEP = 16;
const LAZY_BATCH_MAX = 14;
const HEARTBEAT_INTERVAL_MS = 20000;
const TOP_NAV_HEIGHT_PX = 48;
const VISIT_SESSION_GAP_MS = 30 * 60 * 1000;

let lastVisitReportedAt = 0;

const FLOATING_BOTTOM_STYLE: React.CSSProperties = {
  bottom: 'max(20px, env(safe-area-inset-bottom))',
};

const FLOATING_ABOVE_REFRESH_STYLE: React.CSSProperties = {
  bottom: 'calc(max(20px, env(safe-area-inset-bottom)) + 46px)',
};

export const App: React.FC = () => {
  const isDesktop = useIsDesktop();
  const isDesktopRef = useRef<boolean>(isDesktop);
  isDesktopRef.current = isDesktop;

  const [activePage, setActivePage] = useState<'home' | 'map' | 'help'>(() =>
    getStoredDefaultStartPage()
  );
  const [lastMainPage, setLastMainPage] = useState<'home' | 'map'>(() =>
    getStoredDefaultStartPage()
  );
  const [menuExpanded, setMenuExpanded] = useState(false);
  const [legendExpanded, setLegendExpanded] = useState(false);

  const [campus, setCampus] = useState<CampusCode>(() =>
    getInitialCampusPreference() === 'wc' ? 'wc' : 'nh'
  );
  const [sortBy, setSortBy] = useState<SortMode>(() =>
    getInitialSortPreference() === 'frequency' ? 'frequency' : 'alphabetical'
  );
  const [piles, setPiles] = useState<ChargingPileItem[]>([]);
  const [catalogBriefs, setCatalogBriefs] = useState<PileCatalogBrief[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [renderedCount, setRenderedCount] = useState(INITIAL_RENDER_SLICE);
  const [statuses, setStatuses] = useState<Record<string, PileLiveStatus>>({});
  const [expandedSuid, setExpandedSuid] = useState<string | null>(null);
  const [mapExpandedSuid, setMapExpandedSuid] = useState<string | null>(null);
  const [userCoords, setUserCoords] = useState<UserCoordinates | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);

  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLocatingSort, setIsLocatingSort] = useState(false);
  const [sortNotice, setSortNotice] = useState<string | null>(null);
  const [switchSpinToggle, setSwitchSpinToggle] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const coordsRef = useRef<UserCoordinates | null>(null);
  const campusRef = useRef<CampusCode>(getInitialCampusPreference() === 'wc' ? 'wc' : 'nh');
  const hasBootedCampusRef = useRef(false);
  const loadedStatusesCampusRef = useRef<CampusCode | null>(null);
  const hasManualCampusChoiceRef = useRef(false);
  const hasManualNavChoiceRef = useRef(false);
  const manualSortChoiceRef = useRef<SortMode | null>(null);
  const preferredSortRef = useRef<SortMode>(getInitialSortPreference());
  const preferredCampusRef = useRef<DefaultCampusMode>(getInitialCampusPreference());
  const sortNoticeTimerRef = useRef<number | null>(null);
  const searchCommitTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mapFocusSuidsRef = useRef<string[]>([]);

  const nearSuidsRef = useRef<Set<string>>(new Set());
  const visibleSuidsRef = useRef<Set<string>>(new Set());
  const queriedSuidsRef = useRef<Set<string>>(new Set());
  const inflightSuidsRef = useRef<Set<string>>(new Set());
  const lazyTimerRef = useRef<number | null>(null);
  const bottomSentinelRef = useRef<HTMLDivElement | null>(null);
  const scrollAnimCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      scrollAnimCleanupRef.current?.();
      if (sortNoticeTimerRef.current !== null) window.clearTimeout(sortNoticeTimerRef.current);
      if (searchCommitTimerRef.current !== null) window.clearTimeout(searchCommitTimerRef.current);
      if (lazyTimerRef.current !== null) window.clearTimeout(lazyTimerRef.current);
    };
  }, []);

  // 首屏渲染空闲后静默预热矢量地图分包，兼顾首屏极速加载与切换 0ms 响应
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void import('./components/SplitMiniMap');
      void import('./components/CampusMapMode');
      if (isDesktopRef.current) {
        void import('./components/DesktopDetailPane');
      }
    }, 900);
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

  // 拉取超轻量全校目录（供跨校区置顶名称解析）
  useEffect(() => {
    void fetchPileCatalog()
      .then((items) => setCatalogBriefs(items))
      .catch(() => {});
  }, []);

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

  const flashSortNotice = useCallback((msg: string) => {
    if (sortNoticeTimerRef.current !== null) {
      window.clearTimeout(sortNoticeTimerRef.current);
    }
    setSortNotice(msg);
    sortNoticeTimerRef.current = window.setTimeout(() => {
      setSortNotice(null);
      sortNoticeTimerRef.current = null;
    }, 2200);
  }, []);

  const recordStatusTimestamp = useCallback((batchResult: Record<string, PileLiveStatus>) => {
    const entries = Object.values(batchResult);
    if (entries.length === 0) return;
    let latest = 0;
    for (const item of entries) {
      if (item.updatedAt && item.updatedAt > latest) {
        latest = item.updatedAt;
      }
    }
    setLastUpdatedAt(latest > 0 ? latest : Date.now());
  }, []);

  const smoothScrollRowToTop = useCallback((rowEl: HTMLElement, initialViewportTop: number) => {
    scrollAnimCleanupRef.current?.();

    let rafId = 0;
    let cancelled = false;

    const cancelOnUserInput = () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      cleanupListeners();
    };

    const cleanupListeners = () => {
      window.removeEventListener('wheel', cancelOnUserInput);
      window.removeEventListener('touchmove', cancelOnUserInput);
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

  const flushLazyStatusQueue = useCallback(async () => {
    const pending: string[] = [];
    nearSuidsRef.current.forEach((suid) => {
      if (!queriedSuidsRef.current.has(suid) && !inflightSuidsRef.current.has(suid)) {
        pending.push(suid);
      }
    });

    if (pending.length === 0) return;

    const batch = pending.slice(0, LAZY_BATCH_MAX);
    batch.forEach((s) => inflightSuidsRef.current.add(s));

    try {
      const result = await fetchLazyPileStatuses(batch, { trigger: 'lazy' });
      batch.forEach((s) => {
        inflightSuidsRef.current.delete(s);
        queriedSuidsRef.current.add(s);
      });
      setStatuses((prev) => ({ ...prev, ...result }));
      recordStatusTimestamp(result);
    } catch {
      batch.forEach((s) => inflightSuidsRef.current.delete(s));
    }

    if (pending.length > LAZY_BATCH_MAX) {
      lazyTimerRef.current = window.setTimeout(() => {
        void flushLazyStatusQueue();
      }, 90);
    }
  }, [recordStatusTimestamp]);

  const scheduleLazyFlush = useCallback(() => {
    if (lazyTimerRef.current !== null) {
      window.clearTimeout(lazyTimerRef.current);
    }
    lazyTimerRef.current = window.setTimeout(() => {
      lazyTimerRef.current = null;
      void flushLazyStatusQueue();
    }, 80);
  }, [flushLazyStatusQueue]);

  const handleSyncInitialPage = useCallback((prefPage: StartPageMode) => {
    if (!hasManualNavChoiceRef.current) {
      setActivePage(prefPage);
      setLastMainPage(prefPage);
    }
  }, []);

  const snapshotFrequencyOrderRef = useRef<() => void>(() => {});
  const loadCampusFlowRef = useRef<
    (opts: { targetCampus: CampusCode | 'auto'; acquireLocation: boolean }) => Promise<void>
  >(async () => {});

  const resolveAutoTargetCampus = useCallback((): CampusCode | 'auto' => {
    const pref = preferredCampusRef.current;
    return pref === 'nh' || pref === 'wc' ? pref : 'auto';
  }, []);

  const handleSyncPreferredSort = useCallback(
    (prefSort: SortMode, fromMenuToggle = false) => {
      preferredSortRef.current = prefSort;
      if (fromMenuToggle) {
        manualSortChoiceRef.current = null;
      }
      if (!fromMenuToggle && manualSortChoiceRef.current !== null) {
        return;
      }
      if (prefSort === 'frequency') {
        if (fromMenuToggle) {
          snapshotFrequencyOrderRef.current();
        }
        setSortBy('frequency');
      } else if (prefSort === 'alphabetical') {
        setSortBy('alphabetical');
      } else {
        setSortBy(coordsRef.current ? 'distance' : 'alphabetical');
      }
      scheduleLazyFlush();
    },
    [scheduleLazyFlush]
  );

  const handleSyncPreferredCampus = useCallback(
    (prefCampus: DefaultCampusMode, fromMenuToggle = false) => {
      preferredCampusRef.current = prefCampus;
      if (fromMenuToggle) {
        hasManualCampusChoiceRef.current = false;
      }
      if (!fromMenuToggle && hasManualCampusChoiceRef.current) {
        return;
      }

      if (prefCampus === 'nh' || prefCampus === 'wc') {
        if (campusRef.current !== prefCampus) {
          campusRef.current = prefCampus;
          setCampus(prefCampus);
          setSearchQuery('');
          setExpandedSuid(null);
          setMapExpandedSuid(null);
          void loadCampusFlowRef.current({ targetCampus: prefCampus, acquireLocation: false });
        }
      } else if (fromMenuToggle && coordsRef.current) {
        void loadCampusFlowRef.current({ targetCampus: 'auto', acquireLocation: false });
      }
    },
    []
  );

  const handleFallbackSortFromFrequency = useCallback(() => {
    setSortBy((prev) => {
      if (prev === 'frequency' && preferredSortRef.current !== 'frequency') {
        manualSortChoiceRef.current = null;
        return preferredSortRef.current === 'alphabetical'
          ? 'alphabetical'
          : coordsRef.current
          ? 'distance'
          : 'alphabetical';
      }
      return prev;
    });
  }, []);

  const handleScrollPinnedExpandedOnHome = useCallback(
    (suid: string) => {
      if (isDesktopRef.current || activePage !== 'home' || expandedSuid !== suid || menuExpanded) {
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
    [activePage, expandedSuid, menuExpanded, smoothScrollRowToTop]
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
          (target as HTMLElement).blur();
        } else if (expandedSuid !== null) {
          setExpandedSuid(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuExpanded, activePage, expandedSuid]);

  const handleObserveChange = useCallback(
    (suid: string, isNear: boolean, isStrictlyVisible: boolean) => {
      if (isNear) nearSuidsRef.current.add(suid);
      else nearSuidsRef.current.delete(suid);

      if (isStrictlyVisible) visibleSuidsRef.current.add(suid);
      else visibleSuidsRef.current.delete(suid);

      if (isNear && !queriedSuidsRef.current.has(suid)) {
        scheduleLazyFlush();
      }
    },
    [scheduleLazyFlush]
  );

  const loadCampusFlow = useCallback(
    async (opts: { targetCampus: CampusCode | 'auto'; acquireLocation: boolean }) => {
      const isFirstLoad = loadedStatusesCampusRef.current === null;
      if (isFirstLoad) {
        setIsInitialLoading(true);
      }
      setErrorMsg(null);

      try {
        let coords = coordsRef.current;
        if (opts.acquireLocation) {
          coords = await requestUserLocationOnce({
            onLateUpdate: (lateCoords) => {
              coordsRef.current = lateCoords;
              setUserCoords(lateCoords);
              const desiredCampus: CampusCode | 'auto' = hasManualCampusChoiceRef.current
                ? campusRef.current
                : resolveAutoTargetCampus();
              void fetchPileNodes(desiredCampus, lateCoords)
                .then((lateResp) => {
                  const lateCampusChanged =
                    loadedStatusesCampusRef.current !== null &&
                    loadedStatusesCampusRef.current !== lateResp.campus;
                  campusRef.current = lateResp.campus;
                  setCampus(lateResp.campus);
                  setPiles(lateResp.piles);
                  if (!manualSortChoiceRef.current && preferredSortRef.current === 'distance') {
                    setSortBy(lateResp.sortBy);
                  }
                  setRenderedCount(isDesktopRef.current ? 32 : INITIAL_RENDER_SLICE);
                  if (lateCampusChanged) {
                    loadedStatusesCampusRef.current = lateResp.campus;
                    setLastUpdatedAt(null);
                    queriedSuidsRef.current.clear();
                    inflightSuidsRef.current.clear();
                    setStatuses({});
                  }
                  scheduleLazyFlush();
                })
                .catch(() => {});
            },
          });
          if (coords) {
            coordsRef.current = coords;
            setUserCoords(coords);
          }
        }

        const resolvedTarget: CampusCode | 'auto' =
          opts.targetCampus === 'auto' ? resolveAutoTargetCampus() : opts.targetCampus;
        const resp = await fetchPileNodes(resolvedTarget, coords);
        const campusChanged = loadedStatusesCampusRef.current !== resp.campus;
        loadedStatusesCampusRef.current = resp.campus;

        campusRef.current = resp.campus;
        setCampus(resp.campus);
        setPiles(resp.piles);
        snapshotFrequencyOrder();

        const targetSortChoice = manualSortChoiceRef.current ?? preferredSortRef.current;
        if (targetSortChoice === 'alphabetical') {
          setSortBy('alphabetical');
        } else if (targetSortChoice === 'frequency') {
          setSortBy('frequency');
        } else {
          setSortBy(resp.sortBy);
        }
        setRenderedCount(isDesktopRef.current ? 32 : INITIAL_RENDER_SLICE);

        if (campusChanged) {
          setLastUpdatedAt(null);
          queriedSuidsRef.current.clear();
          inflightSuidsRef.current.clear();
          setStatuses({});
        }
        scheduleLazyFlush();
      } catch {
        setErrorMsg('充电桩列表加载失败，请点击右下角刷新重试');
      } finally {
        setIsInitialLoading(false);
      }
    },
    [scheduleLazyFlush, snapshotFrequencyOrder, resolveAutoTargetCampus]
  );
  loadCampusFlowRef.current = loadCampusFlow;

  useEffect(() => {
    if (hasBootedCampusRef.current) return;
    hasBootedCampusRef.current = true;
    void loadCampusFlow({ targetCampus: 'auto', acquireLocation: true });
  }, [loadCampusFlow]);

  const handleSelectSort = async (mode: SortMode) => {
    if (isLocatingSort) return;
    flushDeferredPinOrderNow();

    const sliceSize = isDesktop ? 32 : INITIAL_RENDER_SLICE;

    if (mode === 'frequency') {
      manualSortChoiceRef.current = 'frequency';
      snapshotFrequencyOrder();
      setSortBy('frequency');
      emitTelemetryBehavior({ eventType: 'switch_sort', channel: 'frequency' });
      setExpandedSuid(null);
      setRenderedCount(sliceSize);
      scheduleLazyFlush();
      return;
    }

    if (mode === 'alphabetical') {
      manualSortChoiceRef.current = 'alphabetical';
      if (sortBy !== 'alphabetical') {
        setSortBy('alphabetical');
        emitTelemetryBehavior({ eventType: 'switch_sort', channel: 'alphabetical' });
        setExpandedSuid(null);
        setRenderedCount(sliceSize);
        scheduleLazyFlush();
      }
      return;
    }

    manualSortChoiceRef.current = 'distance';
    if (coordsRef.current) {
      if (sortBy !== 'distance') {
        setSortBy('distance');
        emitTelemetryBehavior({ eventType: 'switch_sort', channel: 'distance' });
        setExpandedSuid(null);
        setRenderedCount(sliceSize);
        scheduleLazyFlush();
      }
      return;
    }

    setIsLocatingSort(true);
    try {
      const freshCoords = await requestUserLocationOnce({ fastRenderBudgetMs: 6500 });
      if (!freshCoords) {
        manualSortChoiceRef.current = null;
        flashSortNotice('未获取定位权限');
        return;
      }
      coordsRef.current = freshCoords;
      setUserCoords(freshCoords);
      const resp = await fetchPileNodes(campusRef.current, freshCoords);
      setPiles(resp.piles);
      setSortBy('distance');
      emitTelemetryBehavior({ eventType: 'switch_sort', channel: 'distance' });
      setExpandedSuid(null);
      setRenderedCount(sliceSize);
      scheduleLazyFlush();
    } catch {
      flashSortNotice('定位排序请求失败');
    } finally {
      setIsLocatingSort(false);
    }
  };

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

  // 实时同步推荐训练特征上下文，并绑定小程序跳转 5.0 权重频率回调
  syncTelemetryRuntimeContext({
    campus,
    pageMode: activePage,
    sortMode: sortBy,
    authToken,
    coords: userCoords,
    displayedPiles: filteredPiles,
    statuses,
    onMiniProgramUsage: (suid: string) => {
      trackUsage([suid], 'launch_miniprogram');
    },
  });

  // 统一采集列表/桌面双栏/地图模式下单桩展开曝光与真实阅读停留时长 dwell_ms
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
  }, [searchQuery, filteredPiles, commitSearchKeyword]);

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

  // 列表触底渐进加载：覆盖从地图/帮助页切回列表后的重挂载生命周期，并结合滚动检测兜底彻底避免卡在“继续下滑加载更多”
  useEffect(() => {
    if (
      activePage !== 'home' ||
      isInitialLoading ||
      normalizedQuery ||
      effectiveRenderLimit >= filteredPiles.length
    ) {
      return;
    }

    const advanceSlice = () => {
      setRenderedCount((prev) => Math.min(filteredPiles.length, prev + RENDER_STEP));
    };

    const checkViewportReach = () => {
      const node = bottomSentinelRef.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      if (rect.top <= window.innerHeight + 420) {
        advanceSlice();
      }
    };

    const sentinel = bottomSentinelRef.current;
    let obs: IntersectionObserver | null = null;
    if (sentinel && typeof IntersectionObserver !== 'undefined') {
      obs = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            advanceSlice();
          }
        },
        { rootMargin: '420px 0px' }
      );
      obs.observe(sentinel);
    }

    const rafId = window.requestAnimationFrame(checkViewportReach);
    window.addEventListener('scroll', checkViewportReach, { passive: true });
    window.addEventListener('resize', checkViewportReach, { passive: true });

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', checkViewportReach);
      window.removeEventListener('resize', checkViewportReach);
      obs?.disconnect();
    };
  }, [
    activePage,
    isInitialLoading,
    normalizedQuery,
    effectiveRenderLimit,
    filteredPiles.length,
  ]);

  // 地图模式下若设备可提供位置信息，实时监听并更新用户当前位置（切后台或离开地图模式立即释放监听）
  useEffect(() => {
    if (activePage !== 'map') return;

    let stopWatch: (() => void) | null = null;

    const syncWatchWithVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopWatch?.();
        stopWatch = null;
        return;
      }
      if (!stopWatch) {
        stopWatch = subscribeUserLocation((liveCoords) => {
          coordsRef.current = liveCoords;
          setUserCoords((prev) => {
            if (
              prev &&
              Math.abs(prev.latitude - liveCoords.latitude) < 1e-6 &&
              Math.abs(prev.longitude - liveCoords.longitude) < 1e-6 &&
              prev.accuracy === liveCoords.accuracy &&
              prev.heading === liveCoords.heading
            ) {
              return prev;
            }
            return liveCoords;
          });
        });
      }
    };

    syncWatchWithVisibility();
    document.addEventListener('visibilitychange', syncWatchWithVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncWatchWithVisibility);
      stopWatch?.();
    };
  }, [activePage]);

  // 地图模式（或 PC 桌面端右侧展示校区组团概览图时），按批次渐进补齐当前校区状态点颜色
  useEffect(() => {
    const shouldPreloadFullCampus =
      activePage === 'map' || (isDesktop && activePage === 'home');
    if (!shouldPreloadFullCampus || piles.length === 0 || isInitialLoading || isRefreshing) {
      return;
    }
    let added = false;
    for (const p of piles) {
      nearSuidsRef.current.add(p.suid);
      if (!queriedSuidsRef.current.has(p.suid) && !inflightSuidsRef.current.has(p.suid)) {
        added = true;
      }
    }
    if (added) {
      scheduleLazyFlush();
    }
  }, [activePage, isDesktop, piles, isInitialLoading, isRefreshing, scheduleLazyFlush]);

  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (
        document.visibilityState !== 'visible' ||
        (activePage !== 'home' && activePage !== 'map') ||
        menuExpanded
      ) {
        return;
      }
      const combined = new Set<string>(Array.from(visibleSuidsRef.current));
      if (activePage === 'home' && expandedSuid) combined.add(expandedSuid);
      const activeTargets = Array.from(combined).slice(0, LAZY_BATCH_MAX);

      if (activeTargets.length === 0) return;
      try {
        const fresh = await fetchLazyPileStatuses(activeTargets, {
          force: false,
          trigger: 'heartbeat',
        });
        setStatuses((prev) => ({ ...prev, ...fresh }));
        recordStatusTimestamp(fresh);
      } catch {
        // ignore
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [activePage, menuExpanded, expandedSuid, recordStatusTimestamp]);

  const handleToggleExpand = useCallback(
    (suid: string) => {
      const desktopMode = isDesktopRef.current;
      const rowEl = !desktopMode
        ? document.querySelector<HTMLElement>(`[data-suid="${CSS.escape(suid)}"]`)
        : null;
      const initialTop = rowEl ? rowEl.getBoundingClientRect().top : null;

      setExpandedSuid((prev) => {
        const openNext = prev !== suid;
        if (openNext) {
          trackUsage([suid], 'expand');
          if (searchQuery.trim()) {
            commitSearchKeyword(campusRef.current, searchQuery.trim());
          }
          if (!desktopMode && rowEl && initialTop !== null) {
            smoothScrollRowToTop(rowEl, initialTop);
          }
        } else {
          scrollAnimCleanupRef.current?.();
        }
        return openNext ? suid : null;
      });

      if (!queriedSuidsRef.current.has(suid) && !inflightSuidsRef.current.has(suid)) {
        nearSuidsRef.current.add(suid);
        scheduleLazyFlush();
      }
    },
    [
      searchQuery,
      trackUsage,
      commitSearchKeyword,
      scheduleLazyFlush,
      smoothScrollRowToTop,
    ]
  );

  // PC 右侧组团概览小地图点击某组圆点时：选中其首桩并在左侧列表平滑定位到可视区
  const handleSelectPileFromDesktopOverview = useCallback(
    (suid: string) => {
      const idxInFiltered = filteredPiles.findIndex((p) => p.suid === suid);
      if (idxInFiltered >= renderedCount) {
        setRenderedCount(Math.min(filteredPiles.length, idxInFiltered + 8));
      }
      setExpandedSuid(suid);
      trackUsage([suid], 'expand');
      if (!queriedSuidsRef.current.has(suid) && !inflightSuidsRef.current.has(suid)) {
        nearSuidsRef.current.add(suid);
        scheduleLazyFlush();
      }
      window.requestAnimationFrame(() => {
        const rowEl = document.querySelector<HTMLElement>(
          `[data-suid="${CSS.escape(suid)}"]`
        );
        rowEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    },
    [filteredPiles, renderedCount, trackUsage, scheduleLazyFlush]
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
      setSearchFocused(false);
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
    [loadCampusFlow, flushDeferredPinOrderNow]
  );

  const handleScrollToTop = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    scrollAnimCleanupRef.current?.();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const triggerCampusSwitch = useCallback(() => {
    const nextCampus: CampusCode = campus === 'nh' ? 'wc' : 'nh';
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
  }, [campus, flushDeferredPinOrderNow, loadCampusFlow]);

  const handleSwitchCampus = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    triggerCampusSwitch();
  };

  const handleManualRefresh = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    if (isRefreshing || isInitialLoading) return;

    if (piles.length === 0) {
      await loadCampusFlow({ targetCampus: campusRef.current, acquireLocation: false });
      return;
    }

    if (activePage === 'map') {
      if (mapFocusSuidsRef.current.length > 0) {
        trackUsage(mapFocusSuidsRef.current, 'refresh_focus');
        emitTelemetryBehavior({
          eventType: 'refresh_focus',
          targetSuid: mapFocusSuidsRef.current[0],
          relatedSuids: mapFocusSuidsRef.current,
        });
      }
    } else if (expandedSuid) {
      trackUsage([expandedSuid], 'refresh_focus');
      emitTelemetryBehavior({
        eventType: 'refresh_focus',
        targetSuid: expandedSuid,
      });
    }

    setIsRefreshing(true);
    setErrorMsg(null);

    // 手动刷新时后台非阻塞同步一次最新设备位置（若权限允许）
    void requestUserLocationOnce({ fastRenderBudgetMs: 4000 }).then((freshCoords) => {
      if (freshCoords) {
        coordsRef.current = freshCoords;
        setUserCoords(freshCoords);
      }
    });

    try {
      let targets: string[];
      if (activePage === 'map' || isDesktop) {
        targets = piles.map((p) => p.suid);
      } else {
        const activeSet = new Set<string>(Array.from(visibleSuidsRef.current));
        if (expandedSuid) activeSet.add(expandedSuid);
        nearSuidsRef.current.forEach((s) => activeSet.add(s));
        targets = Array.from(activeSet);
        if (targets.length === 0) {
          targets = visiblePilesSlice.slice(0, LAZY_BATCH_MAX).map((p) => p.suid);
        }
      }

      queriedSuidsRef.current.clear();
      inflightSuidsRef.current.clear();
      setStatuses({});

      const minVisualClearDelay = new Promise<void>((resolve) => {
        window.setTimeout(resolve, 240);
      });

      for (let i = 0; i < targets.length; i += LAZY_BATCH_MAX) {
        const chunk = targets.slice(i, i + LAZY_BATCH_MAX);
        chunk.forEach((s) => queriedSuidsRef.current.add(s));
        const [fresh] = await Promise.all([
          fetchLazyPileStatuses(chunk, {
            force: true,
            trigger: 'manual',
          }),
          i === 0 ? minVisualClearDelay : Promise.resolve(),
        ]);
        setStatuses((prev) => ({ ...prev, ...fresh }));
        recordStatusTimestamp(fresh);
      }
    } catch {
      setErrorMsg('实时状态刷新失败，请稍后重试');
    } finally {
      setIsRefreshing(false);
    }
  };

  const selectedDesktopPile = useMemo(
    () =>
      isDesktop && expandedSuid
        ? orderedPiles.find((p) => p.suid === expandedSuid) || null
        : null,
    [isDesktop, expandedSuid, orderedPiles]
  );

  const handlePinToggleCallback = useCallback(
    (suid: string, pinned: boolean) => {
      void handlePinToggle(suid, pinned);
    },
    [handlePinToggle]
  );

  const currentCampusHistory = searchHistory[campus] || [];
  const showQuickSearchHistory =
    searchFocused && !searchQuery && currentCampusHistory.length > 0;
  const updateTimeText =
    isRefreshing || (lastUpdatedAt === null && isInitialLoading)
      ? '更新中...'
      : lastUpdatedAt !== null
      ? `更新于 ${formatUpdateClock(lastUpdatedAt)}`
      : '等待加载';

  // PC 桌面端列表模式下浮动按钮贴合主容器边缘，避免在超宽显示器上散落于屏幕两端极远处
  const floatingLeftPosStyle: React.CSSProperties =
    isDesktop && activePage === 'home'
      ? { ...FLOATING_BOTTOM_STYLE, left: 'max(16px, calc(50% - 610px))' }
      : FLOATING_BOTTOM_STYLE;

  const floatingRightBottomStyle: React.CSSProperties =
    isDesktop && activePage === 'home'
      ? { ...FLOATING_BOTTOM_STYLE, right: 'max(16px, calc(50% - 610px))' }
      : FLOATING_BOTTOM_STYLE;

  const floatingRightAboveStyle: React.CSSProperties =
    isDesktop && activePage === 'home'
      ? { ...FLOATING_ABOVE_REFRESH_STYLE, right: 'max(16px, calc(50% - 610px))' }
      : FLOATING_ABOVE_REFRESH_STYLE;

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
        onToggleMenu={() => setMenuExpanded((v) => !v)}
        onToggleHelpPage={() => {
          hasManualNavChoiceRef.current = true;
          setMenuExpanded(false);
          flushDeferredPinOrderNow();
          setActivePage((prev) => {
            if (prev === 'help') return lastMainPage;
            setLastMainPage(prev);
            return 'help';
          });
        }}
        onToggleMapPage={() => {
          hasManualNavChoiceRef.current = true;
          setMenuExpanded(false);
          flushDeferredPinOrderNow();
          setActivePage((prev) => {
            const base = prev === 'help' ? lastMainPage : prev;
            const next = base === 'map' ? 'home' : 'map';
            emitTelemetryBehavior({ eventType: 'switch_page', channel: next });
            setLastMainPage(next);
            return next;
          });
        }}
        onGoHome={() => {
          hasManualNavChoiceRef.current = true;
          setMenuExpanded(false);
          flushDeferredPinOrderNow();
          setLastMainPage('home');
          setActivePage('home');
        }}
        onAuthSuccess={(session) => {
          handleAuthSuccess(session);
          setMenuExpanded(false);
        }}
        onLogout={handleLogout}
        onChangeDefaultStartPage={handleChangeDefaultStartPage}
        onChangeDefaultSortMode={handleChangeDefaultSortMode}
        onChangeDefaultCampusMode={handleChangeDefaultCampusMode}
        onUnpinPile={(suid) => void handlePinToggle(suid, true)}
        onMovePinnedPile={(suid, dir) => void handlePinMove(suid, dir)}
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
            <LazyHelpPage onBack={() => setActivePage(lastMainPage)} />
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
              isLoggedIn={Boolean(currentUser)}
              pinnedSet={pinnedSet}
              pinBusy={pinBusy}
              onObserveChange={handleObserveChange}
              onRequireAuthForPin={openAuthMenu}
              onPinToggle={handlePinToggleCallback}
              onInspectPort={handleInspectPort}
              onTrackExpand={(suid) => trackUsage([suid], 'expand')}
              onTrackGroupVisit={handleTrackMapGroupVisit}
              onActiveFocusChange={handleMapActiveFocusChange}
            />
          </Suspense>
        ) : (
          <main className="w-full max-w-[640px] lg:max-w-[1180px] xl:max-w-[1260px] mx-auto px-4 lg:px-8 flex-1 bg-white">
            {/* 正文顶部控制区 */}
            <div className="pt-2.5 lg:pt-4 pb-1.5 flex items-center justify-between gap-3 lg:gap-6 bg-white">
              <div className="flex-1 lg:max-w-[460px] min-w-0">
                <form
                  role="search"
                  autoComplete="off"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (searchQuery.trim()) {
                      commitSearchKeyword(
                        campus,
                        searchQuery.trim(),
                        filteredPiles.slice(0, 4).map((p) => p.suid)
                      );
                    }
                    setSearchFocused(false);
                    searchInputRef.current?.blur();
                  }}
                  className="relative flex items-center h-9 lg:h-10 px-3 rounded-lg border border-black/10 focus-within:border-[#161617]/35 bg-white transition-colors"
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="text-[#8E8E93] shrink-0 mr-2"
                  >
                    <circle cx="11" cy="11" r="8" />
                    <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  </svg>
                  <input
                    ref={searchInputRef}
                    id="cumt-pile-keyword-search"
                    name="cumt_pile_filter_q"
                    type="search"
                    inputMode="search"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-form-type="other"
                    data-1p-ignore="true"
                    data-lpignore="true"
                    value={searchQuery}
                    onFocus={() => setSearchFocused(true)}
                    onBlur={() => window.setTimeout(() => setSearchFocused(false), 160)}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={`搜索${campus === 'nh' ? '南湖' : '文昌'}校区充电桩...`}
                    aria-label="搜索充电桩"
                    className="w-full bg-white text-[16px] sm:text-[13.5px] text-[#161617] placeholder:text-[#8E8E93] focus:outline-none"
                  />
                  {!searchQuery && !searchFocused && (
                    <kbd className="hidden lg:inline-flex items-center justify-center ml-2 px-1.5 h-5 text-[11px] font-mono text-[#8E8E93] bg-black/[0.03] border border-black/[0.08] rounded select-none pointer-events-none">
                      /
                    </kbd>
                  )}
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="清空搜索"
                      onClick={() => setSearchQuery('')}
                      className="ml-1.5 w-5 h-5 flex items-center justify-center text-[#8E8E93] hover:text-[#161617] shrink-0"
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  )}
                </form>
              </div>

              <button
                type="button"
                aria-expanded={legendExpanded}
                aria-label="展开或收起状态图例说明"
                onClick={() => setLegendExpanded((v) => !v)}
                className="shrink-0 flex flex-col lg:flex-row lg:items-center justify-center gap-[3px] lg:gap-4 text-[11px] lg:text-[12px] leading-tight text-[#8E8E93] hover:text-[#161617] active:opacity-70 transition-colors select-none text-left focus:outline-none"
              >
                <span className="inline-flex items-center gap-1.5">
                  <i className="w-[3.5px] h-2.5 rounded-full bg-[#428675] inline-block" />
                  <span>可用</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <i className="w-[3.5px] h-2.5 rounded-full bg-[#007AFF] inline-block" />
                  <span>将满</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <i className="w-[3.5px] h-2.5 rounded-full bg-[#AB372F] inline-block" />
                  <span>占用</span>
                </span>
              </button>
            </div>

            {/* 搜索框聚焦时的当前校区最近 5 条搜索记录快捷条（平滑展开/收起与胶囊错位渐入动效） */}
            <div
              aria-hidden={!showQuickSearchHistory}
              className={`grid transition-[grid-template-rows,opacity] duration-[260ms] ease-[cubic-bezier(0.32,0.72,0,1)] bg-white ${
                showQuickSearchHistory ? '' : 'pointer-events-none'
              }`}
              style={{
                gridTemplateRows: showQuickSearchHistory ? '1fr' : '0fr',
                opacity: showQuickSearchHistory ? 1 : 0,
              }}
            >
              <div className="overflow-hidden">
                <div
                  className={`pb-2 pt-0.5 flex flex-wrap items-center gap-1.5 bg-white transition-transform duration-[260ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
                    showQuickSearchHistory ? 'translate-y-0' : '-translate-y-1.5'
                  }`}
                >
                  {currentCampusHistory.map((kw, idx) => (
                    <span
                      key={kw}
                      style={{
                        transitionDelay: showQuickSearchHistory ? `${idx * 22}ms` : '0ms',
                      }}
                      className={`inline-flex items-center rounded-md border border-black/[0.08] bg-white text-[12px] text-[#3A3A3C] transition-[opacity,transform] duration-[240ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
                        showQuickSearchHistory
                          ? 'opacity-100 translate-y-0 scale-100'
                          : 'opacity-0 -translate-y-1 scale-95'
                      }`}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          setSearchQuery(kw);
                          setSearchFocused(false);
                          searchInputRef.current?.blur();
                          e.currentTarget.blur();
                        }}
                        className="pl-2 pr-1 py-0.5 hover:text-[#161617]"
                      >
                        {kw}
                      </button>
                      <button
                        type="button"
                        aria-label={`删除搜索记录 ${kw}`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleDeleteSearchKeyword(campus, kw)}
                        className="px-1.5 py-0.5 text-[#8E8E93] hover:text-[#161617]"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* 搜索框下：左对齐排序选项（PC 端附带快捷校区切换标签） + 右对齐数据更新时间 */}
            <div className="pb-2.5 lg:pb-3 pt-0.5 flex items-center justify-between gap-2 bg-white select-none">
              <div className="flex items-center gap-3.5 lg:gap-4 text-[12px] lg:text-[12.5px]">
                <button
                  type="button"
                  onClick={triggerCampusSwitch}
                  title="点击切换校区"
                  className="hidden lg:inline-flex items-center gap-1 pr-3 border-r border-black/[0.08] text-[#161617] hover:text-[#428675] font-medium transition-colors"
                >
                  <span>{campus === 'nh' ? '南湖校区' : '文昌校区'}</span>
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="17 2 21 6 17 10" />
                    <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
                    <polyline points="7 22 3 18 7 14" />
                    <path d="M21 13v1a4 4 0 0 1-4 4H3" />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={() => void handleSelectSort('distance')}
                  className={`relative py-0.5 transition-colors focus:outline-none ${
                    sortBy === 'distance'
                      ? 'text-[#161617] font-medium'
                      : 'text-[#8E8E93] hover:text-[#161617]'
                  }`}
                >
                  {isLocatingSort ? '定位中...' : '按距离'}
                  {sortBy === 'distance' && (
                    <span className="absolute left-0 right-0 -bottom-0.5 h-[1.5px] rounded-full bg-[#428675]" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSelectSort('alphabetical')}
                  className={`relative py-0.5 transition-colors focus:outline-none ${
                    sortBy === 'alphabetical'
                      ? 'text-[#161617] font-medium'
                      : 'text-[#8E8E93] hover:text-[#161617]'
                  }`}
                >
                  按字母
                  {sortBy === 'alphabetical' && (
                    <span className="absolute left-0 right-0 -bottom-0.5 h-[1.5px] rounded-full bg-[#428675]" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSelectSort('frequency')}
                  className={`relative py-0.5 transition-colors focus:outline-none ${
                    sortBy === 'frequency'
                      ? 'text-[#161617] font-medium'
                      : 'text-[#8E8E93] hover:text-[#161617]'
                  }`}
                >
                  按频率
                  {sortBy === 'frequency' && (
                    <span className="absolute left-0 right-0 -bottom-0.5 h-[1.5px] rounded-full bg-[#428675]" />
                  )}
                </button>
                {sortBy === 'frequency' && (
                  <button
                    type="button"
                    disabled={clearingFreq}
                    onClick={() => void handleClearFrequencyRecords()}
                    className="py-0.5 text-[#8E8E93] hover:text-[#161617] active:text-[#161617] transition-colors focus:outline-none disabled:opacity-50"
                  >
                    {freqClearedFlash ? '已清空' : '清空频率记录'}
                  </button>
                )}
                {sortNotice && <span className="text-[11px] text-[#AB372F]">{sortNotice}</span>}
              </div>

              <div className="text-[11.5px] lg:text-[12px] text-[#8E8E93] tabular-nums text-right shrink-0">
                {updateTimeText}
              </div>
            </div>

            {/* 点击右侧三态图例展开的状态详细说明 */}
            <div
              aria-hidden={!legendExpanded}
              className={`grid transition-[grid-template-rows,opacity] duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)] bg-white ${
                legendExpanded ? '' : 'pointer-events-none'
              }`}
              style={{
                gridTemplateRows: legendExpanded ? '1fr' : '0fr',
                opacity: legendExpanded ? 1 : 0,
              }}
            >
              <div className="overflow-hidden">
                <div className="pb-3 pt-1 space-y-1.5 text-[12px] leading-relaxed text-[#6E6E73] border-t border-black/[0.05]">
                  <div className="flex items-baseline gap-2">
                    <span className="shrink-0 font-medium text-[#428675]">可用</span>
                    <span>充电端口在线且空闲，可直接扫码开始充电</span>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="shrink-0 font-medium text-[#007AFF]">将满</span>
                    <span>充电端口可能进入涓流浮充阶段，请结合实际情况判断是否可拔下使用</span>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="shrink-0 font-medium text-[#AB372F]">占用</span>
                    <span>充电端口正在正常供电，勿拔</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="pile-divider" />

            {errorMsg && (
              <div className="py-6 text-center text-sm text-[#AB372F] bg-white">{errorMsg}</div>
            )}

            {/* 主工作区：移动端保持单列极简手风琴，PC 桌面端升级为纯白平铺双栏（左列表 + 右粘性详情/概览分栏） */}
            <div className="lg:grid lg:grid-cols-12 lg:gap-10 lg:pt-2">
              <div className="lg:col-span-7 min-w-0">
                {isInitialLoading && piles.length === 0 ? (
                  <div className="bg-white">
                    {Array.from({ length: 9 }, (_, i) => (
                      <React.Fragment key={i}>
                        <div className="py-4 animate-pulse bg-white">
                          <div className="h-4 w-32 bg-black/[0.06] rounded" />
                          <div className="mt-3.5 flex justify-between px-1">
                            {Array.from({ length: 12 }, (__, j) => (
                              <span
                                key={j}
                                className="w-[6px] sm:w-[6.5px] lg:w-[7.5px] h-[20px] rounded-full bg-[#E5E5EA]"
                              />
                            ))}
                          </div>
                        </div>
                        <div className="pile-divider" />
                      </React.Fragment>
                    ))}
                  </div>
                ) : visiblePilesSlice.length === 0 ? (
                  <div className="py-12 text-center text-[13px] text-[#8E8E93] bg-white">
                    未找到匹配的充电桩
                  </div>
                ) : (
                  <div className="bg-white">
                    {visiblePilesSlice.map((pile, idx) => (
                      <React.Fragment key={pile.suid}>
                        <PileRow
                          pile={pile}
                          status={statuses[pile.suid]}
                          expanded={expandedSuid === pile.suid}
                          desktopSplitMode={isDesktop}
                          desktopSelected={isDesktop && expandedSuid === pile.suid}
                          isLoggedIn={Boolean(currentUser)}
                          isPinned={pinnedSet.has(pile.suid)}
                          pinBusy={pinBusy}
                          onToggleExpand={handleToggleExpand}
                          onObserveChange={handleObserveChange}
                          onRequireAuthForPin={openAuthMenu}
                          onPinToggle={handlePinToggleCallback}
                          onInspectPort={handleInspectPort}
                        />
                        {idx < visiblePilesSlice.length - 1 && <div className="pile-divider" />}
                      </React.Fragment>
                    ))}

                    {!normalizedQuery && effectiveRenderLimit < filteredPiles.length && (
                      <div ref={bottomSentinelRef} className="py-5 text-center bg-white">
                        <button
                          type="button"
                          onClick={() =>
                            setRenderedCount((prev) =>
                              Math.min(filteredPiles.length, prev + RENDER_STEP)
                            )
                          }
                          className="px-4 py-1.5 text-xs text-[#8E8E93] hover:text-[#161617] active:text-[#161617] transition-colors focus:outline-none"
                        >
                          继续下滑加载更多（{effectiveRenderLimit}/{filteredPiles.length}）
                        </button>
                      </div>
                    )}

                    {!isDesktop &&
                      expandedSuid !== null &&
                      visiblePilesSlice.slice(-2).some((p) => p.suid === expandedSuid) && (
                        <div className="h-[22dvh]" aria-hidden="true" />
                      )}
                  </div>
                )}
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
                      isLoggedIn={Boolean(currentUser)}
                      isPinned={selectedDesktopPile ? pinnedSet.has(selectedDesktopPile.suid) : false}
                      pinBusy={pinBusy}
                      onSelectPile={handleSelectPileFromDesktopOverview}
                      onCloseSelection={() => setExpandedSuid(null)}
                      onOpenMapMode={() => {
                        hasManualNavChoiceRef.current = true;
                        flushDeferredPinOrderNow();
                        setActivePage('map');
                      }}
                      onRequireAuthForPin={openAuthMenu}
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
        <>
          <button
            type="button"
            onClick={handleSwitchCampus}
            aria-label={campus === 'nh' ? '切换至文昌校区' : '切换至南湖校区'}
            title={
              campus === 'nh'
                ? '当前南湖校区，点击切换至文昌校区'
                : '当前文昌校区，点击切换至南湖校区'
            }
            style={floatingLeftPosStyle}
            className="floating-glass-btn fixed left-4 z-30 w-9 h-9 rounded-[10px] flex items-center justify-center shadow-sm select-none focus:outline-none"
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
              className={`transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
                switchSpinToggle ? 'rotate-180' : 'rotate-0'
              }`}
            >
              <polyline points="17 2 21 6 17 10" />
              <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
              <polyline points="7 22 3 18 7 14" />
              <path d="M21 13v1a4 4 0 0 1-4 4H3" />
            </svg>
          </button>

          {activePage === 'home' && (
            <button
              type="button"
              onClick={handleScrollToTop}
              aria-label="返回顶部"
              title="返回页面顶部"
              style={floatingRightAboveStyle}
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
            onClick={(e) => void handleManualRefresh(e)}
            aria-busy={isRefreshing}
            aria-label="刷新充电桩实时状态"
            title="刷新实时充电状态"
            style={floatingRightBottomStyle}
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
      )}
    </div>
  );
};
