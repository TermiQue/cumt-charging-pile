import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addRemoteSearchHistory,
  ApiRequestError,
  clearFrequencyRecordsOnlyApi,
  clearSearchHistoryOnlyApi,
  fetchCurrentSession,
  fetchLazyPileStatuses,
  fetchPileNodes,
  getLocalSearchHistory,
  getStoredAuthToken,
  getStoredDefaultStartPage,
  movePinnedChargingPile,
  pinChargingPile,
  removeRemoteSearchHistory,
  reportPileUsage,
  requestUserLocationOnce,
  saveLocalSearchHistory,
  setStoredAuthToken,
  setStoredDefaultStartPage,
  unpinChargingPile,
  updateUserPreferencesApi,
  UserCoordinates,
} from './api';
import { CampusMapMode } from './components/CampusMapMode';
import { PileRow } from './components/PileRow';
import { TopNav } from './components/TopNav';
import miniMapData from './data/campusMiniMap.json';
import {
  AuthSessionResponse,
  AuthUser,
  CampusCode,
  CampusSearchHistory,
  ChargingPileItem,
  PileLiveStatus,
  PinnedPileSummary,
  StartPageMode,
  UsageActionType,
} from './types';

const INITIAL_RENDER_SLICE = 16;
const RENDER_STEP = 16;
const LAZY_BATCH_MAX = 14;
const HEARTBEAT_INTERVAL_MS = 20000;
const TOP_NAV_HEIGHT_PX = 48;
const MAX_SEARCH_HISTORY = 5;

type SortMode = 'distance' | 'alphabetical' | 'frequency';

const FLOATING_BOTTOM_STYLE: React.CSSProperties = {
  bottom: 'max(20px, env(safe-area-inset-bottom))',
};

const FLOATING_ABOVE_REFRESH_STYLE: React.CSSProperties = {
  bottom: 'calc(max(20px, env(safe-area-inset-bottom)) + 46px)',
};

// 全校 107 台充电桩静态元数据映射（用于菜单内跨校区置顶名称解析）
const GLOBAL_PILE_META = (() => {
  const map = new Map<string, { name: string; campusCode: CampusCode }>();
  for (const [suid, name] of miniMapData.nh.piles as Array<[string, string, number, number]>) {
    map.set(suid, { name, campusCode: 'nh' });
  }
  for (const [suid, name] of miniMapData.wc.piles as Array<[string, string, number, number]>) {
    map.set(suid, { name, campusCode: 'wc' });
  }
  return map;
})();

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

function mergeCampusHistoryLists(primary: string[], secondary: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...primary, ...secondary]) {
    const clean = item.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
      if (out.length >= MAX_SEARCH_HISTORY) break;
    }
  }
  return out;
}

