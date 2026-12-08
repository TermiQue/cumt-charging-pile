import React, { useCallback, useEffect, useRef, useState } from 'react';
import { fetchLazyPileStatuses, fetchPileNodes, requestUserLocationOnce, UserCoordinates } from './api';
import { MapPagePlaceholder } from './components/MapPagePlaceholder';
import { PileRow } from './components/PileRow';
import { TopNav } from './components/TopNav';
import { CampusCode, ChargingPileItem, PileLiveStatus } from './types';

const INITIAL_RENDER_SLICE = 16;
const RENDER_STEP = 16;
const LAZY_BATCH_MAX = 14;
const HEARTBEAT_INTERVAL_MS = 20000;

export const App: React.FC = () => {
  const [activePage, setActivePage] = useState<'home' | 'map'>('home');
  const [menuExpanded, setMenuExpanded] = useState(false);

  const [campus, setCampus] = useState<CampusCode>('nh');
  const [sortBy, setSortBy] = useState<'distance' | 'alphabetical'>('alphabetical');
  const [piles, setPiles] = useState<ChargingPileItem[]>([]);
  const [renderedCount, setRenderedCount] = useState(INITIAL_RENDER_SLICE);
  const [statuses, setStatuses] = useState<Record<string, PileLiveStatus>>({});
  const [expandedSuids, setExpandedSuids] = useState<Set<string>>(new Set());

  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const coordsRef = useRef<UserCoordinates | null>(null);
  const campusRef = useRef<CampusCode>('nh');
  const hasManualCampusChoiceRef = useRef(false);
  const nearSuidsRef = useRef<Set<string>>(new Set());
  const visibleSuidsRef = useRef<Set<string>>(new Set());
  const queriedSuidsRef = useRef<Set<string>>(new Set());
  const inflightSuidsRef = useRef<Set<string>>(new Set());
  const lazyTimerRef = useRef<number | null>(null);
  const bottomSentinelRef = useRef<HTMLDivElement | null>(null);

  // 合并执行懒加载状态请求（仅请求进入视口或预加载缓冲窗口且尚未加载的充电桩）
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
    } catch {
      batch.forEach((s) => inflightSuidsRef.current.delete(s));
    }

    // 若一次视口内还有剩余待预加载项，继续分批拉取
    if (pending.length > LAZY_BATCH_MAX) {
      lazyTimerRef.current = window.setTimeout(() => {
        void flushLazyStatusQueue();
      }, 90);
    }
  }, []);

  const scheduleLazyFlush = useCallback(() => {
    if (lazyTimerRef.current !== null) {
      window.clearTimeout(lazyTimerRef.current);
    }
    lazyTimerRef.current = window.setTimeout(() => {
      lazyTimerRef.current = null;
      void flushLazyStatusQueue();
    }, 80);
  }, [flushLazyStatusQueue]);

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

  // 首次进入或手动刷新流程：前端进入加载动画 -> 获取定位 -> 排序并下发节点列表 -> 按顺序懒渲染与懒请求
  const loadCampusFlow = useCallback(
    async (opts: { targetCampus: CampusCode | 'auto'; acquireLocation: boolean; manualForce: boolean }) => {
      if (opts.manualForce) setIsRefreshing(true);
      else setIsInitialLoading(true);
      setErrorMsg(null);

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
                  setSortBy(lateResp.sortBy);
                  setPiles(lateResp.piles);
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
        setSortBy(resp.sortBy);
        setPiles(resp.piles);
        setRenderedCount(INITIAL_RENDER_SLICE);

        if (opts.manualForce) {
          // 手动刷新：联动重新排序后，立即刷新当前可见与预加载的首屏节点
          queriedSuidsRef.current.clear();
          const immediateTargets = resp.piles
            .slice(0, Math.min(LAZY_BATCH_MAX, resp.piles.length))
            .map((p) => p.suid);
          immediateTargets.forEach((s) => queriedSuidsRef.current.add(s));
          const fresh = await fetchLazyPileStatuses(immediateTargets, {
            force: true,
            trigger: 'manual',
          });
          setStatuses((prev) => ({ ...prev, ...fresh }));
        } else {
          queriedSuidsRef.current.clear();
          setStatuses({});
        }
      } catch {
        setErrorMsg('充电桩列表加载失败，请点击右下角刷新重试');
      } finally {
        setIsInitialLoading(false);
        setIsRefreshing(false);
      }
    },
    []
  );

  // 首次进入网页：自动定位决定默认校区与距离排序
  useEffect(() => {
    void loadCampusFlow({ targetCampus: 'auto', acquireLocation: true, manualForce: false });
  }, [loadCampusFlow]);

  // 前端节点按顺序懒显示：滚动接近列表底部时追加渲染下一批节点
  useEffect(() => {
    const sentinel = bottomSentinelRef.current;
    if (!sentinel || renderedCount >= piles.length) return;

    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setRenderedCount((prev) => Math.min(piles.length, prev + RENDER_STEP));
        }
      },
      { rootMargin: '360px 0px' }
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [renderedCount, piles.length]);

  // 持续访问页面时维护心跳间隔刷新（仅当页面前台可见时触发，离开或切后台立即零请求）
  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (document.visibilityState !== 'visible' || activePage !== 'home' || menuExpanded) {
        return;
      }
      const activeTargets = Array.from(
        new Set([...Array.from(visibleSuidsRef.current), ...Array.from(expandedSuids)])
      ).slice(0, LAZY_BATCH_MAX);

      if (activeTargets.length === 0) return;
      try {
        const fresh = await fetchLazyPileStatuses(activeTargets, {
          force: false,
          trigger: 'heartbeat',
        });
        setStatuses((prev) => ({ ...prev, ...fresh }));
      } catch {
        // 心跳静默容错，不打断用户浏览
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [activePage, menuExpanded, expandedSuids]);

  const handleToggleExpand = useCallback((suid: string) => {
    setExpandedSuids((prev) => {
      const next = new Set(prev);
      if (next.has(suid)) {
        next.delete(suid);
      } else {
        next.add(suid);
      }
      return next;
    });
    // 若展开时尚未拉取详情，立即触发按需查询
    if (!queriedSuidsRef.current.has(suid) && !inflightSuidsRef.current.has(suid)) {
      nearSuidsRef.current.add(suid);
      scheduleLazyFlush();
    }
  }, [scheduleLazyFlush]);

  // 左下角文昌/南湖切换（不重复弹窗定位，复用首次进入或上次刷新获取的坐标排序）
  const handleSwitchCampus = () => {
    const nextCampus: CampusCode = campus === 'nh' ? 'wc' : 'nh';
    hasManualCampusChoiceRef.current = true;
    campusRef.current = nextCampus;
    setExpandedSuids(new Set());
    window.scrollTo({ top: 0, behavior: 'smooth' });
    void loadCampusFlow({ targetCampus: nextCampus, acquireLocation: false, manualForce: false });
  };

  // 右下角手动刷新（联动重新获取位置并刷新排序与实时状态）
  const handleManualRefresh = () => {
    if (isRefreshing || isInitialLoading) return;
    const refreshCampus: CampusCode | 'auto' = hasManualCampusChoiceRef.current ? campus : 'auto';
    void loadCampusFlow({ targetCampus: refreshCampus, acquireLocation: true, manualForce: true });
  };

  const visiblePilesSlice = piles.slice(0, renderedCount);

  return (
    <div className="min-h-dvh bg-white text-[#161617]">
      <TopNav
        activePage={activePage}
        menuExpanded={menuExpanded}
        onToggleMenu={() => setMenuExpanded((v) => !v)}
        onToggleMapPage={() => {
          setMenuExpanded(false);
          setActivePage((p) => (p === 'map' ? 'home' : 'map'));
        }}
        onGoHome={() => {
          setMenuExpanded(false);
          setActivePage('home');
        }}
      />

      {/* 顶部 48px 导航占位及进入/刷新流光加载条 */}
      <div className="pt-12">
        {(isInitialLoading || isRefreshing) && (
          <div className="fixed top-12 left-0 right-0 h-[2px] bg-black/[0.04] overflow-hidden z-40">
            <div className="h-full w-1/2 bg-[#428675] entry-loader-bar" />
          </div>
        )}

        {activePage === 'map' ? (
          <MapPagePlaceholder onBackHome={() => setActivePage('home')} />
        ) : (
          <main className="max-w-[640px] mx-auto px-4 pb-24">
            {/* 极简状态提示行（平铺无框） */}
            <div className="py-2.5 flex items-center justify-between text-[11.5px] text-[#8E8E93]">
              <span>
                {campus === 'nh' ? '南湖校区' : '文昌校区'} ·{' '}
                {sortBy === 'distance' ? '按当前距离排序' : '按字母序排序'}
              </span>
              <span className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <i className="w-1.5 h-2.5 rounded-full bg-[#428675] inline-block" />
                  可用
                </span>
                <span className="inline-flex items-center gap-1">
                  <i className="w-1.5 h-2.5 rounded-full bg-[#007AFF] inline-block" />
                  将满
                </span>
                <span className="inline-flex items-center gap-1">
                  <i className="w-1.5 h-2.5 rounded-full bg-[#AB372F] inline-block" />
                  不可用
                </span>
              </span>
            </div>
            <div className="pile-divider" />

            {errorMsg && (
              <div className="py-10 text-center text-sm text-[#AB372F]">{errorMsg}</div>
            )}

            {/* 初次进入骨架动画 */}
            {isInitialLoading && piles.length === 0 ? (
              <div>
                {Array.from({ length: 9 }, (_, i) => (
                  <React.Fragment key={i}>
                    <div className="py-4 animate-pulse">
                      <div className="h-4 w-32 bg-black/[0.06] rounded" />
                      <div className="mt-3 flex items-center justify-between">
                        <span className="w-4 h-3 bg-black/[0.05] rounded" />
                        <div className="flex-1 flex justify-between px-3">
                          {Array.from({ length: 12 }, (__, j) => (
                            <span key={j} className="w-[4px] h-[20px] rounded-full bg-[#E5E5EA]" />
                          ))}
                        </div>
                        <span className="w-4 h-3 bg-black/[0.05] rounded" />
                      </div>
                    </div>
                    <div className="pile-divider" />
                  </React.Fragment>
                ))}
              </div>
            ) : (
              <div>
                {visiblePilesSlice.map((pile, idx) => (
                  <React.Fragment key={pile.suid}>
                    <PileRow
                      pile={pile}
                      status={statuses[pile.suid]}
                      expanded={expandedSuids.has(pile.suid)}
                      onToggleExpand={handleToggleExpand}
                      onObserveChange={handleObserveChange}
                      onRequireAuthForPin={() => setMenuExpanded(true)}
                    />
                    {idx < visiblePilesSlice.length - 1 && <div className="pile-divider" />}
                  </React.Fragment>
                ))}

                {/* 滚动懒渲染哨兵节点 */}
                {renderedCount < piles.length && (
                  <div ref={bottomSentinelRef} className="py-6 text-center text-xs text-[#8E8E93]">
                    继续下滑加载更多（{renderedCount}/{piles.length}）
                  </div>
                )}
              </div>
            )}
          </main>
        )}
      </div>

      {/* 左下角：文昌/南湖切换按钮（半圆角矩形） & 右下角：手动刷新按钮 */}
      {activePage === 'home' && !menuExpanded && (
        <>
          <button
            type="button"
            onClick={handleSwitchCampus}
            aria-label="切换南湖或文昌校区"
            style={{ bottom: 'max(20px, env(safe-area-inset-bottom))' }}
            className="fixed left-4 z-30 h-9 px-3.5 rounded-[10px] bg-[#161617]/90 hover:bg-[#161617] text-white backdrop-blur-md flex items-center gap-1.5 text-[13px] font-medium shadow-sm active:scale-95 transition-all select-none"
          >
            <span className={campus === 'nh' ? 'text-white font-semibold' : 'text-white/50'}>
              南湖
            </span>
            <span className="text-white/30 text-[11px]">/</span>
            <span className={campus === 'wc' ? 'text-white font-semibold' : 'text-white/50'}>
              文昌
            </span>
          </button>

          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isRefreshing || isInitialLoading}
            aria-label="刷新充电桩状态与位置排序"
            style={{ bottom: 'max(20px, env(safe-area-inset-bottom))' }}
            className="fixed right-4 z-30 w-9 h-9 rounded-[10px] bg-[#161617]/90 hover:bg-[#161617] text-white backdrop-blur-md flex items-center justify-center shadow-sm active:scale-95 transition-all disabled:opacity-60 select-none"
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
