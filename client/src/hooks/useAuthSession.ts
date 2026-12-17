import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addRemoteSearchHistory,
  ApiRequestError,
  clearFrequencyRecordsOnlyApi,
  clearSearchHistoryOnlyApi,
  fetchCurrentSession,
  fetchGuestSession,
  getStoredAuthToken,
  movePinnedChargingPile,
  pinChargingPile,
  RemotePersonalizationSnapshot,
  removeRemoteSearchHistory,
  reportPileUsage,
  setStoredAuthToken,
  syncLegacyGuestActivityApi,
  syncLocalActivityToCloudApi,
  unpinChargingPile,
  updateUserPreferencesApi,
} from '../api';
import {
  AuthSessionResponse,
  AuthUser,
  CampusCode,
  CampusSearchHistory,
  DefaultCampusMode,
  PileCatalogBrief,
  PinnedPileSummary,
  SortMode,
  StartPageMode,
  UsageActionType,
} from '../types';
import { consumeAndPurgeLegacyBrowserStorage } from '../utils/localActivityStorage';
import { emitTelemetryBehavior } from '../utils/telemetry';

const MAX_SEARCH_HISTORY = 5;

interface UseAuthSessionOptions {
  catalogMap: Map<string, PileCatalogBrief>;
  activeExpandedSuid: string | null;
  menuExpanded: boolean;
  onSyncInitialPage: (prefPage: StartPageMode) => void;
  onSyncPreferredSort: (prefSort: SortMode, fromMenuToggle?: boolean) => void;
  onSyncPreferredCampus: (prefCampus: DefaultCampusMode, fromMenuToggle?: boolean) => void;
  onScheduleLazyFlush: () => void;
  onOpenAuthMenu: () => void;
  onNotice: (msg: string) => void;
  onFallbackSortFromFrequency: () => void;
  onScrollPinnedExpandedOnHome?: (suid: string) => void;
}

function normalizeRemotePage(raw: unknown): StartPageMode {
  return raw === 'map' ? 'map' : 'home';
}

function normalizeRemoteSort(raw: unknown): SortMode {
  return raw === 'alphabetical' || raw === 'frequency' ? raw : 'distance';
}

function normalizeRemoteCampus(raw: unknown): DefaultCampusMode {
  return raw === 'nh' || raw === 'wc' ? raw : 'distance';
}

function normalizeRemoteHistory(raw?: CampusSearchHistory): CampusSearchHistory {
  return {
    nh: Array.isArray(raw?.nh) ? raw!.nh.slice(0, MAX_SEARCH_HISTORY) : [],
    wc: Array.isArray(raw?.wc) ? raw!.wc.slice(0, MAX_SEARCH_HISTORY) : [],
  };
}

