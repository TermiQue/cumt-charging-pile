import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiRequestError,
  fetchCurrentSession,
  fetchLazyPileStatuses,
  fetchPileNodes,
  getStoredAuthToken,
  movePinnedChargingPile,
  pinChargingPile,
  requestUserLocationOnce,
  setStoredAuthToken,
  unpinChargingPile,
  UserCoordinates,
} from './api';
import { MapPagePlaceholder } from './components/MapPagePlaceholder';
import { PileRow } from './components/PileRow';
import { TopNav } from './components/TopNav';
import { AuthSessionResponse, AuthUser, CampusCode, ChargingPileItem, PileLiveStatus } from './types';

const INITIAL_RENDER_SLICE = 16;
const RENDER_STEP = 16;
const LAZY_BATCH_MAX = 14;
const HEARTBEAT_INTERVAL_MS = 20000;
const TOP_NAV_HEIGHT_PX = 48;

type SortMode = 'distance' | 'alphabetical';

const FLOATING_BOTTOM_STYLE: React.CSSProperties = {
  bottom: 'max(20px, env(safe-area-inset-bottom))',
};

const FLOATING_ABOVE_REFRESH_STYLE: React.CSSProperties = {
  bottom: 'calc(max(20px, env(safe-area-inset-bottom)) + 46px)',
};

function formatUpdateClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function solveAppleBezier(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  let lo = 0;
  let hi = 1;
  let u = t;
  for (let i = 0; i < 12; i++) {
    u = (lo + hi) * 0.5;
    const inv = 1 - u;
    const x = 0.96 * u * inv * inv + u * u * u;
    if (x < t) lo = u;
    else hi = u;
  }
  const inv = 1 - u;
  return 2.16 * u * inv * inv + 3 * u * u * inv + u * u * u;
}

