import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addRemoteSearchHistory,
  ApiRequestError,
  clearFrequencyRecordsOnlyApi,
  clearSearchHistoryOnlyApi,
  fetchCurrentSession,
  getLocalSearchHistory,
  getStoredAuthToken,
  getStoredDefaultStartPage,
  movePinnedChargingPile,
  pinChargingPile,
  removeRemoteSearchHistory,
  reportPileUsage,
  saveLocalSearchHistory,
  setStoredAuthToken,
  setStoredDefaultStartPage,
  unpinChargingPile,
  updateUserPreferencesApi,
} from '../api';
import {
  AuthSessionResponse,
  AuthUser,
  CampusCode,
  CampusSearchHistory,
  PileCatalogBrief,
  PinnedPileSummary,
  StartPageMode,
  UsageActionType,
} from '../types';
import { mergeCampusHistoryLists } from '../utils/pileUtils';
import { emitTelemetryBehavior } from '../utils/telemetry';

const MAX_SEARCH_HISTORY = 5;

interface UseAuthSessionOptions {
  catalogMap: Map<string, PileCatalogBrief>;
  activeExpandedSuid: string | null;
  menuExpanded: boolean;
  onSyncInitialPage: (prefPage: StartPageMode) => void;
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
  onScheduleLazyFlush,
  onOpenAuthMenu,
  onNotice,
  onFallbackSortFromFrequency,
  onScrollPinnedExpandedOnHome,
}: UseAuthSessionOptions) {
  const [authToken, setAuthToken] = useState<string | null>(() => getStoredAuthToken());
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [defaultStartPage, setDefaultStartPage] = useState<StartPageMode>(() =>
    getStoredDefaultStartPage()
  );

  const [pinnedSuids, setPinnedSuids] = useState<string[]>([]);
  const [sortPinnedSuids, setSortPinnedSuids] = useState<string[]>([]);
  const [pinBusy, setPinBusy] = useState(false);

  const [searchHistory, setSearchHistory] = useState<CampusSearchHistory>(() =>
    getLocalSearchHistory()
  );
  const [frequencyScores, setFrequencyScores] = useState<Record<string, number>>({});
  const [freqSortSnapshot, setFreqSortSnapshot] = useState<Record<string, number>>({});
  const [clearingFreq, setClearingFreq] = useState(false);
  const [freqClearedFlash, setFreqClearedFlash] = useState(false);

  const pinnedSuidsRef = useRef<string[]>([]);
  pinnedSuidsRef.current = pinnedSuids;

  const frequencyScoresRef = useRef<Record<string, number>>({});
  frequencyScoresRef.current = frequencyScores;

  const activeExpandedSuidRef = useRef<string | null>(activeExpandedSuid);
  activeExpandedSuidRef.current = activeExpandedSuid;
  const prevActiveExpandedRef = useRef<string | null>(null);
  const deferredPinSyncTimerRef = useRef<number | null>(null);

  const lastInspectReportMapRef = useRef<Map<string, number>>(new Map());
  const lastMapGroupReportRef = useRef<Map<string, number>>(new Map());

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

  // 页面启动恢复登录态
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
        onSyncInitialPage(prefPage);

        setPinnedSuids(res.pinnedSuids);
        setSortPinnedSuids(res.pinnedSuids);
        setFrequencyScores(res.frequencyScores || {});
        setFreqSortSnapshot(res.frequencyScores || {});
        setSearchHistory((localPrev) => {
          const merged: CampusSearchHistory = {
            nh: mergeCampusHistoryLists(res.searchHistory?.nh || [], localPrev.nh, MAX_SEARCH_HISTORY),
            wc: mergeCampusHistoryLists(res.searchHistory?.wc || [], localPrev.wc, MAX_SEARCH_HISTORY),
          };
          saveLocalSearchHistory(merged);
          return merged;
        });
        onScheduleLazyFlush();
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
  }, [onScheduleLazyFlush, onSyncInitialPage]);

  const handleAuthSuccess = useCallback(
    (session: AuthSessionResponse) => {
      const prefPage: StartPageMode = session.defaultPage === 'map' ? 'map' : 'home';
      setStoredAuthToken(session.token);
      setStoredDefaultStartPage(prefPage);
      setAuthToken(session.token);
      setCurrentUser(session.user);
      setDefaultStartPage(prefPage);
      onSyncInitialPage(prefPage);

      setPinnedSuids(session.pinnedSuids);
      setSortPinnedSuids(session.pinnedSuids);
      setFrequencyScores(session.frequencyScores || {});
      setFreqSortSnapshot(session.frequencyScores || {});
      setSearchHistory((localPrev) => {
        const merged: CampusSearchHistory = {
          nh: mergeCampusHistoryLists(session.searchHistory?.nh || [], localPrev.nh, MAX_SEARCH_HISTORY),
          wc: mergeCampusHistoryLists(session.searchHistory?.wc || [], localPrev.wc, MAX_SEARCH_HISTORY),
        };
        saveLocalSearchHistory(merged);
        return merged;
      });
      onScheduleLazyFlush();
    },
    [onScheduleLazyFlush, onSyncInitialPage]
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
    onFallbackSortFromFrequency();
  }, [onFallbackSortFromFrequency]);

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

      if (!authToken || !currentUser) return;
      trackUsage([suid], 'inspect_port');
    },
    [authToken, currentUser, trackUsage]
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

      if (!authToken || !currentUser) return;
      trackUsage(suids, 'map_group');
    },
    [authToken, currentUser, trackUsage]
  );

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

      if (matchedSuids && matchedSuids.length >= 1) {
        emitTelemetryBehavior({
          eventType: 'search_hit',
          targetSuid: matchedSuids[0],
          searchKeyword: kw,
          relatedSuids: matchedSuids.slice(0, 6),
        });
      }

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
    lastMapGroupReportRef.current.clear();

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

  const snapshotFrequencyOrder = useCallback(() => {
    setFreqSortSnapshot(frequencyScoresRef.current);
  }, []);

  const handlePinToggle = useCallback(
    async (suid: string, currentlyPinned: boolean) => {
      if (!authToken || !currentUser) {
        onOpenAuthMenu();
        return;
      }
      if (pinBusy) return;

      setPinBusy(true);
      try {
        const nextPinned = currentlyPinned
          ? await unpinChargingPile(authToken, suid)
          : await pinChargingPile(authToken, suid);
        setPinnedSuids(nextPinned);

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
      menuExpanded,
      onOpenAuthMenu,
      onScheduleLazyFlush,
      onScrollPinnedExpandedOnHome,
      handleLogout,
      onNotice,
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
        onScheduleLazyFlush();
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) {
          handleLogout();
        }
      } finally {
        setPinBusy(false);
      }
    },
    [authToken, currentUser, pinBusy, onScheduleLazyFlush, handleLogout]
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
