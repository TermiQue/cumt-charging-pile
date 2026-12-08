import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchLazyPileStatuses, fetchPileNodes, requestUserLocationOnce, UserCoordinates } from './api';
import { MapPagePlaceholder } from './components/MapPagePlaceholder';
import { PileRow } from './components/PileRow';
import { TopNav } from './components/TopNav';
import { CampusCode, ChargingPileItem, PileLiveStatus } from './types';

const INITIAL_RENDER_SLICE = 16;
const RENDER_STEP = 16;
const LAZY_BATCH_MAX = 14;
const HEARTBEAT_INTERVAL_MS = 20000;
const TOP_NAV_HEIGHT_PX = 48;

const FLOATING_BTN_POS_STYLE: React.CSSProperties = {
  bottom: 'max(20px, env(safe-area-inset-bottom))',
};

export const App: React.FC = () => {
  const [activePage, setActivePage] = useState<'home' | 'map'>('home');
  const [menuExpanded, setMenuExpanded] = useState(false);

  const [campus, setCampus] = useState<CampusCode>('nh');
  const [piles, setPiles] = useState<ChargingPileItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [renderedCount, setRenderedCount] = useState(INITIAL_RENDER_SLICE);
  const [statuses, setStatuses] = useState<Record<string, PileLiveStatus>>({});
  // 同时仅允许展开一个充电桩的详细信息
  const [expandedSuid, setExpandedSuid] = useState<string | null>(null);

  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [switchSpinToggle, setSwitchSpinToggle] = useState(false);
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
  const scrollAnimCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      scrollAnimCleanupRef.current?.();
    };
  }, []);

  /**
   * 展开某一充电桩详情时，平滑将该充电桩滑动至页面顶部（紧贴 48px 顶栏下方），
   * 同时动态补偿上方正在折叠收起的旧详情高度，避免任何滚过头或欠滚问题。
   */
  const smoothScrollRowToTop = useCallback((suid: string) => {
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

    // 等待一帧让 React 标记上方被互斥关闭的旧详情节点 data-detail-closing="true"
    rafId = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const rowEl = document.querySelector<HTMLElement>(`[data-suid="${CSS.escape(suid)}"]`);
      if (!rowEl) {
        cleanupListeners();
        return;
      }

      const startY = window.scrollY;
      const startTime = performance.now();
      const durationMs = 340;

      const step = (now: number) => {
        if (cancelled) return;
        const elapsed = now - startTime;
        const t = Math.min(1, elapsed / durationMs);
        const ease = 1 - Math.pow(1 - t, 3);

        const rowRect = rowEl.getBoundingClientRect();
        let closingHeightAbove = 0;
        const closingNodes = document.querySelectorAll<HTMLElement>('[data-detail-closing="true"]');
        closingNodes.forEach((node) => {
          const rect = node.getBoundingClientRect();
          if (rect.top < rowRect.top) {
            closingHeightAbove += rect.height;
          }
        });

        const liveTargetY = Math.max(
          0,
          window.scrollY + rowRect.top - closingHeightAbove - TOP_NAV_HEIGHT_PX
        );
        const nextY = startY + (liveTargetY - startY) * ease;
        window.scrollTo(0, nextY);

        if (t < 1) {
          rafId = window.requestAnimationFrame(step);
        } else {
          cleanupListeners();
        }
      };

      rafId = window.requestAnimationFrame(step);
    });
  }, []);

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

  // 首次进入或切换校区的列表加载流程
  const loadCampusFlow = useCallback(
    async (opts: { targetCampus: CampusCode | 'auto'; acquireLocation: boolean }) => {
      setIsInitialLoading(true);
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
        setPiles(resp.piles);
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

  // 首次进入网页：自动定位决定默认校区与组中心距离排序
  useEffect(() => {
    void loadCampusFlow({ targetCampus: 'auto', acquireLocation: true });
  }, [loadCampusFlow]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredPiles = useMemo(() => {
    if (!normalizedQuery) return piles;
    return piles.filter(
      (p) =>
        p.name.toLowerCase().includes(normalizedQuery) ||
        p.regionName.toLowerCase().includes(normalizedQuery) ||
        p.suid.toLowerCase().includes(normalizedQuery)
    );
  }, [piles, normalizedQuery]);

  const visiblePilesSlice = useMemo(() => {
    if (normalizedQuery) return filteredPiles;
    return filteredPiles.slice(0, renderedCount);
  }, [filteredPiles, normalizedQuery, renderedCount]);

  // 前端节点按顺序懒显示：滚动接近列表底部时追加渲染下一批节点
  useEffect(() => {
    if (normalizedQuery) return;
    const sentinel = bottomSentinelRef.current;
    if (!sentinel || renderedCount >= filteredPiles.length) return;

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
  }, [normalizedQuery, renderedCount, filteredPiles.length]);

  // 持续访问页面时维护心跳间隔刷新（仅当页面前台可见时触发，离开或切后台立即零请求）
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
      } catch {
        // 心跳静默容错，不打断用户浏览
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [activePage, menuExpanded, expandedSuid]);

  const handleToggleExpand = useCallback(
    (suid: string) => {
      setExpandedSuid((prev) => {
        const willOpen = prev !== suid;
        if (willOpen) {
          smoothScrollRowToTop(suid);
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

  // 左下角校区切换（图标按钮，点击后松手立即恢复 80% 半透明）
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

  // 右下角手动刷新：不改变列表排序与滚动相对位置，先将状态清屏消失再重新加载显现，提供鲜明刷新反馈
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

      // 清空已加载状态与标记：所有色条与端口数据短暂消失为骨架态，随后重新点亮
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
      <div className="pt-12 bg-white">
        {(isInitialLoading || isRefreshing) && (
          <div className="fixed top-12 left-0 right-0 h-[2px] bg-white overflow-hidden z-40">
            <div className="h-full w-1/2 bg-[#428675] entry-loader-bar" />
          </div>
        )}

        {activePage === 'map' ? (
          <MapPagePlaceholder onBackHome={() => setActivePage('home')} />
        ) : (
          <main className="max-w-[640px] mx-auto px-4 pb-[30dvh] bg-white">
            {/* 正文顶部：左侧搜索框 + 右侧纵向三态图例（可用 / 将满 / 占用） */}
            <div className="py-2.5 flex items-center justify-between gap-3 bg-white">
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
                      onToggleExpand={handleToggleExpand}
                      onObserveChange={handleObserveChange}
                      onRequireAuthForPin={() => setMenuExpanded(true)}
                    />
                    {idx < visiblePilesSlice.length - 1 && <div className="pile-divider" />}
                  </React.Fragment>
                ))}

                {/* 滚动懒渲染哨兵节点 */}
                {!normalizedQuery && renderedCount < filteredPiles.length && (
                  <div ref={bottomSentinelRef} className="py-6 text-center text-xs text-[#8E8E93] bg-white">
                    继续下滑加载更多（{renderedCount}/{filteredPiles.length}）
                  </div>
                )}
              </div>
            )}
          </main>
        )}
      </div>

      {/* 左下角：南湖/文昌切换图标按钮 & 右下角：刷新按钮（均保持 80% 半透明，点击松手自动恢复半透明） */}
      {activePage === 'home' && !menuExpanded && (
        <>
          <button
            type="button"
            onClick={handleSwitchCampus}
            aria-label={campus === 'nh' ? '切换至文昌校区' : '切换至南湖校区'}
            title={campus === 'nh' ? '当前南湖校区，点击切换至文昌校区' : '当前文昌校区，点击切换至南湖校区'}
            style={FLOATING_BTN_POS_STYLE}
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
            onClick={(e) => void handleManualRefresh(e)}
            aria-busy={isRefreshing}
            aria-label="刷新充电桩实时状态"
            title="刷新实时充电状态"
            style={FLOATING_BTN_POS_STYLE}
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