export const App: React.FC = () => {
  const [activePage, setActivePage] = useState<'home' | 'map'>('home');
  const [menuExpanded, setMenuExpanded] = useState(false);

  // 登录账号与置顶状态
  const [authToken, setAuthToken] = useState<string | null>(() => getStoredAuthToken());
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [pinnedSuids, setPinnedSuids] = useState<string[]>([]);
  const [pinBusy, setPinBusy] = useState(false);

  const [campus, setCampus] = useState<CampusCode>('nh');
  const [sortBy, setSortBy] = useState<SortMode>('alphabetical');
  const [piles, setPiles] = useState<ChargingPileItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [renderedCount, setRenderedCount] = useState(INITIAL_RENDER_SLICE);
  const [statuses, setStatuses] = useState<Record<string, PileLiveStatus>>({});
  const [expandedSuid, setExpandedSuid] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);

  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLocatingSort, setIsLocatingSort] = useState(false);
  const [sortNotice, setSortNotice] = useState<string | null>(null);
  const [switchSpinToggle, setSwitchSpinToggle] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const coordsRef = useRef<UserCoordinates | null>(null);
  const campusRef = useRef<CampusCode>('nh');
  const hasManualCampusChoiceRef = useRef(false);
  const manualSortChoiceRef = useRef<SortMode | null>(null);
  const sortNoticeTimerRef = useRef<number | null>(null);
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
      if (sortNoticeTimerRef.current !== null) {
        window.clearTimeout(sortNoticeTimerRef.current);
      }
    };
  }, []);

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
      const ease = solveAppleBezier(progress);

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

  // 合并执行懒加载状态请求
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

  // 页面启动时恢复本地登录态与置顶列表
  useEffect(() => {
    const token = getStoredAuthToken();
    if (!token) return;
    void fetchCurrentSession(token)
      .then((res) => {
        setAuthToken(token);
        setCurrentUser(res.user);
        setPinnedSuids(res.pinnedSuids);
        scheduleLazyFlush();
      })
      .catch(() => {
        setStoredAuthToken(null);
        setAuthToken(null);
        setCurrentUser(null);
        setPinnedSuids([]);
      });
  }, [scheduleLazyFlush]);

  const handleAuthSuccess = useCallback(
    (session: AuthSessionResponse) => {
      setStoredAuthToken(session.token);
      setAuthToken(session.token);
      setCurrentUser(session.user);
      setPinnedSuids(session.pinnedSuids);
      setMenuExpanded(false);
      scheduleLazyFlush();
    },
    [scheduleLazyFlush]
  );

  const handleLogout = useCallback(() => {
    setStoredAuthToken(null);
    setAuthToken(null);
    setCurrentUser(null);
    setPinnedSuids([]);
  }, []);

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

  // 首次进入或切换校区的列表加载流程
  const loadCampusFlow = useCallback(
    async (opts: { targetCampus: CampusCode | 'auto'; acquireLocation: boolean }) => {
      setIsInitialLoading(true);
      setErrorMsg(null);
      setLastUpdatedAt(null);

      try {
        let coords = coordsRef.current;
        if (opts.acquireLocation) {
          coords = await requestUserLocationOnce({
            onLateUpdate: (lateCoords) => {
              coordsRef.current = lateCoords;
              const desiredCampus: CampusCode | 'auto' = hasManualCampusChoiceRef.current
                ? campusRef.current
                : 'auto';
              void fetchPileNodes(desiredCampus, lateCoords)
                .then((lateResp) => {
                  campusRef.current = lateResp.campus;
                  setCampus(lateResp.campus);
                  setPiles(lateResp.piles);
                  if (manualSortChoiceRef.current !== 'alphabetical') {
                    setSortBy(lateResp.sortBy);
                  }
                  setRenderedCount(INITIAL_RENDER_SLICE);
                  scheduleLazyFlush();
                })
                .catch(() => {});
            },
          });
          if (coords) {
            coordsRef.current = coords;
          }
        }

        const resp = await fetchPileNodes(opts.targetCampus, coords);
        campusRef.current = resp.campus;
        setCampus(resp.campus);
        setPiles(resp.piles);
        if (manualSortChoiceRef.current === 'alphabetical') {
          setSortBy('alphabetical');
        } else {
          setSortBy(resp.sortBy);
        }
        setRenderedCount(INITIAL_RENDER_SLICE);
        queriedSuidsRef.current.clear();
        setStatuses({});
      } catch {
        setErrorMsg('充电桩列表加载失败，请点击右下角刷新重试');
      } finally {
        setIsInitialLoading(false);
      }
    },
    [scheduleLazyFlush]
  );

  useEffect(() => {
    void loadCampusFlow({ targetCampus: 'auto', acquireLocation: true });
  }, [loadCampusFlow]);

  // 搜索框下排序切换：按距离 / 按字母
  const handleSelectSort = async (mode: SortMode) => {
    if (isLocatingSort) return;

    if (mode === 'alphabetical') {
      manualSortChoiceRef.current = 'alphabetical';
      if (sortBy !== 'alphabetical') {
        setSortBy('alphabetical');
        setExpandedSuid(null);
        setRenderedCount(INITIAL_RENDER_SLICE);
        scheduleLazyFlush();
      }
      return;
    }

    manualSortChoiceRef.current = 'distance';
    if (coordsRef.current) {
      if (sortBy !== 'distance') {
        setSortBy('distance');
        setExpandedSuid(null);
        setRenderedCount(INITIAL_RENDER_SLICE);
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
      const resp = await fetchPileNodes(campusRef.current, freshCoords);
      setPiles(resp.piles);
      setSortBy('distance');
      setExpandedSuid(null);
      setRenderedCount(INITIAL_RENDER_SLICE);
      scheduleLazyFlush();
    } catch {
      flashSortNotice('定位排序请求失败');
    } finally {
      setIsLocatingSort(false);
    }
  };

  // 合并置顶顺序与基础排序（置顶充电桩按用户自定义顺序固定在最前，其余按距离或字母排序）
  const orderedPiles = useMemo(() => {
    const base =
      sortBy === 'alphabetical'
        ? piles.slice().sort((a, b) => (a.alphaRank ?? 0) - (b.alphaRank ?? 0))
        : piles;

    if (pinnedSuids.length === 0) return base;

    const pinRankMap = new Map<string, number>();
    pinnedSuids.forEach((s, idx) => pinRankMap.set(s, idx));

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
  }, [piles, sortBy, pinnedSuids]);

  // 当前校区的置顶充电桩列表（用于计算同校区第几位及顶部菜单展示）
  const currentCampusPinnedPiles = useMemo(() => {
    if (pinnedSuids.length === 0) return [];
    const pileBySuid = new Map<string, ChargingPileItem>();
    piles.forEach((p) => pileBySuid.set(p.suid, p));
    const list: ChargingPileItem[] = [];
    for (const s of pinnedSuids) {
      const found = pileBySuid.get(s);
      if (found) list.push(found);
    }
    return list;
  }, [piles, pinnedSuids]);

  const campusPinIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    currentCampusPinnedPiles.forEach((p, idx) => map.set(p.suid, idx));
    return map;
  }, [currentCampusPinnedPiles]);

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

  // 确保所有置顶桩即使在首屏切片内也能始终被包含渲染
  const effectiveRenderLimit = Math.max(renderedCount, currentCampusPinnedPiles.length + 4);
  const visiblePilesSlice = useMemo(() => {
    if (normalizedQuery) return filteredPiles;
    return filteredPiles.slice(0, effectiveRenderLimit);
  }, [filteredPiles, normalizedQuery, effectiveRenderLimit]);

  // 前端节点按顺序懒显示
  useEffect(() => {
    if (normalizedQuery) return;
    const sentinel = bottomSentinelRef.current;
    if (!sentinel || effectiveRenderLimit >= filteredPiles.length) return;

    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setRenderedCount((prev) => Math.min(filteredPiles.length, prev + RENDER_STEP));
        }
      },
      { rootMargin: '360px 0px' }
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [normalizedQuery, effectiveRenderLimit, filteredPiles.length]);

  // 持续访问页面时维护心跳间隔刷新
  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (document.visibilityState !== 'visible' || activePage !== 'home' || menuExpanded) {
        return;
      }
      const combined = new Set<string>(Array.from(visibleSuidsRef.current));
      if (expandedSuid) combined.add(expandedSuid);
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
        // 心跳静默容错
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [activePage, menuExpanded, expandedSuid, recordStatusTimestamp]);

  const handleToggleExpand = useCallback(
    (suid: string) => {
      const rowEl = document.querySelector<HTMLElement>(`[data-suid="${CSS.escape(suid)}"]`);
      const initialTop = rowEl ? rowEl.getBoundingClientRect().top : null;

      setExpandedSuid((prev) => {
        const willOpen = prev !== suid;
        if (willOpen && rowEl && initialTop !== null) {
          smoothScrollRowToTop(rowEl, initialTop);
        } else {
          scrollAnimCleanupRef.current?.();
        }
        return willOpen ? suid : null;
      });

      if (!queriedSuidsRef.current.has(suid) && !inflightSuidsRef.current.has(suid)) {
        nearSuidsRef.current.add(suid);
        scheduleLazyFlush();
      }
    },
    [scheduleLazyFlush, smoothScrollRowToTop]
  );

  // 置顶 / 取消置顶操作
  const handlePinToggle = useCallback(
    async (suid: string, currentlyPinned: boolean) => {
      if (!authToken || !currentUser) {
        setMenuExpanded(true);
        return;
      }
      if (pinBusy) return;

      setPinBusy(true);
      try {
        const nextPinned = currentlyPinned
          ? await unpinChargingPile(authToken, suid)
          : await pinChargingPile(authToken, suid);
        setPinnedSuids(nextPinned);
        scheduleLazyFlush();

        // 若该桩当前处于展开状态，平滑跟随其新位置吸顶，保持视觉焦点不丢失
        if (expandedSuid === suid && !menuExpanded) {
          window.requestAnimationFrame(() => {
            const rowEl = document.querySelector<HTMLElement>(`[data-suid="${CSS.escape(suid)}"]`);
            if (rowEl) {
              smoothScrollRowToTop(rowEl, rowEl.getBoundingClientRect().top);
            }
          });
        }
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) {
          handleLogout();
          setMenuExpanded(true);
        } else {
          flashSortNotice(err instanceof Error ? err.message : '置顶操作失败');
        }
      } finally {
        setPinBusy(false);
      }
    },
    [
      authToken,
      currentUser,
      pinBusy,
      expandedSuid,
      menuExpanded,
      scheduleLazyFlush,
      smoothScrollRowToTop,
      handleLogout,
      flashSortNotice,
    ]
  );

  // 置顶上下移动操作
  const handlePinMove = useCallback(
    async (suid: string, direction: 'up' | 'down') => {
      if (!authToken || !currentUser) {
        setMenuExpanded(true);
        return;
      }
      if (pinBusy) return;

      setPinBusy(true);
      try {
        const nextPinned = await movePinnedChargingPile(authToken, suid, direction);
        setPinnedSuids(nextPinned);
        scheduleLazyFlush();

        if (expandedSuid === suid && !menuExpanded) {
          window.requestAnimationFrame(() => {
            const rowEl = document.querySelector<HTMLElement>(`[data-suid="${CSS.escape(suid)}"]`);
            if (rowEl) {
              smoothScrollRowToTop(rowEl, rowEl.getBoundingClientRect().top);
            }
          });
        }
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) {
          handleLogout();
          setMenuExpanded(true);
        } else {
          flashSortNotice(err instanceof Error ? err.message : '调整顺序失败');
        }
      } finally {
        setPinBusy(false);
      }
    },
    [
      authToken,
      currentUser,
      pinBusy,
      expandedSuid,
      menuExpanded,
      scheduleLazyFlush,
      smoothScrollRowToTop,
      handleLogout,
      flashSortNotice,
    ]
  );

  // 右下角（刷新上方）：返回顶部按钮
  const handleScrollToTop = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    scrollAnimCleanupRef.current?.();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // 左下角校区切换
  const handleSwitchCampus = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    const nextCampus: CampusCode = campus === 'nh' ? 'wc' : 'nh';
    hasManualCampusChoiceRef.current = true;
    campusRef.current = nextCampus;
    setSwitchSpinToggle((v) => !v);
    setSearchQuery('');
    setExpandedSuid(null);
    scrollAnimCleanupRef.current?.();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    void loadCampusFlow({ targetCampus: nextCampus, acquireLocation: false });
  };

  // 右下角手动刷新
  const handleManualRefresh = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    if (isRefreshing || isInitialLoading) return;

    if (piles.length === 0) {
      await loadCampusFlow({ targetCampus: campusRef.current, acquireLocation: false });
      return;
    }

    setIsRefreshing(true);
    setErrorMsg(null);

    try {
      const activeSet = new Set<string>(Array.from(visibleSuidsRef.current));
      if (expandedSuid) activeSet.add(expandedSuid);
      nearSuidsRef.current.forEach((s) => activeSet.add(s));

      let targets = Array.from(activeSet);
      if (targets.length === 0) {
        targets = visiblePilesSlice.slice(0, LAZY_BATCH_MAX).map((p) => p.suid);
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

  return (
    <div className="min-h-dvh bg-white text-[#161617]">
      <TopNav
        activePage={activePage}
        menuExpanded={menuExpanded}
        currentUser={currentUser}
        currentCampusPinnedPiles={currentCampusPinnedPiles}
        totalPinnedCount={pinnedSuids.length}
        pinBusy={pinBusy}
        onToggleMenu={() => setMenuExpanded((v) => !v)}
        onToggleMapPage={() => {
          setMenuExpanded(false);
          setActivePage((p) => (p === 'map' ? 'home' : 'map'));
        }}
        onGoHome={() => {
          setMenuExpanded(false);
          setActivePage('home');
        }}
        onAuthSuccess={handleAuthSuccess}
        onLogout={handleLogout}
        onUnpinPile={(suid) => void handlePinToggle(suid, true)}
        onMovePinnedPile={(suid, dir) => void handlePinMove(suid, dir)}
      />

      {/* 顶部 48px 导航占位、主体内容与页面底部署名 */}
      <div className="pt-12 min-h-dvh flex flex-col bg-white">
        {(isInitialLoading || isRefreshing) && (
          <div className="fixed top-12 left-0 right-0 h-[2px] bg-white overflow-hidden z-40">
            <div className="h-full w-1/2 bg-[#428675] entry-loader-bar" />
          </div>
        )}

        {activePage === 'map' ? (
          <MapPagePlaceholder onBackHome={() => setActivePage('home')} />
        ) : (
          <main className="w-full max-w-[640px] mx-auto px-4 flex-1 bg-white">
            {/* 正文顶部第一层：左侧搜索框 + 右侧纵向三态图例（可用 / 将满 / 占用） */}
            <div className="pt-2.5 pb-1.5 flex items-center justify-between gap-3 bg-white">
              <div className="flex-1 min-w-0">
                <div className="relative flex items-center h-9 px-3 rounded-lg border border-black/10 focus-within:border-[#161617]/35 bg-white transition-colors">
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
                    type="text"
                    inputMode="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={`搜索${campus === 'nh' ? '南湖' : '文昌'}校区充电桩...`}
                    aria-label="搜索充电桩"
                    className="w-full bg-white text-[16px] sm:text-[13.5px] text-[#161617] placeholder:text-[#8E8E93] focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="清空搜索"
                      onClick={() => setSearchQuery('')}
                      className="ml-1.5 w-5 h-5 flex items-center justify-center text-[#8E8E93] hover:text-[#161617] shrink-0"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>

              <div className="shrink-0 flex flex-col justify-center gap-[3px] text-[11px] leading-tight text-[#8E8E93] select-none">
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
              </div>
            </div>

            {/* 正文顶部第二层（搜索框下）：左对齐排序选项 + 右对齐数据更新时间 */}
            <div className="pb-2.5 pt-0.5 flex items-center justify-between gap-2 bg-white select-none">
              <div className="flex items-center gap-3.5 text-[12px]">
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
                {sortNotice && (
                  <span className="text-[11px] text-[#AB372F]">{sortNotice}</span>
                )}
              </div>

              <div className="text-[11.5px] text-[#8E8E93] tabular-nums text-right shrink-0">
                {isRefreshing || (lastUpdatedAt === null && isInitialLoading)
                  ? '更新中...'
                  : lastUpdatedAt !== null
                  ? `更新于 ${formatUpdateClock(lastUpdatedAt)}`
                  : '等待加载'}
              </div>
            </div>
            <div className="pile-divider" />

            {errorMsg && (
              <div className="py-6 text-center text-sm text-[#AB372F] bg-white">{errorMsg}</div>
            )}

            {/* 初次进入骨架动画 */}
            {isInitialLoading && piles.length === 0 ? (
              <div className="bg-white">
                {Array.from({ length: 9 }, (_, i) => (
                  <React.Fragment key={i}>
                    <div className="py-4 animate-pulse bg-white">
                      <div className="h-4 w-32 bg-black/[0.06] rounded" />
                      <div className="mt-3.5 flex justify-between px-1">
                        {Array.from({ length: 12 }, (__, j) => (
                          <span key={j} className="w-[6px] sm:w-[6.5px] h-[20px] rounded-full bg-[#E5E5EA]" />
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
                {visiblePilesSlice.map((pile, idx) => {
                  const pinIdx = campusPinIndexMap.get(pile.suid) ?? -1;
                  return (
                    <React.Fragment key={pile.suid}>
                      <PileRow
                        pile={pile}
                        status={statuses[pile.suid]}
                        expanded={expandedSuid === pile.suid}
                        isLoggedIn={Boolean(currentUser)}
                        isPinned={pinIdx >= 0}
                        pinIndexInCampus={pinIdx}
                        totalPinnedInCampus={currentCampusPinnedPiles.length}
                        pinBusy={pinBusy}
                        onToggleExpand={handleToggleExpand}
                        onObserveChange={handleObserveChange}
                        onRequireAuthForPin={() => setMenuExpanded(true)}
                        onPinToggle={(suid, pinned) => void handlePinToggle(suid, pinned)}
                        onPinMove={(suid, dir) => void handlePinMove(suid, dir)}
                      />
                      {idx < visiblePilesSlice.length - 1 && <div className="pile-divider" />}
                    </React.Fragment>
                  );
                })}

                {/* 滚动懒渲染哨兵节点 */}
                {!normalizedQuery && effectiveRenderLimit < filteredPiles.length && (
                  <div ref={bottomSentinelRef} className="py-6 text-center text-xs text-[#8E8E93] bg-white">
                    继续下滑加载更多（{effectiveRenderLimit}/{filteredPiles.length}）
                  </div>
                )}

                {expandedSuid !== null &&
                  visiblePilesSlice.slice(-2).some((p) => p.suid === expandedSuid) && (
                    <div className="h-[22dvh]" aria-hidden="true" />
                  )}
              </div>
            )}
          </main>
        )}

        {/* 页面底部居中署名 */}
        <footer
          style={{ paddingBottom: 'max(26px, calc(env(safe-area-inset-bottom, 0px) + 18px))' }}
          className="w-full max-w-[640px] mx-auto px-4 mt-auto pt-8 bg-white text-center select-none"
        >
          <div className="pile-divider mb-5" />
          <p className="text-[12px] text-[#8E8E93] tracking-wide">由 TermiQue 开发</p>
        </footer>
      </div>

      {/* 左下角：切换图标按钮；右下角：上方返回顶部按钮 + 下方刷新按钮 */}
      {activePage === 'home' && !menuExpanded && (
        <>
          <button
            type="button"
            onClick={handleSwitchCampus}
            aria-label={campus === 'nh' ? '切换至文昌校区' : '切换至南湖校区'}
            title={campus === 'nh' ? '当前南湖校区，点击切换至文昌校区' : '当前文昌校区，点击切换至南湖校区'}
            style={FLOATING_BOTTOM_STYLE}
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

          <button
            type="button"
            onClick={handleScrollToTop}
            aria-label="返回顶部"
            title="返回页面顶部"
            style={FLOATING_ABOVE_REFRESH_STYLE}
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

          <button
            type="button"
            onClick={(e) => void handleManualRefresh(e)}
            aria-busy={isRefreshing}
            aria-label="刷新充电桩实时状态"
            title="刷新实时充电状态"
            style={FLOATING_BOTTOM_STYLE}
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
