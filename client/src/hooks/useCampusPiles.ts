import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchPileCatalog,
  fetchPileNodes,
  requestUserLocationOnce,
  subscribeUserLocation,
  UserCoordinates,
} from '../api';
import {
  CampusCode,
  ChargingPileItem,
  DefaultCampusMode,
  PileCatalogBrief,
  SortMode,
} from '../types';
import { emitTelemetryBehavior } from '../utils/telemetry';

export const INITIAL_RENDER_SLICE = 16;

interface UseCampusPilesOptions {
  activePage: 'home' | 'map' | 'help';
  isDesktopRef: React.MutableRefObject<boolean>;
  onResetForCampusSwitch: () => void;
  onScheduleLazyFlush: () => void;
  onSnapshotFrequencyOrder: () => void;
  onFlushDeferredPinOrder: () => void;
  onCampusClearedUi: (renderSlice: number) => void;
  onSortChangedUi: (renderSlice: number) => void;
  onRenderSliceChange: (slice: number) => void;
}

/**
 * 校区充电桩列表加载、GPS 定位排序与全校目录按需缓存 Hook：
 * - 使用 AbortController + 单调序号彻底杜绝快速切校区或延迟定位覆盖最新状态的竞态；
 * - 全校目录（/api/piles/catalog）仅在打开菜单或存在跨校区置顶桩时按需拉取，减少首屏冷启动请求。
 */