export function useAuthSession({
  catalogMap,
  activeExpandedSuid,
  menuExpanded,
  onSyncInitialPage,
  onSyncPreferredSort,
  onSyncPreferredCampus,
  onScheduleLazyFlush,
  onOpenAuthMenu,
  onNotice,
  onFallbackSortFromFrequency,
  onScrollPinnedExpandedOnHome,
}: UseAuthSessionOptions) {
  // 浏览器仅缓存区分会话的 ID（lameichezhu_anon_id_v1 / 登录令牌），所有个性化配置与行为记录均由服务端持久保存
  const [authToken, setAuthToken] = useState<string | null>(() => getStoredAuthToken());
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [defaultStartPage, setDefaultStartPage] = useState<StartPageMode>('home');
  const [defaultSortMode, setDefaultSortMode] = useState<SortMode>('distance');
  const [defaultCampusMode, setDefaultCampusMode] = useState<DefaultCampusMode>('distance');

  const [pinnedSuids, setPinnedSuids] = useState<string[]>([]);
  const [sortPinnedSuids, setSortPinnedSuids] = useState<string[]>([]);
  const [pinBusy, setPinBusy] = useState(false);

  const [searchHistory, setSearchHistory] = useState<CampusSearchHistory>({ nh: [], wc: [] });
  const [frequencyScores, setFrequencyScores] = useState<Record<string, number>>({});
  const [freqSortSnapshot, setFreqSortSnapshot] = useState<Record<string, number>>({});
  const [clearingFreq, setClearingFreq] = useState(false);
  const [freqClearedFlash, setFreqClearedFlash] = useState(false);

  const authTokenRef = useRef<string | null>(authToken);
  authTokenRef.current = authToken;

  const currentUserRef = useRef<AuthUser | null>(currentUser);
  currentUserRef.current = currentUser;

  const pinnedSuidsRef = useRef<string[]>(pinnedSuids);
  pinnedSuidsRef.current = pinnedSuids;

  const frequencyScoresRef = useRef<Record<string, number>>(frequencyScores);
  frequencyScoresRef.current = frequencyScores;

  const searchHistoryRef = useRef<CampusSearchHistory>(searchHistory);
  searchHistoryRef.current = searchHistory;

  const defaultStartPageRef = useRef<StartPageMode>(defaultStartPage);
  defaultStartPageRef.current = defaultStartPage;

  const defaultSortModeRef = useRef<SortMode>(defaultSortMode);
  defaultSortModeRef.current = defaultSortMode;

  const defaultCampusModeRef = useRef<DefaultCampusMode>(defaultCampusMode);
  defaultCampusModeRef.current = defaultCampusMode;

  const activeExpandedSuidRef = useRef<string | null>(activeExpandedSuid);
  activeExpandedSuidRef.current = activeExpandedSuid;
  const prevActiveExpandedRef = useRef<string | null>(null);
  const deferredPinSyncTimerRef = useRef<number | null>(null);

  const lastInspectReportMapRef = useRef<Map<string, number>>(new Map());
  const lastMapGroupReportRef = useRef<Map<string, number>>(new Map());

  const applyRemoteSnapshot = useCallback(
    (snap: RemotePersonalizationSnapshot, syncInitialPage = true) => {
      const nextPage = normalizeRemotePage(snap.defaultPage);
      const nextSort = normalizeRemoteSort(snap.defaultSort);
      const nextCampus = normalizeRemoteCampus(snap.defaultCampus);
      const nextPins = Array.isArray(snap.pinnedSuids) ? snap.pinnedSuids : [];
      const nextScores = snap.frequencyScores || {};
      const nextHistory = normalizeRemoteHistory(snap.searchHistory);

      defaultStartPageRef.current = nextPage;
      defaultSortModeRef.current = nextSort;
      defaultCampusModeRef.current = nextCampus;
      pinnedSuidsRef.current = nextPins;
      frequencyScoresRef.current = nextScores;
      searchHistoryRef.current = nextHistory;

      setDefaultStartPage(nextPage);
      setDefaultSortMode(nextSort);
      setDefaultCampusMode(nextCampus);
      setPinnedSuids(nextPins);
      setSortPinnedSuids(nextPins);
      setFrequencyScores(nextScores);
      setFreqSortSnapshot(nextScores);
      setSearchHistory(nextHistory);

      if (syncInitialPage) {
        onSyncInitialPage(nextPage);
      }
      onSyncPreferredSort(nextSort, false);
      onSyncPreferredCampus(nextCampus, false);
      onScheduleLazyFlush();
    },
    [onSyncInitialPage, onSyncPreferredSort, onSyncPreferredCampus, onScheduleLazyFlush]
  );

  useEffect(() => {
    return () => {
      if (deferredPinSyncTimerRef.current !== null) {
        window.clearTimeout(deferredPinSyncTimerRef.current);
      }
    };
  }, []);

  // 当关闭已展开的详细信息或切换展开桩时，释放延迟的取消置顶序列重排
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

  const flushDeferredPinOrderNow = useCallback(() => {
    if (deferredPinSyncTimerRef.current !== null) {
      window.clearTimeout(deferredPinSyncTimerRef.current);
      deferredPinSyncTimerRef.current = null;
    }
    setSortPinnedSuids(pinnedSuidsRef.current);
  }, []);

  // 页面启动：清理旧版本地业务缓存键，并统一向服务端拉取已登录账户或非注册访客（X-Anon-Id）的持久化配置
  useEffect(() => {
    const legacyPayload = consumeAndPurgeLegacyBrowserStorage();
    const token = getStoredAuthToken();

    const loadGuestFromServer = async () => {
      try {
        const guestRes = legacyPayload
          ? await syncLegacyGuestActivityApi(legacyPayload)
          : await fetchGuestSession();
        applyRemoteSnapshot(guestRes, true);
      } catch {
        // 网络异常时保持内存默认初始态
      }
    };

    if (!token) {
      void loadGuestFromServer();
      return;
    }

    void fetchCurrentSession(token)
      .then(async (res) => {
        authTokenRef.current = token;
        currentUserRef.current = res.user;
        setAuthToken(token);
        setCurrentUser(res.user);

        if (legacyPayload) {
          try {
            const synced = await syncLocalActivityToCloudApi(token, legacyPayload);
            applyRemoteSnapshot(synced, true);
            return;
          } catch {
            // ignore legacy migration error and fall back to fetched session
          }
        }

        applyRemoteSnapshot(res, true);
      })
      .catch(() => {
        // 登录令牌过期失效：清除令牌并回退加载服务端访客会话数据
        setStoredAuthToken(null);
        authTokenRef.current = null;
        currentUserRef.current = null;
        setAuthToken(null);
        setCurrentUser(null);
        void loadGuestFromServer();
      });
  }, [applyRemoteSnapshot]);

  // 登录 / 注册 / 重置密码成功：服务端已通过 X-Anon-Id 自动将该会话访客数据合并入账，直接应用返回状态
  const handleAuthSuccess = useCallback(
    (session: AuthSessionResponse) => {
      consumeAndPurgeLegacyBrowserStorage();
      setStoredAuthToken(session.token);
      authTokenRef.current = session.token;
      currentUserRef.current = session.user;
      setAuthToken(session.token);
      setCurrentUser(session.user);

      applyRemoteSnapshot(session, true);
    },
    [applyRemoteSnapshot]
  );

  // 退出登录：清除登录令牌并切换回服务端当前浏览器会话（X-Anon-Id）的访客状态
  const handleLogout = useCallback(() => {
    setStoredAuthToken(null);
    authTokenRef.current = null;
    currentUserRef.current = null;
    setAuthToken(null);
    setCurrentUser(null);

    applyRemoteSnapshot(
      {
        defaultPage: 'home',
        defaultSort: 'distance',
        defaultCampus: 'distance',
        pinnedSuids: [],
        searchHistory: { nh: [], wc: [] },
        frequencyScores: {},
      },
      false
    );
    onFallbackSortFromFrequency();

    void fetchGuestSession()
      .then((guestSnap) => {
        if (!authTokenRef.current) {
          applyRemoteSnapshot(guestSnap, false);
          if (Object.keys(guestSnap.frequencyScores || {}).length === 0) {
            onFallbackSortFromFrequency();
          }
        }
      })
      .catch(() => {});
  }, [applyRemoteSnapshot, onFallbackSortFromFrequency]);

  const handleChangeDefaultStartPage = useCallback(
    (nextMode: StartPageMode) => {
      setDefaultStartPage(nextMode);
      defaultStartPageRef.current = nextMode;

      void updateUserPreferencesApi(authTokenRef.current, { defaultPage: nextMode })
        .then((saved) => {
          setDefaultStartPage(saved.defaultPage);
          defaultStartPageRef.current = saved.defaultPage;
        })
        .catch(() => {});
    },
    []
  );

  const handleChangeDefaultSortMode = useCallback(
    (nextSort: SortMode) => {
      setDefaultSortMode(nextSort);
      defaultSortModeRef.current = nextSort;
      onSyncPreferredSort(nextSort, true);

      void updateUserPreferencesApi(authTokenRef.current, { defaultSort: nextSort })
        .then((saved) => {
          setDefaultSortMode(saved.defaultSort);
          defaultSortModeRef.current = saved.defaultSort;
        })
        .catch(() => {});
    },
    [onSyncPreferredSort]
  );

  const handleChangeDefaultCampusMode = useCallback(
    (nextCampus: DefaultCampusMode) => {
      setDefaultCampusMode(nextCampus);
      defaultCampusModeRef.current = nextCampus;
      onSyncPreferredCampus(nextCampus, true);

      void updateUserPreferencesApi(authTokenRef.current, { defaultCampus: nextCampus })
        .then((saved) => {
          setDefaultCampusMode(saved.defaultCampus);
          defaultCampusModeRef.current = saved.defaultCampus;
        })
        .catch(() => {});
    },
    [onSyncPreferredCampus]
  );

  const trackUsage = useCallback((suids: string[], action: UsageActionType) => {
    if (suids.length === 0) return;

    void reportPileUsage(authTokenRef.current, suids, action)
      .then((nextScores) => {
        setFrequencyScores(nextScores);
        frequencyScoresRef.current = nextScores;
      })
      .catch(() => {});
  }, []);

  const handleInspectPort = useCallback(
    (suid: string, portNumber?: number) => {
      const now = Date.now();
      const prev = lastInspectReportMapRef.current.get(suid) ?? 0;
      if (now - prev < 20000) return;
      lastInspectReportMapRef.current.set(suid, now);

      emitTelemetryBehavior({
        eventType: 'inspect_port',
        targetSuid: suid,
        portNumber: portNumber ?? null,
      });

      trackUsage([suid], 'inspect_port');
    },
    [trackUsage]
  );

  const handleTrackMapGroupVisit = useCallback(
    (groupKey: string, suids: string[]) => {
      if (suids.length === 0) return;
      const now = Date.now();
      const prev = lastMapGroupReportRef.current.get(groupKey) ?? 0;
      if (now - prev < 12000) return;
      lastMapGroupReportRef.current.set(groupKey, now);

      emitTelemetryBehavior({
        eventType: 'map_group',
        targetSuid: suids[0],
        channel: groupKey,
        relatedSuids: suids,
      });

      trackUsage(suids, 'map_group');
    },
    [trackUsage]
  );

  const commitSearchKeyword = useCallback(
    (targetCampus: CampusCode, rawKw: string, matchedSuids?: string[]) => {
      const kw = rawKw.trim().slice(0, 32);
      if (!kw) return;

      const prev = searchHistoryRef.current;
      const filtered = prev[targetCampus].filter(
        (item) => item !== kw && !kw.startsWith(item)
      );
      const nextHistory: CampusSearchHistory = {
        ...prev,
        [targetCampus]: [kw, ...filtered].slice(0, MAX_SEARCH_HISTORY),
      };
      searchHistoryRef.current = nextHistory;
      setSearchHistory(nextHistory);

      if (matchedSuids && matchedSuids.length >= 1) {
        emitTelemetryBehavior({
          eventType: 'search_hit',
          targetSuid: matchedSuids[0],
          searchKeyword: kw,
          relatedSuids: matchedSuids.slice(0, 6),
        });
      }

      if (matchedSuids && matchedSuids.length >= 1 && matchedSuids.length <= 4) {
        trackUsage(matchedSuids, 'search_hit');
      }

      void addRemoteSearchHistory(authTokenRef.current, targetCampus, kw)
        .then((remote) => {
          searchHistoryRef.current = remote;
          setSearchHistory(remote);
        })
        .catch(() => {});
    },
    [trackUsage]
  );

  const handleDeleteSearchKeyword = useCallback((targetCampus: CampusCode, kw: string) => {
    const prev = searchHistoryRef.current;
    const nextHistory: CampusSearchHistory = {
      ...prev,
      [targetCampus]: prev[targetCampus].filter((item) => item !== kw),
    };
    searchHistoryRef.current = nextHistory;
    setSearchHistory(nextHistory);

    void removeRemoteSearchHistory(authTokenRef.current, targetCampus, kw)
      .then((remote) => {
        searchHistoryRef.current = remote;
        setSearchHistory(remote);
      })
      .catch(() => {});
  }, []);

  const handleClearSearchHistory = useCallback(async () => {
    const empty: CampusSearchHistory = { nh: [], wc: [] };
    searchHistoryRef.current = empty;
    setSearchHistory(empty);

    try {
      await clearSearchHistoryOnlyApi(authTokenRef.current);
    } catch {
      // ignore
    }
  }, []);

  const handleClearFrequencyRecords = useCallback(async () => {
    if (clearingFreq) return;
    setClearingFreq(true);
    setFrequencyScores({});
    setFreqSortSnapshot({});
    frequencyScoresRef.current = {};
    lastInspectReportMapRef.current.clear();
    lastMapGroupReportRef.current.clear();

    try {
      await clearFrequencyRecordsOnlyApi(authTokenRef.current);
      setFreqClearedFlash(true);
      window.setTimeout(() => setFreqClearedFlash(false), 1400);
    } catch {
      // ignore
    } finally {
      setClearingFreq(false);
    }
  }, [clearingFreq]);

  const snapshotFrequencyOrder = useCallback(() => {
    setFreqSortSnapshot(frequencyScoresRef.current);
  }, []);

  const applyNewPinnedList = useCallback(
    (nextPinned: string[], suid: string, currentlyPinned: boolean) => {
      setPinnedSuids(nextPinned);
      pinnedSuidsRef.current = nextPinned;

      emitTelemetryBehavior({
        eventType: currentlyPinned ? 'unpin_pile' : 'pin_pile',
        targetSuid: suid,
      });

      const deferReorder =
        !menuExpanded && currentlyPinned && activeExpandedSuidRef.current === suid;

      if (!deferReorder) {
        setSortPinnedSuids(nextPinned);
      }
      onScheduleLazyFlush();

      if (!deferReorder && !currentlyPinned && onScrollPinnedExpandedOnHome) {
        onScrollPinnedExpandedOnHome(suid);
      }
    },
    [menuExpanded, onScheduleLazyFlush, onScrollPinnedExpandedOnHome]
  );

  const handlePinToggle = useCallback(
    async (suid: string, currentlyPinned: boolean) => {
      if (pinBusy) return;

      const tokenSnapshot = authTokenRef.current;
      setPinBusy(true);
      try {
        const nextPinned = currentlyPinned
          ? await unpinChargingPile(tokenSnapshot, suid)
          : await pinChargingPile(tokenSnapshot, suid);
        applyNewPinnedList(nextPinned, suid, currentlyPinned);
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401 && tokenSnapshot) {
          handleLogout();
          onOpenAuthMenu();
        } else {
          onNotice(err instanceof Error ? err.message : '置顶操作失败');
        }
      } finally {
        setPinBusy(false);
      }
    },
    [pinBusy, applyNewPinnedList, handleLogout, onOpenAuthMenu, onNotice]
  );

  const handlePinMove = useCallback(
    async (suid: string, direction: 'up' | 'down') => {
      if (pinBusy) return;

      const tokenSnapshot = authTokenRef.current;
      setPinBusy(true);
      try {
        const nextPinned = await movePinnedChargingPile(tokenSnapshot, suid, direction);
        pinnedSuidsRef.current = nextPinned;
        setPinnedSuids(nextPinned);
        setSortPinnedSuids(nextPinned);
        onScheduleLazyFlush();
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401 && tokenSnapshot) {
          handleLogout();
        }
      } finally {
        setPinBusy(false);
      }
    },
    [pinBusy, onScheduleLazyFlush, handleLogout]
  );

  const pinnedSet = useMemo(() => new Set(pinnedSuids), [pinnedSuids]);

  const { allPinnedSummaries, campusPinnedCounts, campusPinnedRanks } = useMemo(() => {
    const counts: Record<CampusCode, number> = { nh: 0, wc: 0 };
    const ranks = new Map<string, number>();
    const summaries: PinnedPileSummary[] = [];

    for (const suid of pinnedSuids) {
      const meta = catalogMap.get(suid);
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
  }, [pinnedSuids, catalogMap]);

  return {
    authToken,
    currentUser,
    defaultStartPage,
    defaultSortMode,
    defaultCampusMode,
    pinnedSuids,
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
  };
}
