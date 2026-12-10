import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addRemoteSearchHistory,
  ApiRequestError,
  clearFrequencyRecordsOnlyApi,
  clearLegacyLocalSearchHistory,
  clearSearchHistoryOnlyApi,
  fetchCurrentSession,
  getLocalSearchHistory,
  getStoredAuthToken,
  movePinnedChargingPile,
  pinChargingPile,
  removeRemoteSearchHistory,
  reportPileUsage,
  setStoredAuthToken,
  setStoredDefaultStartPage,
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
import {
  clearGuestFrequencyRecords,
  clearSyncedGuestActivity,
  extractPendingGuestSyncPayload,
  getCachedCloudSnapshot,
  getGuestEffectiveFreqScores,
  getGuestExplicitDefaultCampus,
  getGuestExplicitDefaultPage,
  getGuestExplicitDefaultSort,
  getGuestPinnedSuids,
  getGuestSearchHistory,
  getInitialCampusPreference,
  getInitialSortPreference,
  getInitialStartPage,
  mergeLocalAndCloudOptimistic,
  moveGuestPinnedPile,
  recordGuestPileUsage,
  saveCachedCloudSnapshot,
  saveGuestExplicitDefaultCampus,
  saveGuestExplicitDefaultPage,
  saveGuestExplicitDefaultSort,
  saveGuestSearchHistory,
  toggleGuestPinnedPile,
} from '../utils/localActivityStorage';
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
  const [authToken, setAuthToken] = useState<string | null>(() => getStoredAuthToken());
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [defaultStartPage, setDefaultStartPage] = useState<StartPageMode>(() =>
    getInitialStartPage()
  );
  const [defaultSortMode, setDefaultSortMode] = useState<SortMode>(() =>
    getInitialSortPreference()
  );
  const [defaultCampusMode, setDefaultCampusMode] = useState<DefaultCampusMode>(() =>
    getInitialCampusPreference()
  );

  // 首帧同步初始化：已持 Token 时读取云端快启镜像，未登录时直接读取浏览器本地持久化（置顶、频率、搜索历史、默认入口）
  const [pinnedSuids, setPinnedSuids] = useState<string[]>(() => {
    const token = getStoredAuthToken();
    if (token) {
      return getCachedCloudSnapshot()?.pinnedSuids ?? [];
    }
    return getGuestPinnedSuids();
  });
  const [sortPinnedSuids, setSortPinnedSuids] = useState<string[]>(() => {
    const token = getStoredAuthToken();
    if (token) {
      return getCachedCloudSnapshot()?.pinnedSuids ?? [];
    }
    return getGuestPinnedSuids();
  });
  const [pinBusy, setPinBusy] = useState(false);

  const [searchHistory, setSearchHistory] = useState<CampusSearchHistory>(() => {
    const token = getStoredAuthToken();
    if (token) {
      return getCachedCloudSnapshot()?.searchHistory ?? getLocalSearchHistory();
    }
    return getGuestSearchHistory();
  });
  const [frequencyScores, setFrequencyScores] = useState<Record<string, number>>(() => {
    const token = getStoredAuthToken();
    if (token) {
      return getCachedCloudSnapshot()?.frequencyScores ?? {};
    }
    return getGuestEffectiveFreqScores();
  });
  const [freqSortSnapshot, setFreqSortSnapshot] = useState<Record<string, number>>(() => {
    const token = getStoredAuthToken();
    if (token) {
      return getCachedCloudSnapshot()?.frequencyScores ?? {};
    }
    return getGuestEffectiveFreqScores();
  });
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

  const catalogMapRef = useRef<Map<string, PileCatalogBrief>>(catalogMap);
  catalogMapRef.current = catalogMap;

  const activeExpandedSuidRef = useRef<string | null>(activeExpandedSuid);
  activeExpandedSuidRef.current = activeExpandedSuid;
  const prevActiveExpandedRef = useRef<string | null>(null);
  const deferredPinSyncTimerRef = useRef<number | null>(null);

  const lastInspectReportMapRef = useRef<Map<string, number>>(new Map());
  const lastMapGroupReportRef = useRef<Map<string, number>>(new Map());

  const persistCloudMirror = useCallback(
    (patch: Partial<{
      pinnedSuids: string[];
      frequencyScores: Record<string, number>;
      searchHistory: CampusSearchHistory;
      defaultPage: StartPageMode;
      defaultSort: SortMode;
      defaultCampus: DefaultCampusMode;
    }>) => {
      saveCachedCloudSnapshot({
        pinnedSuids: patch.pinnedSuids ?? pinnedSuidsRef.current,
        frequencyScores: patch.frequencyScores ?? frequencyScoresRef.current,
        searchHistory: patch.searchHistory ?? searchHistoryRef.current,
        defaultPage: patch.defaultPage ?? defaultStartPageRef.current,
        defaultSort: patch.defaultSort ?? defaultSortModeRef.current,
        defaultCampus: patch.defaultCampus ?? defaultCampusModeRef.current,
      });
    },
    []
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

  // 页面启动恢复登录态（若存在未上云的本地访客置顶/频率/搜索历史/默认入口设置则自动补同步至云端）
  useEffect(() => {
    const token = getStoredAuthToken();
    if (!token) return;

    void fetchCurrentSession(token)
      .then(async (res) => {
        const cloudPrefPage: StartPageMode = res.defaultPage === 'map' ? 'map' : 'home';
        const cloudPrefSort: SortMode =
          res.defaultSort === 'alphabetical' || res.defaultSort === 'frequency'
            ? res.defaultSort
            : 'distance';
        const cloudPrefCampus: DefaultCampusMode =
          res.defaultCampus === 'nh' || res.defaultCampus === 'wc'
            ? res.defaultCampus
            : 'distance';
        authTokenRef.current = token;
        currentUserRef.current = res.user;
        setAuthToken(token);
        setCurrentUser(res.user);

        const pendingGuest = extractPendingGuestSyncPayload();
        if (pendingGuest) {
          try {
            const synced = await syncLocalActivityToCloudApi(token, pendingGuest);
            clearSyncedGuestActivity();
            clearLegacyLocalSearchHistory();
            const syncedPage: StartPageMode = synced.defaultPage === 'map' ? 'map' : 'home';
            const syncedSort: SortMode =
              synced.defaultSort === 'alphabetical' || synced.defaultSort === 'frequency'
                ? synced.defaultSort
                : 'distance';
            const syncedCampus: DefaultCampusMode =
              synced.defaultCampus === 'nh' || synced.defaultCampus === 'wc'
                ? synced.defaultCampus
                : 'distance';
            const syncedScores = synced.frequencyScores || {};

            defaultStartPageRef.current = syncedPage;
            defaultSortModeRef.current = syncedSort;
            defaultCampusModeRef.current = syncedCampus;
            pinnedSuidsRef.current = synced.pinnedSuids;
            frequencyScoresRef.current = syncedScores;
            searchHistoryRef.current = synced.searchHistory;

            setDefaultStartPage(syncedPage);
            setDefaultSortMode(syncedSort);
            setDefaultCampusMode(syncedCampus);
            setStoredDefaultStartPage(syncedPage);
            setPinnedSuids(synced.pinnedSuids);
            setSortPinnedSuids(synced.pinnedSuids);
            setFrequencyScores(syncedScores);
            setFreqSortSnapshot(syncedScores);
            setSearchHistory(synced.searchHistory);
            onSyncInitialPage(syncedPage);
            onSyncPreferredSort(syncedSort, false);
            onSyncPreferredCampus(syncedCampus, false);
            saveCachedCloudSnapshot({
              pinnedSuids: synced.pinnedSuids,
              frequencyScores: syncedScores,
              searchHistory: synced.searchHistory,
              defaultPage: syncedPage,
              defaultSort: syncedSort,
              defaultCampus: syncedCampus,
            });
            onScheduleLazyFlush();
            return;
          } catch {
            // 网络瞬断时先使用乐观合并值展示，保留 guest 暂存待下次重试
          }
        }

        const opt = mergeLocalAndCloudOptimistic(
          res.pinnedSuids,
          res.frequencyScores || {},
          res.searchHistory,
          cloudPrefPage,
          cloudPrefSort,
          cloudPrefCampus,
          pendingGuest
        );
        clearLegacyLocalSearchHistory();
        defaultStartPageRef.current = opt.defaultPage;
        defaultSortModeRef.current = opt.defaultSort;
        defaultCampusModeRef.current = opt.defaultCampus;
        pinnedSuidsRef.current = opt.pinnedSuids;
        frequencyScoresRef.current = opt.frequencyScores;
        searchHistoryRef.current = opt.searchHistory;

        setDefaultStartPage(opt.defaultPage);
        setDefaultSortMode(opt.defaultSort);
        setDefaultCampusMode(opt.defaultCampus);
        setStoredDefaultStartPage(opt.defaultPage);
        setPinnedSuids(opt.pinnedSuids);
        setSortPinnedSuids(opt.pinnedSuids);
        setFrequencyScores(opt.frequencyScores);
        setFreqSortSnapshot(opt.frequencyScores);
        setSearchHistory(opt.searchHistory);
        onSyncInitialPage(opt.defaultPage);
        onSyncPreferredSort(opt.defaultSort, false);
        onSyncPreferredCampus(opt.defaultCampus, false);
        saveCachedCloudSnapshot(opt);
        onScheduleLazyFlush();
      })
      .catch(() => {
        // 登录令牌失效：退回纯净本地访客持久化状态
        setStoredAuthToken(null);
        setStoredDefaultStartPage(null);
        saveCachedCloudSnapshot(null);
        clearLegacyLocalSearchHistory();
        authTokenRef.current = null;
        currentUserRef.current = null;
        setAuthToken(null);
        setCurrentUser(null);

        const guestPage = getGuestExplicitDefaultPage() ?? 'home';
        const guestSort = getGuestExplicitDefaultSort() ?? 'distance';
        const guestCampus = getGuestExplicitDefaultCampus() ?? 'distance';
        const guestPins = getGuestPinnedSuids();
        const guestFreq = getGuestEffectiveFreqScores();
        const guestHistory = getGuestSearchHistory();

        defaultStartPageRef.current = guestPage;
        defaultSortModeRef.current = guestSort;
        defaultCampusModeRef.current = guestCampus;
        pinnedSuidsRef.current = guestPins;
        frequencyScoresRef.current = guestFreq;
        searchHistoryRef.current = guestHistory;

        setDefaultStartPage(guestPage);
        setDefaultSortMode(guestSort);
        setDefaultCampusMode(guestCampus);
        setPinnedSuids(guestPins);
        setSortPinnedSuids(guestPins);
        setFrequencyScores(guestFreq);
        setFreqSortSnapshot(guestFreq);
        setSearchHistory(guestHistory);
        onSyncPreferredSort(guestSort, false);
        onSyncPreferredCampus(guestCampus, false);
        onScheduleLazyFlush();
      });
  }, [onScheduleLazyFlush, onSyncInitialPage, onSyncPreferredSort, onSyncPreferredCampus]);

  // 登录 / 注册 / 重置密码成功：立即将未登录期间本地置顶、衰减频率分、搜索历史与默认偏好平滑合并上云并清空访客暂存
  const handleAuthSuccess = useCallback(
    (session: AuthSessionResponse) => {
      const cloudPrefPage: StartPageMode = session.defaultPage === 'map' ? 'map' : 'home';
      const cloudPrefSort: SortMode =
        session.defaultSort === 'alphabetical' || session.defaultSort === 'frequency'
          ? session.defaultSort
          : 'distance';
      const cloudPrefCampus: DefaultCampusMode =
        session.defaultCampus === 'nh' || session.defaultCampus === 'wc'
          ? session.defaultCampus
          : 'distance';
      const pendingGuest = extractPendingGuestSyncPayload();

      const optimistic = mergeLocalAndCloudOptimistic(
        session.pinnedSuids,
        session.frequencyScores || {},
        session.searchHistory,
        cloudPrefPage,
        cloudPrefSort,
        cloudPrefCampus,
        pendingGuest
      );

      defaultStartPageRef.current = optimistic.defaultPage;
      defaultSortModeRef.current = optimistic.defaultSort;
      defaultCampusModeRef.current = optimistic.defaultCampus;
      pinnedSuidsRef.current = optimistic.pinnedSuids;
      frequencyScoresRef.current = optimistic.frequencyScores;
      searchHistoryRef.current = optimistic.searchHistory;

      setStoredAuthToken(session.token);
      setStoredDefaultStartPage(optimistic.defaultPage);
      clearLegacyLocalSearchHistory();
      authTokenRef.current = session.token;
      currentUserRef.current = session.user;
      setAuthToken(session.token);
      setCurrentUser(session.user);
      setDefaultStartPage(optimistic.defaultPage);
      setDefaultSortMode(optimistic.defaultSort);
      setDefaultCampusMode(optimistic.defaultCampus);

      setPinnedSuids(optimistic.pinnedSuids);
      setSortPinnedSuids(optimistic.pinnedSuids);
      setFrequencyScores(optimistic.frequencyScores);
      setFreqSortSnapshot(optimistic.frequencyScores);
      setSearchHistory(optimistic.searchHistory);
      onSyncInitialPage(optimistic.defaultPage);
      onSyncPreferredSort(optimistic.defaultSort, false);
      onSyncPreferredCampus(optimistic.defaultCampus, false);
      saveCachedCloudSnapshot(optimistic);
      onScheduleLazyFlush();

      if (pendingGuest) {
        void syncLocalActivityToCloudApi(session.token, pendingGuest)
          .then((synced) => {
            clearSyncedGuestActivity();
            const syncedPage: StartPageMode = synced.defaultPage === 'map' ? 'map' : 'home';
            const syncedSort: SortMode =
              synced.defaultSort === 'alphabetical' || synced.defaultSort === 'frequency'
                ? synced.defaultSort
                : 'distance';
            const syncedCampus: DefaultCampusMode =
              synced.defaultCampus === 'nh' || synced.defaultCampus === 'wc'
                ? synced.defaultCampus
                : 'distance';
            const syncedScores = synced.frequencyScores || {};

            defaultStartPageRef.current = syncedPage;
            defaultSortModeRef.current = syncedSort;
            defaultCampusModeRef.current = syncedCampus;
            pinnedSuidsRef.current = synced.pinnedSuids;
            frequencyScoresRef.current = syncedScores;
            searchHistoryRef.current = synced.searchHistory;

            setDefaultStartPage(syncedPage);
            setDefaultSortMode(syncedSort);
            setDefaultCampusMode(syncedCampus);
            setStoredDefaultStartPage(syncedPage);
            setPinnedSuids(synced.pinnedSuids);
            setSortPinnedSuids(synced.pinnedSuids);
            setFrequencyScores(syncedScores);
            setFreqSortSnapshot(syncedScores);
            setSearchHistory(synced.searchHistory);
            onSyncInitialPage(syncedPage);
            onSyncPreferredSort(syncedSort, false);
            onSyncPreferredCampus(syncedCampus, false);
            saveCachedCloudSnapshot({
              pinnedSuids: synced.pinnedSuids,
              frequencyScores: syncedScores,
              searchHistory: synced.searchHistory,
              defaultPage: syncedPage,
              defaultSort: syncedSort,
              defaultCampus: syncedCampus,
            });
            onScheduleLazyFlush();
          })
          .catch(() => {
            // 若瞬时网络波动失败，保留本地 guest 数据在下次会话校验时自动补同步
          });
      }
    },
    [onScheduleLazyFlush, onSyncInitialPage, onSyncPreferredSort, onSyncPreferredCampus]
  );

  // 退出登录：彻底剥离云端账号缓存，切换回干净的本地访客模式（避免账号数据残留或污染下一位登录账号）
  const handleLogout = useCallback(() => {
    setStoredAuthToken(null);
    setStoredDefaultStartPage(null);
    saveCachedCloudSnapshot(null);
    clearLegacyLocalSearchHistory();
    authTokenRef.current = null;
    currentUserRef.current = null;
    setAuthToken(null);
    setCurrentUser(null);

    const guestPage = getGuestExplicitDefaultPage() ?? 'home';
    const guestSort = getGuestExplicitDefaultSort() ?? 'distance';
    const guestCampus = getGuestExplicitDefaultCampus() ?? 'distance';
    const guestPins = getGuestPinnedSuids();
    const guestFreq = getGuestEffectiveFreqScores();
    const guestHistory = getGuestSearchHistory();

    defaultStartPageRef.current = guestPage;
    defaultSortModeRef.current = guestSort;
    defaultCampusModeRef.current = guestCampus;
    pinnedSuidsRef.current = guestPins;
    frequencyScoresRef.current = guestFreq;
    searchHistoryRef.current = guestHistory;

    setDefaultStartPage(guestPage);
    setDefaultSortMode(guestSort);
    setDefaultCampusMode(guestCampus);
    setSearchHistory(guestHistory);
    setPinnedSuids(guestPins);
    setSortPinnedSuids(guestPins);
    setFrequencyScores(guestFreq);
    setFreqSortSnapshot(guestFreq);

    onSyncPreferredSort(guestSort, false);
    onSyncPreferredCampus(guestCampus, false);
    if (Object.keys(guestFreq).length === 0) {
      onFallbackSortFromFrequency();
    }
    onScheduleLazyFlush();
  }, [
    onFallbackSortFromFrequency,
    onSyncPreferredSort,
    onSyncPreferredCampus,
    onScheduleLazyFlush,
  ]);

  const handleChangeDefaultStartPage = useCallback(
    (nextMode: StartPageMode) => {
      setDefaultStartPage(nextMode);
      defaultStartPageRef.current = nextMode;

      if (authToken && currentUser) {
        setStoredDefaultStartPage(nextMode);
        persistCloudMirror({ defaultPage: nextMode });
        void updateUserPreferencesApi(authToken, { defaultPage: nextMode })
          .then((saved) => {
            setDefaultStartPage(saved.defaultPage);
            defaultStartPageRef.current = saved.defaultPage;
            setStoredDefaultStartPage(saved.defaultPage);
            persistCloudMirror({ defaultPage: saved.defaultPage });
          })
          .catch(() => {});
        return;
      }

      // 未登录用户：显式持久化在本地访客配置，刷新即刻生效并在登录后自动上传云端
      saveGuestExplicitDefaultPage(nextMode);
    },
    [authToken, currentUser, persistCloudMirror]
  );

  const handleChangeDefaultSortMode = useCallback(
    (nextSort: SortMode) => {
      setDefaultSortMode(nextSort);
      defaultSortModeRef.current = nextSort;
      onSyncPreferredSort(nextSort, true);

      if (authToken && currentUser) {
        persistCloudMirror({ defaultSort: nextSort });
        void updateUserPreferencesApi(authToken, { defaultSort: nextSort })
          .then((saved) => {
            setDefaultSortMode(saved.defaultSort);
            defaultSortModeRef.current = saved.defaultSort;
            persistCloudMirror({ defaultSort: saved.defaultSort });
          })
          .catch(() => {});
        return;
      }

      saveGuestExplicitDefaultSort(nextSort);
    },
    [authToken, currentUser, persistCloudMirror, onSyncPreferredSort]
  );

  const handleChangeDefaultCampusMode = useCallback(
    (nextCampus: DefaultCampusMode) => {
      setDefaultCampusMode(nextCampus);
      defaultCampusModeRef.current = nextCampus;
      onSyncPreferredCampus(nextCampus, true);

      if (authToken && currentUser) {
        persistCloudMirror({ defaultCampus: nextCampus });
        void updateUserPreferencesApi(authToken, { defaultCampus: nextCampus })
          .then((saved) => {
            setDefaultCampusMode(saved.defaultCampus);
            defaultCampusModeRef.current = saved.defaultCampus;
            persistCloudMirror({ defaultCampus: saved.defaultCampus });
          })
          .catch(() => {});
        return;
      }

      saveGuestExplicitDefaultCampus(nextCampus);
    },
    [authToken, currentUser, persistCloudMirror, onSyncPreferredCampus]
  );

  const trackUsage = useCallback(
    (suids: string[], action: UsageActionType) => {
      if (suids.length === 0) return;

      if (authToken && currentUser) {
        void reportPileUsage(authToken, suids, action)
          .then((nextScores) => {
            setFrequencyScores(nextScores);
            frequencyScoresRef.current = nextScores;
            persistCloudMirror({ frequencyScores: nextScores });
          })
          .catch(() => {});
        return;
      }

      // 未登录用户：在浏览器 localStorage 中执行完全同构的 14 天指数半衰期频率累加
      const localScores = recordGuestPileUsage(suids, action);
      setFrequencyScores(localScores);
      frequencyScoresRef.current = localScores;
    },
    [authToken, currentUser, persistCloudMirror]
  );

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

      if (authToken && currentUser) {
        persistCloudMirror({ searchHistory: nextHistory });
      } else {
        saveGuestSearchHistory(nextHistory);
      }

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

      if (authToken && currentUser) {
        void addRemoteSearchHistory(authToken, targetCampus, kw)
          .then((remote) => {
            searchHistoryRef.current = remote;
            setSearchHistory(remote);
            persistCloudMirror({ searchHistory: remote });
          })
          .catch(() => {});
      }
    },
    [authToken, currentUser, trackUsage, persistCloudMirror]
  );

  const handleDeleteSearchKeyword = useCallback(
    (targetCampus: CampusCode, kw: string) => {
      const prev = searchHistoryRef.current;
      const nextHistory: CampusSearchHistory = {
        ...prev,
        [targetCampus]: prev[targetCampus].filter((item) => item !== kw),
      };
      searchHistoryRef.current = nextHistory;
      setSearchHistory(nextHistory);

      if (authToken && currentUser) {
        persistCloudMirror({ searchHistory: nextHistory });
        void removeRemoteSearchHistory(authToken, targetCampus, kw)
          .then((remote) => {
            searchHistoryRef.current = remote;
            setSearchHistory(remote);
            persistCloudMirror({ searchHistory: remote });
          })
          .catch(() => {});
        return;
      }

      saveGuestSearchHistory(nextHistory);
    },
    [authToken, currentUser, persistCloudMirror]
  );

  const handleClearSearchHistory = useCallback(async () => {
    const empty: CampusSearchHistory = { nh: [], wc: [] };
    searchHistoryRef.current = empty;
    setSearchHistory(empty);

    if (authToken && currentUser) {
      persistCloudMirror({ searchHistory: empty });
      try {
        await clearSearchHistoryOnlyApi(authToken);
      } catch {
        // ignore
      }
      return;
    }

    saveGuestSearchHistory(empty);
  }, [authToken, currentUser, persistCloudMirror]);

  const handleClearFrequencyRecords = useCallback(async () => {
    if (clearingFreq) return;
    setClearingFreq(true);
    setFrequencyScores({});
    setFreqSortSnapshot({});
    frequencyScoresRef.current = {};
    lastInspectReportMapRef.current.clear();
    lastMapGroupReportRef.current.clear();

    try {
      if (authToken && currentUser) {
        await clearFrequencyRecordsOnlyApi(authToken);
        persistCloudMirror({ frequencyScores: {} });
      } else {
        clearGuestFrequencyRecords();
      }
      setFreqClearedFlash(true);
      window.setTimeout(() => setFreqClearedFlash(false), 1400);
    } catch {
      // ignore
    } finally {
      setClearingFreq(false);
    }
  }, [authToken, currentUser, clearingFreq, persistCloudMirror]);

  const snapshotFrequencyOrder = useCallback(() => {
    if (!authTokenRef.current || !currentUserRef.current) {
      const freshGuestScores = getGuestEffectiveFreqScores();
      setFrequencyScores(freshGuestScores);
      frequencyScoresRef.current = freshGuestScores;
      setFreqSortSnapshot(freshGuestScores);
      return;
    }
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

      // 未登录用户：直接通过浏览器本地持久化置顶/取消置顶
      if (!authToken || !currentUser) {
        const nextPinned = toggleGuestPinnedPile(suid, currentlyPinned);
        applyNewPinnedList(nextPinned, suid, currentlyPinned);
        return;
      }

      setPinBusy(true);
      try {
        const nextPinned = currentlyPinned
          ? await unpinChargingPile(authToken, suid)
          : await pinChargingPile(authToken, suid);
        persistCloudMirror({ pinnedSuids: nextPinned });
        applyNewPinnedList(nextPinned, suid, currentlyPinned);
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) {
          handleLogout();
          onOpenAuthMenu();
        } else {
          onNotice(err instanceof Error ? err.message : '置顶操作失败');
        }
      } finally {
        setPinBusy(false);
      }
    },
    [
      authToken,
      currentUser,
      pinBusy,
      applyNewPinnedList,
      persistCloudMirror,
      handleLogout,
      onOpenAuthMenu,
      onNotice,
    ]
  );

  const handlePinMove = useCallback(
    async (suid: string, direction: 'up' | 'down') => {
      if (pinBusy) return;

      // 未登录用户：在浏览器本地持久化置顶序列中按同校区上移/下移
      if (!authToken || !currentUser) {
        const nextPinned = moveGuestPinnedPile(
          suid,
          direction,
          (s) => catalogMapRef.current.get(s)?.campusCode ?? null
        );
        pinnedSuidsRef.current = nextPinned;
        setPinnedSuids(nextPinned);
        setSortPinnedSuids(nextPinned);
        onScheduleLazyFlush();
        return;
      }

      setPinBusy(true);
      try {
        const nextPinned = await movePinnedChargingPile(authToken, suid, direction);
        pinnedSuidsRef.current = nextPinned;
        setPinnedSuids(nextPinned);
        setSortPinnedSuids(nextPinned);
        persistCloudMirror({ pinnedSuids: nextPinned });
        onScheduleLazyFlush();
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) {
          handleLogout();
        }
      } finally {
        setPinBusy(false);
      }
    },
    [authToken, currentUser, pinBusy, persistCloudMirror, onScheduleLazyFlush, handleLogout]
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