export function useCampusPiles({
  activePage,
  isDesktopRef,
  onResetForCampusSwitch,
  onScheduleLazyFlush,
  onSnapshotFrequencyOrder,
  onFlushDeferredPinOrder,
  onCampusClearedUi,
  onSortChangedUi,
  onRenderSliceChange,
}: UseCampusPilesOptions) {
  const [campus, setCampus] = useState<CampusCode>('nh');
  const [sortBy, setSortBy] = useState<SortMode>('alphabetical');
  const [piles, setPiles] = useState<ChargingPileItem[]>([]);
  const [catalogBriefs, setCatalogBriefs] = useState<PileCatalogBrief[]>([]);
  const [userCoords, setUserCoords] = useState<UserCoordinates | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isLocatingSort, setIsLocatingSort] = useState(false);
  const [sortNotice, setSortNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const coordsRef = useRef<UserCoordinates | null>(null);
  const campusRef = useRef<CampusCode>('nh');
  const hasBootedCampusRef = useRef(false);
  const loadedStatusesCampusRef = useRef<CampusCode | null>(null);
  const hasManualCampusChoiceRef = useRef(false);
  const manualSortChoiceRef = useRef<SortMode | null>(null);
  const preferredSortRef = useRef<SortMode>('distance');
  const preferredCampusRef = useRef<DefaultCampusMode>('distance');
  const sortNoticeTimerRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const catalogLoadedRef = useRef(false);
  const catalogInflightRef = useRef(false);

  const onResetRef = useRef(onResetForCampusSwitch);
  onResetRef.current = onResetForCampusSwitch;
  const onLazyFlushRef = useRef(onScheduleLazyFlush);
  onLazyFlushRef.current = onScheduleLazyFlush;
  const onSnapshotFreqRef = useRef(onSnapshotFrequencyOrder);
  onSnapshotFreqRef.current = onSnapshotFrequencyOrder;
  const onFlushPinRef = useRef(onFlushDeferredPinOrder);
  onFlushPinRef.current = onFlushDeferredPinOrder;
  const onCampusClearedUiRef = useRef(onCampusClearedUi);
  onCampusClearedUiRef.current = onCampusClearedUi;
  const onSortChangedUiRef = useRef(onSortChangedUi);
  onSortChangedUiRef.current = onSortChangedUi;
  const onRenderSliceChangeRef = useRef(onRenderSliceChange);
  onRenderSliceChangeRef.current = onRenderSliceChange;

  useEffect(() => {
    return () => {
      if (sortNoticeTimerRef.current !== null) {
        window.clearTimeout(sortNoticeTimerRef.current);
      }
      loadAbortRef.current?.abort();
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

  const ensureCatalogLoaded = useCallback(() => {
    if (catalogLoadedRef.current || catalogInflightRef.current) return;
    catalogInflightRef.current = true;
    void fetchPileCatalog()
      .then((items) => {
        catalogLoadedRef.current = true;
        setCatalogBriefs(items);
      })
      .catch(() => {})
      .finally(() => {
        catalogInflightRef.current = false;
      });
  }, []);

  const resolveAutoTargetCampus = useCallback((): CampusCode | 'auto' => {
    const pref = preferredCampusRef.current;
    return pref === 'nh' || pref === 'wc' ? pref : 'auto';
  }, []);

  const loadCampusFlow = useCallback(
    async (opts: { targetCampus: CampusCode | 'auto'; acquireLocation: boolean }) => {
      const seq = ++loadSeqRef.current;
      loadAbortRef.current?.abort();
      const ac = new AbortController();
      loadAbortRef.current = ac;

      const isFirstLoad = loadedStatusesCampusRef.current === null;
      if (isFirstLoad) {
        setIsInitialLoading(true);
      }
      setErrorMsg(null);

      try {
        let coords = coordsRef.current;
        if (opts.acquireLocation) {
          coords = await requestUserLocationOnce({
            signal: ac.signal,
            onLateUpdate: (lateCoords) => {
              if (ac.signal.aborted || seq !== loadSeqRef.current) return;
              coordsRef.current = lateCoords;
              setUserCoords(lateCoords);
              const desiredCampus: CampusCode | 'auto' = hasManualCampusChoiceRef.current
                ? campusRef.current
                : resolveAutoTargetCampus();
              void fetchPileNodes(desiredCampus, lateCoords, ac.signal)
                .then((lateResp) => {
                  if (ac.signal.aborted || seq !== loadSeqRef.current) return;
                  const lateCampusChanged =
                    loadedStatusesCampusRef.current !== null &&
                    loadedStatusesCampusRef.current !== lateResp.campus;
                  campusRef.current = lateResp.campus;
                  setCampus(lateResp.campus);
                  setPiles(lateResp.piles);
                  if (!manualSortChoiceRef.current && preferredSortRef.current === 'distance') {
                    setSortBy(lateResp.sortBy);
                  }
                  onRenderSliceChangeRef.current(
                    isDesktopRef.current ? 32 : INITIAL_RENDER_SLICE
                  );
                  if (lateCampusChanged) {
                    loadedStatusesCampusRef.current = lateResp.campus;
                    onResetRef.current();
                  }
                  onLazyFlushRef.current();
                })
                .catch(() => {});
            },
          });
          if (ac.signal.aborted || seq !== loadSeqRef.current) return;
          if (coords) {
            coordsRef.current = coords;
            setUserCoords(coords);
          }
        }

        const resolvedTarget: CampusCode | 'auto' =
          opts.targetCampus === 'auto' ? resolveAutoTargetCampus() : opts.targetCampus;
        const resp = await fetchPileNodes(resolvedTarget, coords, ac.signal);
        if (ac.signal.aborted || seq !== loadSeqRef.current) return;

        const campusChanged = loadedStatusesCampusRef.current !== resp.campus;
        loadedStatusesCampusRef.current = resp.campus;

        campusRef.current = resp.campus;
        setCampus(resp.campus);
        setPiles(resp.piles);
        onSnapshotFreqRef.current();

        const targetSortChoice = manualSortChoiceRef.current ?? preferredSortRef.current;
        if (targetSortChoice === 'alphabetical') {
          setSortBy('alphabetical');
        } else if (targetSortChoice === 'frequency') {
          setSortBy('frequency');
        } else {
          setSortBy(resp.sortBy);
        }
        onRenderSliceChangeRef.current(isDesktopRef.current ? 32 : INITIAL_RENDER_SLICE);

        if (campusChanged) {
          onResetRef.current();
        }
        onLazyFlushRef.current();
      } catch (err) {
        if (ac.signal.aborted || seq !== loadSeqRef.current) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setErrorMsg('充电桩列表加载失败，请点击右下角刷新重试');
      } finally {
        if (seq === loadSeqRef.current) {
          setIsInitialLoading(false);
        }
      }
    },
    [isDesktopRef, resolveAutoTargetCampus]
  );

  // 首屏初始化加载
  useEffect(() => {
    if (hasBootedCampusRef.current) return;
    hasBootedCampusRef.current = true;
    void loadCampusFlow({ targetCampus: 'auto', acquireLocation: true });
  }, [loadCampusFlow]);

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

  const handleSyncPreferredSort = useCallback((prefSort: SortMode, fromMenuToggle = false) => {
    preferredSortRef.current = prefSort;
    if (fromMenuToggle) {
      manualSortChoiceRef.current = null;
    }
    if (!fromMenuToggle && manualSortChoiceRef.current !== null) {
      return;
    }
    if (prefSort === 'frequency') {
      if (fromMenuToggle) {
        onSnapshotFreqRef.current();
      }
      setSortBy('frequency');
    } else if (prefSort === 'alphabetical') {
      setSortBy('alphabetical');
    } else {
      setSortBy(coordsRef.current ? 'distance' : 'alphabetical');
    }
    onLazyFlushRef.current();
  }, []);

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
          onCampusClearedUiRef.current(isDesktopRef.current ? 32 : INITIAL_RENDER_SLICE);
          void loadCampusFlow({ targetCampus: prefCampus, acquireLocation: false });
        }
      } else if (fromMenuToggle && coordsRef.current) {
        void loadCampusFlow({ targetCampus: 'auto', acquireLocation: false });
      }
    },
    [isDesktopRef, loadCampusFlow]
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

  const sortByRef = useRef(sortBy);
  sortByRef.current = sortBy;
  const isLocatingSortRef = useRef(isLocatingSort);
  isLocatingSortRef.current = isLocatingSort;

  const handleSelectSort = useCallback(
    async (mode: SortMode) => {
      if (isLocatingSortRef.current) return;
      onFlushPinRef.current();

      const sliceSize = isDesktopRef.current ? 32 : INITIAL_RENDER_SLICE;

      if (mode === 'frequency') {
        manualSortChoiceRef.current = 'frequency';
        onSnapshotFreqRef.current();
        setSortBy('frequency');
        emitTelemetryBehavior({ eventType: 'switch_sort', channel: 'frequency' });
        onSortChangedUiRef.current(sliceSize);
        onLazyFlushRef.current();
        return;
      }

      if (mode === 'alphabetical') {
        manualSortChoiceRef.current = 'alphabetical';
        if (sortByRef.current !== 'alphabetical') {
          setSortBy('alphabetical');
          emitTelemetryBehavior({ eventType: 'switch_sort', channel: 'alphabetical' });
          onSortChangedUiRef.current(sliceSize);
          onLazyFlushRef.current();
        }
        return;
      }

      manualSortChoiceRef.current = 'distance';
      if (coordsRef.current) {
        if (sortByRef.current !== 'distance') {
          setSortBy('distance');
          emitTelemetryBehavior({ eventType: 'switch_sort', channel: 'distance' });
          onSortChangedUiRef.current(sliceSize);
          onLazyFlushRef.current();
        }
        return;
      }

      isLocatingSortRef.current = true;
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
        onSortChangedUiRef.current(sliceSize);
        onLazyFlushRef.current();
      } catch {
        flashSortNotice('定位排序请求失败');
      } finally {
        isLocatingSortRef.current = false;
        setIsLocatingSort(false);
      }
    },
    [isDesktopRef, flashSortNotice]
  );

  const refreshLocationSilently = useCallback(() => {
    void requestUserLocationOnce({ fastRenderBudgetMs: 4000 }).then((freshCoords) => {
      if (freshCoords) {
        coordsRef.current = freshCoords;
        setUserCoords(freshCoords);
      }
    });
  }, []);

  return {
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
  };
}
