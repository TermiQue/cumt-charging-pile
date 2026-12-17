import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchLazyPileStatuses } from '../api';
import { ChargingPileItem, PileLiveStatus } from '../types';

const LAZY_BATCH_MAX = 14;
const HEARTBEAT_INTERVAL_MS = 20000;
const MAX_CONCURRENT_BATCHES = 2;

interface UsePileStatusLoaderOptions {
  activePage: 'home' | 'map' | 'help';
  menuExpanded: boolean;
  isDesktop: boolean;
  isInitialLoading: boolean;
  piles: ChargingPileItem[];
  expandedSuid: string | null;
  mapFocusSuidsRef: React.MutableRefObject<string[]>;
}

/**
 * 充电桩按需懒加载、并行分批与 20s 心跳轮询引擎：
 * 1. 校区切换时同步清空 nearSuids / visibleSuids 并递增 generation，彻底修复跨校区旧桩泄漏与回写污染；
 * 2. 2 路并发批次拉取取代串行瀑布流，大幅缩短全校区地图与手动刷新等待时间；
 * 3. 20s 心跳基于 Ref 读取最新展开桩，展开/收起不再重置定时器。
 */
export function usePileStatusLoader({
  activePage,
  menuExpanded,
  isDesktop,
  isInitialLoading,
  piles,
  expandedSuid,
  mapFocusSuidsRef,
}: UsePileStatusLoaderOptions) {
  const [statuses, setStatuses] = useState<Record<string, PileLiveStatus>>({});
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const campusGenRef = useRef(0);
  const nearSuidsRef = useRef<Set<string>>(new Set());
  const visibleSuidsRef = useRef<Set<string>>(new Set());
  const queriedSuidsRef = useRef<Set<string>>(new Set());
  const inflightSuidsRef = useRef<Set<string>>(new Set());
  const activeBatchesRef = useRef(0);
  const lazyTimerRef = useRef<number | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);

  const activePageRef = useRef(activePage);
  activePageRef.current = activePage;
  const menuExpandedRef = useRef(menuExpanded);
  menuExpandedRef.current = menuExpanded;
  const expandedSuidRef = useRef(expandedSuid);
  expandedSuidRef.current = expandedSuid;
  const pilesRef = useRef(piles);
  pilesRef.current = piles;

  useEffect(() => {
    return () => {
      if (lazyTimerRef.current !== null) window.clearTimeout(lazyTimerRef.current);
      batchAbortRef.current?.abort();
    };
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

  const flushLazyStatusQueue = useCallback(() => {
    const gen = campusGenRef.current;

    const launchNextBatch = () => {
      if (gen !== campusGenRef.current) return;
      while (activeBatchesRef.current < MAX_CONCURRENT_BATCHES) {
        const pending: string[] = [];
        nearSuidsRef.current.forEach((suid) => {
          if (!queriedSuidsRef.current.has(suid) && !inflightSuidsRef.current.has(suid)) {
            pending.push(suid);
          }
        });
        if (pending.length === 0) return;

        const batch = pending.slice(0, LAZY_BATCH_MAX);
        batch.forEach((s) => inflightSuidsRef.current.add(s));
        activeBatchesRef.current += 1;

        const signal = batchAbortRef.current?.signal;
        void fetchLazyPileStatuses(batch, { trigger: 'lazy', signal })
          .then((result) => {
            if (gen !== campusGenRef.current) return;
            batch.forEach((s) => {
              inflightSuidsRef.current.delete(s);
              queriedSuidsRef.current.add(s);
            });
            setStatuses((prev) => ({ ...prev, ...result }));
            recordStatusTimestamp(result);
          })
          .catch(() => {
            if (gen === campusGenRef.current) {
              batch.forEach((s) => inflightSuidsRef.current.delete(s));
            }
          })
          .finally(() => {
            activeBatchesRef.current = Math.max(0, activeBatchesRef.current - 1);
            if (gen === campusGenRef.current) {
              launchNextBatch();
            }
          });
      }
    };

    launchNextBatch();
  }, [recordStatusTimestamp]);

  const scheduleLazyFlush = useCallback(() => {
    if (lazyTimerRef.current !== null) {
      window.clearTimeout(lazyTimerRef.current);
    }
    lazyTimerRef.current = window.setTimeout(() => {
      lazyTimerRef.current = null;
      flushLazyStatusQueue();
    }, 60);
  }, [flushLazyStatusQueue]);

  /**
   * 校区切换时彻底重置全部观察集合、在途请求与状态映射，防止旧校区桩号被重新拉取或回写污染
   */
  const resetForCampusSwitch = useCallback(() => {
    campusGenRef.current += 1;
    if (lazyTimerRef.current !== null) {
      window.clearTimeout(lazyTimerRef.current);
      lazyTimerRef.current = null;
    }
    batchAbortRef.current?.abort();
    batchAbortRef.current = new AbortController();
    nearSuidsRef.current.clear();
    visibleSuidsRef.current.clear();
    queriedSuidsRef.current.clear();
    inflightSuidsRef.current.clear();
    activeBatchesRef.current = 0;
    setLastUpdatedAt(null);
    setStatuses({});
  }, []);

  const handleObserveChange = useCallback(
    (suid: string, isNear: boolean, isStrictlyVisible: boolean) => {
      if (isNear) nearSuidsRef.current.add(suid);
      else nearSuidsRef.current.delete(suid);

      if (isStrictlyVisible) visibleSuidsRef.current.add(suid);
      else visibleSuidsRef.current.delete(suid);

      if (isNear && !queriedSuidsRef.current.has(suid) && !inflightSuidsRef.current.has(suid)) {
        scheduleLazyFlush();
      }
    },
    [scheduleLazyFlush]
  );

  const enqueueSuidIfNeeded = useCallback(
    (suid: string) => {
      if (!queriedSuidsRef.current.has(suid) && !inflightSuidsRef.current.has(suid)) {
        nearSuidsRef.current.add(suid);
        scheduleLazyFlush();
      }
    },
    [scheduleLazyFlush]
  );

  // 地图模式或 PC 桌面端右侧展示校区组团概览图时，渐进补齐当前校区状态点颜色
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

  // 稳定 20s 心跳：不因展开/收起行而重置定时器，同时覆盖地图模式聚焦桩
  useEffect(() => {
    const timer = window.setInterval(async () => {
      const page = activePageRef.current;
      if (
        document.visibilityState !== 'visible' ||
        (page !== 'home' && page !== 'map') ||
        menuExpandedRef.current
      ) {
        return;
      }

      const combined = new Set<string>(visibleSuidsRef.current);
      if (page === 'home' && expandedSuidRef.current) {
        combined.add(expandedSuidRef.current);
      } else if (page === 'map') {
        for (const s of mapFocusSuidsRef.current) combined.add(s);
        if (combined.size === 0) {
          for (const p of pilesRef.current.slice(0, LAZY_BATCH_MAX)) {
            combined.add(p.suid);
          }
        }
      }

      const activeTargets = Array.from(combined).slice(0, LAZY_BATCH_MAX);
      if (activeTargets.length === 0) return;

      const gen = campusGenRef.current;
      try {
        const fresh = await fetchLazyPileStatuses(activeTargets, {
          force: false,
          trigger: 'heartbeat',
          signal: batchAbortRef.current?.signal,
        });
        if (gen !== campusGenRef.current) return;
        setStatuses((prev) => ({ ...prev, ...fresh }));
        recordStatusTimestamp(fresh);
      } catch {
        // ignore transient heartbeat failure
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [mapFocusSuidsRef, recordStatusTimestamp]);

  const refreshActivePiles = useCallback(
    async (visibleFallbackSuids: string[]): Promise<void> => {
      const gen = campusGenRef.current;
      const curPiles = pilesRef.current;
      let targets: string[];
      if (activePageRef.current === 'map' || isDesktop) {
        targets = curPiles.map((p) => p.suid);
      } else {
        const activeSet = new Set<string>(visibleSuidsRef.current);
        if (expandedSuidRef.current) activeSet.add(expandedSuidRef.current);
        nearSuidsRef.current.forEach((s) => activeSet.add(s));
        targets = Array.from(activeSet);
        if (targets.length === 0) {
          targets = visibleFallbackSuids.slice(0, LAZY_BATCH_MAX);
        }
      }

      queriedSuidsRef.current.clear();
      inflightSuidsRef.current.clear();
      setStatuses({});
      setIsRefreshing(true);

      const minVisualClearDelay = new Promise<void>((resolve) => {
        window.setTimeout(resolve, 220);
      });

      const chunks: string[][] = [];
      for (let i = 0; i < targets.length; i += LAZY_BATCH_MAX) {
        chunks.push(targets.slice(i, i + LAZY_BATCH_MAX));
      }

      try {
        let cursor = 0;
        const worker = async () => {
          while (cursor < chunks.length && gen === campusGenRef.current) {
            const idx = cursor++;
            const chunk = chunks[idx];
            chunk.forEach((s) => queriedSuidsRef.current.add(s));
            const [fresh] = await Promise.all([
              fetchLazyPileStatuses(chunk, {
                force: true,
                trigger: 'manual',
                signal: batchAbortRef.current?.signal,
              }),
              idx === 0 ? minVisualClearDelay : Promise.resolve(),
            ]);
            if (gen !== campusGenRef.current) return;
            setStatuses((prev) => ({ ...prev, ...fresh }));
            recordStatusTimestamp(fresh);
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(MAX_CONCURRENT_BATCHES, chunks.length) }, () => worker())
        );
      } finally {
        setIsRefreshing(false);
      }
    },
    [isDesktop, recordStatusTimestamp]
  );

  return {
    statuses,
    lastUpdatedAt,
    isRefreshing,
    scheduleLazyFlush,
    resetForCampusSwitch,
    handleObserveChange,
    enqueueSuidIfNeeded,
    refreshActivePiles,
  };
}
