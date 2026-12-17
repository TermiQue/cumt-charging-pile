import React, { useEffect, useRef } from 'react';
import { ChargingPileItem, PileLiveStatus } from '../../types';
import { PileRow } from '../PileRow';

interface PileListSectionProps {
  isInitialLoading: boolean;
  totalPilesCount: number;
  visiblePilesSlice: ChargingPileItem[];
  filteredTotalCount: number;
  effectiveRenderLimit: number;
  hasSearchQuery: boolean;
  statuses: Record<string, PileLiveStatus>;
  expandedSuid: string | null;
  isDesktop: boolean;
  pinnedSet: Set<string>;
  pinBusy: boolean;
  onToggleExpand: (suid: string) => void;
  onObserveChange: (suid: string, isNear: boolean, isStrictlyVisible: boolean) => void;
  onPinToggle: (suid: string, currentlyPinned: boolean) => void;
  onInspectPort: (suid: string, portNumber?: number) => void;
  onLoadMore: () => void;
}

export const PileListSection: React.FC<PileListSectionProps> = React.memo(
  ({
    isInitialLoading,
    totalPilesCount,
    visiblePilesSlice,
    filteredTotalCount,
    effectiveRenderLimit,
    hasSearchQuery,
    statuses,
    expandedSuid,
    isDesktop,
    pinnedSet,
    pinBusy,
    onToggleExpand,
    onObserveChange,
    onPinToggle,
    onInspectPort,
    onLoadMore,
  }) => {
    const bottomSentinelRef = useRef<HTMLDivElement | null>(null);
    const hasMore = !hasSearchQuery && !isInitialLoading && effectiveRenderLimit < filteredTotalCount;

    // 列表触底渐进加载：优先使用 IntersectionObserver，辅以 rAF 节流的 resize/scroll 兜底
    useEffect(() => {
      if (!hasMore) return;

      const sentinel = bottomSentinelRef.current;
      let obs: IntersectionObserver | null = null;
      if (sentinel && typeof IntersectionObserver !== 'undefined') {
        obs = new IntersectionObserver(
          (entries) => {
            if (entries[0]?.isIntersecting) {
              onLoadMore();
            }
          },
          { rootMargin: '420px 0px' }
        );
        obs.observe(sentinel);
      }

      let checkRafId = 0;
      const scheduleCheck = () => {
        if (checkRafId) return;
        checkRafId = window.requestAnimationFrame(() => {
          checkRafId = 0;
          const node = bottomSentinelRef.current;
          if (!node) return;
          if (node.getBoundingClientRect().top <= window.innerHeight + 420) {
            onLoadMore();
          }
        });
      };

      scheduleCheck();
      window.addEventListener('scroll', scheduleCheck, { passive: true });
      window.addEventListener('resize', scheduleCheck, { passive: true });

      return () => {
        if (checkRafId) window.cancelAnimationFrame(checkRafId);
        window.removeEventListener('scroll', scheduleCheck);
        window.removeEventListener('resize', scheduleCheck);
        obs?.disconnect();
      };
    }, [hasMore, effectiveRenderLimit, onLoadMore]);

    if (isInitialLoading && totalPilesCount === 0) {
      return (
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
      );
    }

    if (visiblePilesSlice.length === 0) {
      return (
        <div className="py-12 text-center text-[13px] text-[#8E8E93] bg-white">
          未找到匹配的充电桩
        </div>
      );
    }

    return (
      <div className="bg-white">
        {visiblePilesSlice.map((pile, idx) => (
          <React.Fragment key={pile.suid}>
            <PileRow
              pile={pile}
              status={statuses[pile.suid]}
              expanded={expandedSuid === pile.suid}
              desktopSplitMode={isDesktop}
              desktopSelected={isDesktop && expandedSuid === pile.suid}
              isPinned={pinnedSet.has(pile.suid)}
              pinBusy={pinBusy}
              onToggleExpand={onToggleExpand}
              onObserveChange={onObserveChange}
              onPinToggle={onPinToggle}
              onInspectPort={onInspectPort}
            />
            {idx < visiblePilesSlice.length - 1 && <div className="pile-divider" />}
          </React.Fragment>
        ))}

        {hasMore && (
          <div ref={bottomSentinelRef} className="py-5 text-center bg-white">
            <button
              type="button"
              onClick={onLoadMore}
              className="px-4 py-1.5 text-xs text-[#8E8E93] hover:text-[#161617] active:text-[#161617] transition-colors focus:outline-none"
            >
              继续下滑加载更多（{effectiveRenderLimit}/{filteredTotalCount}）
            </button>
          </div>
        )}

        {!isDesktop &&
          expandedSuid !== null &&
          visiblePilesSlice.slice(-2).some((p) => p.suid === expandedSuid) && (
            <div className="h-[22dvh]" aria-hidden="true" />
          )}
      </div>
    );
  }
);
PileListSection.displayName = 'PileListSection';