export const App: React.FC = () => {
  const [defaultStartPage, setDefaultStartPage] = useState<StartPageMode>(() =>
    getStoredDefaultStartPage()
  );
  const [activePage, setActivePage] = useState<'home' | 'map'>(() =>
    getStoredDefaultStartPage()
  );
  const [menuExpanded, setMenuExpanded] = useState(false);
  const [legendExpanded, setLegendExpanded] = useState(false);

  const [authToken, setAuthToken] = useState<string | null>(() => getStoredAuthToken());
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [pinnedSuids, setPinnedSuids] = useState<string[]>([]);
  // 用于列表排序的置顶序列：在展开某桩详细信息期间取消置顶时不立即改变序列，关闭详细信息后再同步改变
  const [sortPinnedSuids, setSortPinnedSuids] = useState<string[]>([]);
  const [searchHistory, setSearchHistory] = useState<CampusSearchHistory>(() =>
    getLocalSearchHistory()
  );
  const [frequencyScores, setFrequencyScores] = useState<Record<string, number>>({});
  // 频率排序快照：在切入“按频率”或切校区时锁定排序快照，避免点击展开某桩瞬间该桩跳位打断阅读
  const [freqSortSnapshot, setFreqSortSnapshot] = useState<Record<string, number>>({});
  const [pinBusy, setPinBusy] = useState(false);
  const [clearingFreq, setClearingFreq] = useState(false);
  const [freqClearedFlash, setFreqClearedFlash] = useState(false);

  const [campus, setCampus] = useState<CampusCode>('nh');
  const [sortBy, setSortBy] = useState<SortMode>('alphabetical');
  const [piles, setPiles] = useState<ChargingPileItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [renderedCount, setRenderedCount] = useState(INITIAL_RENDER_SLICE);
  const [statuses, setStatuses] = useState<Record<string, PileLiveStatus>>({});
  const [expandedSuid, setExpandedSuid] = useState<string | null>(null);
  const [mapExpandedSuid, setMapExpandedSuid] = useState<string | null>(null);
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
  const hasManualNavChoiceRef = useRef(false);
  const manualSortChoiceRef = useRef<SortMode | null>(null);
  const sortNoticeTimerRef = useRef<number | null>(null);
  const searchCommitTimerRef = useRef<number | null>(null);
  const deferredPinSyncTimerRef = useRef<number | null>(null);
  const lastInspectReportMapRef = useRef<Map<string, number>>(new Map());
  const lastMapGroupReportRef = useRef<Map<string, number>>(new Map());
  const mapFocusSuidsRef = useRef<string[]>([]);
  const frequencyScoresRef = useRef<Record<string, number>>({});
  const pinnedSuidsRef = useRef<string[]>([]);
  pinnedSuidsRef.current = pinnedSuids;

  const activeExpandedSuid = activePage === 'map' ? mapExpandedSuid : expandedSuid;
  const activeExpandedSuidRef = useRef<string | null>(null);
  activeExpandedSuidRef.current = activeExpandedSuid;
  const prevActiveExpandedRef = useRef<string | null>(null);

  const nearSuidsRef = useRef<Set<string>>(new Set());
  const visibleSuidsRef = useRef<Set<string>>(new Set());
  const queriedSuidsRef = useRef<Set<string>>(new Set());
  const inflightSuidsRef = useRef<Set<string>>(new Set());
  const lazyTimerRef = useRef<number | null>(null);
  const bottomSentinelRef = useRef<HTMLDivElement | null>(null);
  const scrollAnimCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    frequencyScoresRef.current = frequencyScores;
  }, [frequencyScores]);

  useEffect(() => {
    return () => {
      scrollAnimCleanupRef.current?.();
      if (sortNoticeTimerRef.current !== null) window.clearTimeout(sortNoticeTimerRef.current);
      if (searchCommitTimerRef.current !== null) window.clearTimeout(searchCommitTimerRef.current);
      if (deferredPinSyncTimerRef.current !== null) {
        window.clearTimeout(deferredPinSyncTimerRef.current);
      }
    };
  }, []);

  // 当关闭已展开的详细信息（或切换到另一台桩的详细信息）时，释放延迟的取消置顶序列重排
  useEffect(() => {
    const prev = prevActiveExpandedRef.current;
    prevActiveExpandedRef.current = activeExpandedSuid;

    if (deferredPinSyncTimerRef.current !== null) {
      window.clearTimeout(deferredPinSyncTimerRef.current);
      deferredPinSyncTimerRef.current = null;
    }

    if (prev !== null && activeExpandedSuid === null) {
      deferredPinSyncTimerRef.current = window.setTimeout(() => {
        deferredPinSyncTimerRef.current = null;
        setSortPinnedSuids(pinnedSuidsRef.current);
      }, 300);
    } else if (prev !== null && activeExpandedSuid !== prev) {
      setSortPinnedSuids(pinnedSuidsRef.current);
    }
  }, [activeExpandedSuid]);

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

  // 上报已登录用户的主动查询行为以累积频率分值
  const trackUsage = useCallback(
    (suids: string[], action: UsageActionType) => {
      if (!authToken || !currentUser || suids.length === 0) return;
      void reportPileUsage(authToken, suids, action)
        .then((nextScores) => {
          setFrequencyScores(nextScores);
        })
        .catch(() => {});
    },
    [authToken, currentUser]
  );

  // 保存搜索关键词至当前校区历史（最多保留 5 条，渐进输入前缀自动合并）
  const commitSearchKeyword = useCallback(
    (targetCampus: CampusCode, rawKw: string, matchedSuids?: string[]) => {
      const kw = rawKw.trim().slice(0, 32);
      if (!kw) return;

      setSearchHistory((prev) => {
        const filtered = prev[targetCampus].filter(
          (item) => item !== kw && !kw.startsWith(item)
        );
        const nextList = [kw, ...filtered].slice(0, MAX_SEARCH_HISTORY);
        const nextHistory: CampusSearchHistory = {
          ...prev,
          [targetCampus]: nextList,
        };
        saveLocalSearchHistory(nextHistory);
        return nextHistory;
      });

      if (authToken && currentUser) {
        void addRemoteSearchHistory(authToken, targetCampus, kw)
          .then((remote) => {
            setSearchHistory(remote);
            saveLocalSearchHistory(remote);
          })
          .catch(() => {});

        if (matchedSuids && matchedSuids.length >= 1 && matchedSuids.length <= 4) {
          trackUsage(matchedSuids, 'search_hit');
        }
      }
    },
    [authToken, currentUser, trackUsage]
  );

  const handleDeleteSearchKeyword = useCallback(
    (targetCampus: CampusCode, kw: string) => {
      setSearchHistory((prev) => {
        const nextHistory: CampusSearchHistory = {
          ...prev,
          [targetCampus]: prev[targetCampus].filter((item) => item !== kw),
        };
        saveLocalSearchHistory(nextHistory);
        return nextHistory;
      });

      if (authToken && currentUser) {
        void removeRemoteSearchHistory(authToken, targetCampus, kw)
          .then((remote) => {
            setSearchHistory(remote);
            saveLocalSearchHistory(remote);
          })
          .catch(() => {});
      }
    },
    [authToken, currentUser]
  );

  const handleClearSearchHistory = useCallback(async () => {
    const empty: CampusSearchHistory = { nh: [], wc: [] };
    setSearchHistory(empty);
    saveLocalSearchHistory(empty);

    if (authToken && currentUser) {
      try {
        await clearSearchHistoryOnlyApi(authToken);
      } catch {
        // ignore
      }
    }
  }, [authToken, currentUser]);

  const handleClearFrequencyRecords = useCallback(async () => {
    if (clearingFreq) return;
    setClearingFreq(true);
    setFrequencyScores({});
    setFreqSortSnapshot({});
    frequencyScoresRef.current = {};
    lastInspectReportMapRef.current.clear();

    try {
      if (authToken && currentUser) {
        await clearFrequencyRecordsOnlyApi(authToken);
      }
      setFreqClearedFlash(true);
      window.setTimeout(() => setFreqClearedFlash(false), 1400);
    } catch {
      // ignore
    } finally {
      setClearingFreq(false);
    }
  }, [authToken, currentUser, clearingFreq]);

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

  // 页面启动时恢复本地登录态、默认起始页、置顶列表、搜索记录与查询频率
  useEffect(() => {
    const token = getStoredAuthToken();
    if (!token) return;
    void fetchCurrentSession(token)
      .then((res) => {
        const prefPage: StartPageMode = res.defaultPage === 'map' ? 'map' : 'home';
        setAuthToken(token);
        setCurrentUser(res.user);
        setDefaultStartPage(prefPage);
        setStoredDefaultStartPage(prefPage);
        if (!hasManualNavChoiceRef.current) {
          setActivePage(prefPage);
        }
        setPinnedSuids(res.pinnedSuids);
        setSortPinnedSuids(res.pinnedSuids);
        setFrequencyScores(res.frequencyScores || {});
        setFreqSortSnapshot(res.frequencyScores || {});
        setSearchHistory((localPrev) => {
          const merged: CampusSearchHistory = {
            nh: mergeCampusHistoryLists(res.searchHistory?.nh || [], localPrev.nh),
            wc: mergeCampusHistoryLists(res.searchHistory?.wc || [], localPrev.wc),
          };
          saveLocalSearchHistory(merged);
          return merged;
        });
        scheduleLazyFlush();
      })
      .catch(() => {
        setStoredAuthToken(null);
        setStoredDefaultStartPage(null);
        setAuthToken(null);
        setCurrentUser(null);
        setDefaultStartPage('home');
        setPinnedSuids([]);
        setSortPinnedSuids([]);
        setFrequencyScores({});
        setFreqSortSnapshot({});
      });
  }, [scheduleLazyFlush]);

  const handleAuthSuccess = useCallback(
    (session: AuthSessionResponse) => {
      const prefPage: StartPageMode = session.defaultPage === 'map' ? 'map' : 'home';
      setStoredAuthToken(session.token);
      setStoredDefaultStartPage(prefPage);
      setAuthToken(session.token);
      setCurrentUser(session.user);
      setDefaultStartPage(prefPage);
      if (!hasManualNavChoiceRef.current) {
        setActivePage(prefPage);
      }
      setPinnedSuids(session.pinnedSuids);
      setSortPinnedSuids(session.pinnedSuids);
      setFrequencyScores(session.frequencyScores || {});
      setFreqSortSnapshot(session.frequencyScores || {});
      setSearchHistory((localPrev) => {
        const merged: CampusSearchHistory = {
          nh: mergeCampusHistoryLists(session.searchHistory?.nh || [], localPrev.nh),
          wc: mergeCampusHistoryLists(session.searchHistory?.wc || [], localPrev.wc),
        };
        saveLocalSearchHistory(merged);
        return merged;
      });
      setMenuExpanded(false);
      scheduleLazyFlush();
    },
    [scheduleLazyFlush]
  );

  const handleLogout = useCallback(() => {
    setStoredAuthToken(null);
    setStoredDefaultStartPage(null);
    setAuthToken(null);
    setCurrentUser(null);
    setDefaultStartPage('home');
    setPinnedSuids([]);
    setSortPinnedSuids([]);
    setFrequencyScores({});
    setFreqSortSnapshot({});
    if (sortBy === 'frequency') {
      manualSortChoiceRef.current = null;
      setSortBy(coordsRef.current ? 'distance' : 'alphabetical');
    }
  }, [sortBy]);

  const handleChangeDefaultStartPage = useCallback(
    (nextMode: StartPageMode) => {
      setDefaultStartPage(nextMode);
      setStoredDefaultStartPage(nextMode);
      if (authToken && currentUser) {
        void updateUserPreferencesApi(authToken, nextMode)
          .then((saved) => {
            setDefaultStartPage(saved);
            setStoredDefaultStartPage(saved);
          })
          .catch(() => {});
      }
    },
    [authToken, currentUser]
  );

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
                  if (!manualSortChoiceRef.current) {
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
        setFreqSortSnapshot(frequencyScoresRef.current);

        if (manualSortChoiceRef.current === 'alphabetical') {
          setSortBy('alphabetical');
        } else if (manualSortChoiceRef.current === 'frequency') {
          setSortBy('frequency');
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

  // 搜索框下排序切换：按距离 / 按字母 / 按频率
  const handleSelectSort = async (mode: SortMode) => {
    if (isLocatingSort) return;
    setSortPinnedSuids(pinnedSuidsRef.current);

    if (mode === 'frequency') {
      if (!currentUser || !authToken) {
        flashSortNotice('请先登录账号');
        return;
      }
      manualSortChoiceRef.current = 'frequency';
      setFreqSortSnapshot(frequencyScoresRef.current);
      setSortBy('frequency');
      setExpandedSuid(null);
      setRenderedCount(INITIAL_RENDER_SLICE);
      scheduleLazyFlush();
      return;
    }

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

  // 合并置顶顺序与基础排序（按距离 / 按字母 / 按时间衰减查询频率）
  const orderedPiles = useMemo(() => {
    let base: ChargingPileItem[];
    if (sortBy === 'alphabetical') {
      base = piles.slice().sort((a, b) => (a.alphaRank ?? 0) - (b.alphaRank ?? 0));
    } else if (sortBy === 'frequency') {
      base = piles.slice().sort((a, b) => {
        const sa = freqSortSnapshot[a.suid] ?? 0;
        const sb = freqSortSnapshot[b.suid] ?? 0;
        if (sb !== sa) return sb - sa;
        // 未曾查询或同分桩保持距离序（无定位则为字母序）兜底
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

  // 跨校区全量置顶条目与同校区排序位次（供展开菜单管理置顶顺序）
  const { allPinnedSummaries, campusPinnedCounts, campusPinnedRanks } = useMemo(() => {
    const counts: Record<CampusCode, number> = { nh: 0, wc: 0 };
    const ranks = new Map<string, number>();
    const summaries: PinnedPileSummary[] = [];

    for (const suid of pinnedSuids) {
      const meta = GLOBAL_PILE_META.get(suid);
      if (!meta) continue;
      const idxInCampus = counts[meta.campusCode];
      ranks.set(suid, idxInCampus);
      counts[meta.campusCode] += 1;
      summaries.push({
        suid,
        name: meta.name,
        campusCode: meta.campusCode,
      });
    }

    return {
      allPinnedSummaries: summaries,
      campusPinnedCounts: counts,
      campusPinnedRanks: ranks,
    };
  }, [pinnedSuids]);

  const pinnedSet = useMemo(() => new Set(pinnedSuids), [pinnedSuids]);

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

  // 输入搜索停顿 1.1s 且存在匹配结果时，自动记入当前校区搜索历史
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
      if (GLOBAL_PILE_META.get(s)?.campusCode === campus) cnt += 1;
    }
    return cnt;
  }, [sortPinnedSuids, campus]);
  const effectiveRenderLimit = Math.max(renderedCount, currentCampusPinCount + 4);
  const visiblePilesSlice = useMemo(() => {
    if (normalizedQuery) return filteredPiles;
    return filteredPiles.slice(0, effectiveRenderLimit);
  }, [filteredPiles, normalizedQuery, effectiveRenderLimit]);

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

  // 进入地图模式或地图模式下切换校区时，分批拉取当前校区全部充电桩状态以点亮各组实时颜色
  useEffect(() => {
    if (activePage !== 'map' || piles.length === 0 || isInitialLoading || isRefreshing) {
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
  }, [activePage, piles, isInitialLoading, isRefreshing, scheduleLazyFlush]);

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
      const rowEl = document.querySelector<HTMLElement>(`[data-suid="${CSS.escape(suid)}"]`);
      const initialTop = rowEl ? rowEl.getBoundingClientRect().top : null;

      const willOpen = expandedSuid !== suid;
      if (willOpen) {
        trackUsage([suid], 'expand');
        if (searchQuery.trim()) {
          commitSearchKeyword(campusRef.current, searchQuery.trim());
        }
      }

      setExpandedSuid((prev) => {
        const openNext = prev !== suid;
        if (openNext && rowEl && initialTop !== null) {
          smoothScrollRowToTop(rowEl, initialTop);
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
      expandedSuid,
      searchQuery,
      trackUsage,
      commitSearchKeyword,
      scheduleLazyFlush,
      smoothScrollRowToTop,
    ]
  );

  // 点击或横向滑动查看充电口时记录频率（同一桩 20s 内节流合并为一次）
  const handleInspectPort = useCallback(
    (suid: string) => {
      if (!authToken || !currentUser) return;
      const now = Date.now();
      const prev = lastInspectReportMapRef.current.get(suid) ?? 0;
      if (now - prev < 20000) return;
      lastInspectReportMapRef.current.set(suid, now);
      trackUsage([suid], 'inspect_port');
    },
    [authToken, currentUser, trackUsage]
  );

  // 地图模式点击访问某个充电桩组时计入频率（同一组 12s 内节流合并）
  const handleTrackMapGroupVisit = useCallback(
    (groupKey: string, suids: string[]) => {
      if (!authToken || !currentUser || suids.length === 0) return;
      const now = Date.now();
      const prev = lastMapGroupReportRef.current.get(groupKey) ?? 0;
      if (now - prev < 12000) return;
      lastMapGroupReportRef.current.set(groupKey, now);
      trackUsage(suids, 'map_group');
    },
    [authToken, currentUser, trackUsage]
  );

  const handleMapActiveFocusChange = useCallback(
    (focusSuids: string[], nextMapExpanded: string | null) => {
      mapFocusSuidsRef.current = focusSuids;
      setMapExpandedSuid(nextMapExpanded);
    },
    []
  );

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

        // 若正在展开该桩详细信息且执行“取消置顶”，保持当前列表序列不变，待关闭详细信息后再重排
        const deferReorder =
          !menuExpanded && currentlyPinned && activeExpandedSuidRef.current === suid;

        if (!deferReorder) {
          setSortPinnedSuids(nextPinned);
        }
        scheduleLazyFlush();

        if (!deferReorder && activePage === 'home' && expandedSuid === suid && !menuExpanded) {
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
      activePage,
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

  const handlePinMove = useCallback(
    async (suid: string, direction: 'up' | 'down') => {
      if (!authToken || !currentUser || pinBusy) return;

      setPinBusy(true);
      try {
        const nextPinned = await movePinnedChargingPile(authToken, suid, direction);
        setPinnedSuids(nextPinned);
        setSortPinnedSuids(nextPinned);
        scheduleLazyFlush();
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) {
          handleLogout();
        }
      } finally {
        setPinBusy(false);
      }
    },
    [authToken, currentUser, pinBusy, scheduleLazyFlush, handleLogout]
  );

  // 在展开菜单中点击某条搜索记录：若跨校区则自动切过去并填入关键词
  const handleSelectHistoryFromMenu = useCallback(
    (targetCampus: CampusCode, keyword: string) => {
      hasManualNavChoiceRef.current = true;
      setMenuExpanded(false);
      setActivePage('home');
      setExpandedSuid(null);
      setSortPinnedSuids(pinnedSuidsRef.current);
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
    [loadCampusFlow]
  );

  const handleScrollToTop = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    scrollAnimCleanupRef.current?.();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSwitchCampus = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    const nextCampus: CampusCode = campus === 'nh' ? 'wc' : 'nh';
    hasManualCampusChoiceRef.current = true;
    campusRef.current = nextCampus;
    setSwitchSpinToggle((v) => !v);
    setSearchQuery('');
    setExpandedSuid(null);
    setMapExpandedSuid(null);
    setSortPinnedSuids(pinnedSuidsRef.current);
    scrollAnimCleanupRef.current?.();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    void loadCampusFlow({ targetCampus: nextCampus, acquireLocation: false });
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
      }
    } else if (expandedSuid) {
      trackUsage([expandedSuid], 'refresh_focus');
    }

    setIsRefreshing(true);
    setErrorMsg(null);

    try {
      let targets: string[];
      if (activePage === 'map') {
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

  const currentCampusHistory = searchHistory[campus] || [];
  const showQuickSearchHistory =
    searchFocused && !searchQuery && currentCampusHistory.length > 0;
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
        menuExpanded={menuExpanded}
        authToken={authToken}
        currentUser={currentUser}
        defaultStartPage={defaultStartPage}
        pinnedPiles={allPinnedSummaries}
        campusPinnedCounts={campusPinnedCounts}
        campusPinnedRanks={campusPinnedRanks}
        searchHistory={searchHistory}
        pinBusy={pinBusy}
        onToggleMenu={() => setMenuExpanded((v) => !v)}
        onToggleMapPage={() => {
          hasManualNavChoiceRef.current = true;
          setMenuExpanded(false);
          setSortPinnedSuids(pinnedSuidsRef.current);
          setActivePage((p) => (p === 'map' ? 'home' : 'map'));
        }}
        onGoHome={() => {
          hasManualNavChoiceRef.current = true;
          setMenuExpanded(false);
          setSortPinnedSuids(pinnedSuidsRef.current);
          setActivePage('home');
        }}
        onAuthSuccess={handleAuthSuccess}
        onLogout={handleLogout}
        onChangeDefaultStartPage={handleChangeDefaultStartPage}
        onUnpinPile={(suid) => void handlePinToggle(suid, true)}
        onMovePinnedPile={(suid, dir) => void handlePinMove(suid, dir)}
        onSelectHistoryKeyword={handleSelectHistoryFromMenu}
        onDeleteHistoryKeyword={handleDeleteSearchKeyword}
        onClearSearchHistory={handleClearSearchHistory}
      />

      {/* 顶部 48px 导航占位、主体内容与页面底部署名 */}
      <div className="pt-12 min-h-dvh flex flex-col bg-white">
        {(isInitialLoading || isRefreshing) && (
          <div className="fixed top-12 left-0 right-0 h-[2px] bg-white overflow-hidden z-40">
            <div className="h-full w-1/2 bg-[#428675] entry-loader-bar" />
          </div>
        )}

        {activePage === 'map' ? (
          <CampusMapMode
            campus={campus}
            piles={orderedPiles}
            statuses={statuses}
            updateTimeText={updateTimeText}
            isLoggedIn={Boolean(currentUser)}
            pinnedSet={pinnedSet}
            pinBusy={pinBusy}
            onObserveChange={handleObserveChange}
            onRequireAuthForPin={() => setMenuExpanded(true)}
            onPinToggle={(suid, pinned) => void handlePinToggle(suid, pinned)}
            onInspectPort={handleInspectPort}
            onTrackExpand={(suid) => trackUsage([suid], 'expand')}
            onTrackGroupVisit={handleTrackMapGroupVisit}
            onActiveFocusChange={handleMapActiveFocusChange}
          />
        ) : (
          <main className="w-full max-w-[640px] mx-auto px-4 flex-1 bg-white">
            {/* 正文顶部第一层：左侧防填充搜索框 + 右侧可点击展开说明的纵向三态图例 */}
            <div className="pt-2.5 pb-1.5 flex items-center justify-between gap-3 bg-white">
              <div className="flex-1 min-w-0">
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
                  }}
                  className="relative flex items-center h-9 px-3 rounded-lg border border-black/10 focus-within:border-[#161617]/35 bg-white transition-colors"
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
                </form>
              </div>

              <button
                type="button"
                aria-expanded={legendExpanded}
                aria-label="展开或收起状态图例说明"
                onClick={() => setLegendExpanded((v) => !v)}
                className="shrink-0 flex flex-col justify-center gap-[3px] text-[11px] leading-tight text-[#8E8E93] hover:text-[#161617] active:opacity-70 transition-colors select-none text-left focus:outline-none"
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

            {/* 搜索框聚焦时的当前校区最近 5 条搜索记录快捷条（平滑展开/收起与胶囊渐入动效） */}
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
                        onClick={() => {
                          setSearchQuery(kw);
                          setSearchFocused(false);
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

            {/* 正文顶部第二层（搜索框下）：左对齐排序选项（按距离 / 按字母 / 按频率） + 右对齐数据更新时间 */}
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
                {sortBy === 'frequency' && currentUser && (
                  <button
                    type="button"
                    disabled={clearingFreq}
                    onClick={() => void handleClearFrequencyRecords()}
                    className="py-0.5 text-[#8E8E93] hover:text-[#161617] active:text-[#161617] transition-colors focus:outline-none disabled:opacity-50"
                  >
                    {freqClearedFlash ? '已清空' : '清空频率记录'}
                  </button>
                )}
                {sortNotice && (
                  <span className="text-[11px] text-[#AB372F]">{sortNotice}</span>
                )}
              </div>

              <div className="text-[11.5px] text-[#8E8E93] tabular-nums text-right shrink-0">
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
                {visiblePilesSlice.map((pile, idx) => (
                  <React.Fragment key={pile.suid}>
                    <PileRow
                      pile={pile}
                      status={statuses[pile.suid]}
                      expanded={expandedSuid === pile.suid}
                      isLoggedIn={Boolean(currentUser)}
                      isPinned={pinnedSet.has(pile.suid)}
                      pinBusy={pinBusy}
                      onToggleExpand={handleToggleExpand}
                      onObserveChange={handleObserveChange}
                      onRequireAuthForPin={() => setMenuExpanded(true)}
                      onPinToggle={(suid, pinned) => void handlePinToggle(suid, pinned)}
                      onInspectPort={handleInspectPort}
                    />
                    {idx < visiblePilesSlice.length - 1 && <div className="pile-divider" />}
                  </React.Fragment>
                ))}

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

        {/* 页面底部居中署名（全屏地图模式下隐藏） */}
        {activePage === 'home' && (
          <footer
            style={{ paddingBottom: 'max(26px, calc(env(safe-area-inset-bottom, 0px) + 18px))' }}
            className="w-full max-w-[640px] mx-auto px-4 mt-auto pt-8 bg-white text-center select-none"
          >
            <div className="pile-divider mb-5" />
            <p className="text-[12px] text-[#8E8E93] tracking-wide">由 TermiQue 开发</p>
          </footer>
        )}
      </div>

      {/* 左下角：切换校区按钮；右下角：列表页含返回顶部按钮 + 刷新按钮，地图模式保留切换校区与刷新按钮 */}
      {(activePage === 'home' || activePage === 'map') && !menuExpanded && (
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

          {activePage === 'home' && (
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
          )}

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
