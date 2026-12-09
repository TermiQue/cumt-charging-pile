import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChargingPileItem, PileLiveStatus, PortBarState, PortLiveDetail } from '../types';
import { SplitMiniMap } from './SplitMiniMap';

interface PileRowProps {
  pile: ChargingPileItem;
  status: PileLiveStatus | undefined;
  expanded: boolean;
  isLoggedIn: boolean;
  isPinned: boolean;
  pinIndexInCampus: number;
  totalPinnedInCampus: number;
  pinBusy: boolean;
  onToggleExpand: (suid: string) => void;
  onObserveChange: (suid: string, isNear: boolean, isStrictlyVisible: boolean) => void;
  onRequireAuthForPin: () => void;
  onPinToggle: (suid: string, currentlyPinned: boolean) => void;
  onPinMove: (suid: string, direction: 'up' | 'down') => void;
}

const BAR_COLOR_CLASS: Record<PortBarState, string> = {
  available: 'bg-[#428675]',
  unavailable: 'bg-[#AB372F]',
  almost_full: 'bg-[#007AFF]',
};

const TEXT_COLOR_CLASS: Record<PortBarState, string> = {
  available: 'text-[#428675]',
  unavailable: 'text-[#AB372F]',
  almost_full: 'text-[#007AFF]',
};

function formatDistanceTag(meters: number | null): string | null {
  if (meters === null) return null;
  if (meters < 1000) return `${meters}m`;
  return `${(meters / 1000).toFixed(1)}km`;
}

function formatDurationCell(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return '—';
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return h > 0 ? `${h}h ${rem}m` : `${rem}m`;
}

function formatPowerOptional(detail: PortLiveDetail): string {
  if (detail.powerW === null || detail.barState === 'available') return '';
  return ` ${detail.powerW.toFixed(1)} W`;
}

export const PileRow: React.FC<PileRowProps> = ({
  pile,
  status,
  expanded,
  isLoggedIn,
  isPinned,
  pinIndexInCampus,
  totalPinnedInCampus,
  pinBusy,
  onToggleExpand,
  onObserveChange,
  onRequireAuthForPin,
  onPinToggle,
  onPinMove,
}) => {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const barsTrackRef = useRef<HTMLDivElement | null>(null);

  const [selectedPort, setSelectedPort] = useState<number | null>(null);
  const [showPinPrompt, setShowPinPrompt] = useState(false);

  // 详情展开/退出的平滑挂载与过渡状态（与简略信息条共享同一 300ms 曲线）
  const [renderDetail, setRenderDetail] = useState(expanded);
  const [detailVisible, setDetailVisible] = useState(expanded);

  // 12 路竖向色条横向滑动选口手势状态
  const pointerStateRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    sliding: boolean;
    abortedVertical: boolean;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    sliding: false,
    abortedVertical: false,
  });
  const suppressClickUntilRef = useRef<number>(0);

  useEffect(() => {
    if (isLoggedIn) {
      setShowPinPrompt(false);
    }
  }, [isLoggedIn]);

  useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    let exitTimer: number | null = null;

    if (expanded) {
      setRenderDetail(true);
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setDetailVisible(true);
        });
      });
    } else {
      setDetailVisible(false);
      setShowPinPrompt(false);
      exitTimer = window.setTimeout(() => {
        setRenderDetail(false);
      }, 300);
    }

    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (exitTimer !== null) window.clearTimeout(exitTimer);
    };
  }, [expanded]);

  // 双 IntersectionObserver：一个带预加载缓冲（触发懒加载），一个精确视口（维护可见列表心跳刷新）
  useEffect(() => {
    const node = rowRef.current;
    if (!node) return;

    let near = false;
    let visible = false;

    const preloadObserver = new IntersectionObserver(
      (entries) => {
        near = Boolean(entries[0]?.isIntersecting);
        onObserveChange(pile.suid, near, visible);
      },
      { rootMargin: '300px 0px' }
    );

    const visibleObserver = new IntersectionObserver(
      (entries) => {
        visible = Boolean(entries[0]?.isIntersecting);
        onObserveChange(pile.suid, near || visible, visible);
      },
      { rootMargin: '0px' }
    );

    preloadObserver.observe(node);
    visibleObserver.observe(node);

    return () => {
      preloadObserver.disconnect();
      visibleObserver.disconnect();
      onObserveChange(pile.suid, false, false);
    };
  }, [pile.suid, onObserveChange]);

  const portCount = status?.portCount || pile.portCount || 12;
  const ports: Array<PortLiveDetail | null> = status?.ports?.length
    ? status.ports
    : Array.from({ length: portCount }, () => null);

  const resolvePortAtClientX = useCallback(
    (clientX: number): number | null => {
      const track = barsTrackRef.current;
      if (!track || ports.length === 0) return null;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return null;
      const ratio = Math.min(0.9999, Math.max(0, (clientX - rect.left) / rect.width));
      const idx = Math.floor(ratio * ports.length);
      return ports[idx]?.port ?? idx + 1;
    },
    [ports]
  );

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (expanded) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointerStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      sliding: false,
      abortedVertical: false,
    };
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = pointerStateRef.current;
    if (!st.active || st.abortedVertical || st.pointerId !== e.pointerId) return;

    const dx = Math.abs(e.clientX - st.startX);
    const dy = Math.abs(e.clientY - st.startY);

    if (!st.sliding) {
      if (dy > 10 && dy > dx) {
        st.abortedVertical = true;
        return;
      }
      if (dx > 5 && dx >= dy) {
        st.sliding = true;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
    }

    if (st.sliding) {
      const targetPort = resolvePortAtClientX(e.clientX);
      if (targetPort !== null) {
        setSelectedPort((prev) => (prev === targetPort ? prev : targetPort));
      }
    }
  };

  const finishTrackPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = pointerStateRef.current;
    if (!st.active) return;

    if (st.sliding) {
      suppressClickUntilRef.current = Date.now() + 260;
      if (st.pointerId !== null) {
        try {
          if (e.currentTarget.hasPointerCapture(st.pointerId)) {
            e.currentTarget.releasePointerCapture(st.pointerId);
          }
        } catch {
          // ignore
        }
      }
    }

    pointerStateRef.current = {
      active: false,
      pointerId: null,
      startX: 0,
      startY: 0,
      sliding: false,
      abortedVertical: false,
    };
  };

  const selectedPortDetail =
    selectedPort !== null && status?.ports
      ? status.ports.find((p) => p.port === selectedPort) || null
      : null;

  const distTag = formatDistanceTag(pile.distanceMeters);
  const canMoveUp = isPinned && pinIndexInCampus > 0 && !pinBusy;
  const canMoveDown =
    isPinned && pinIndexInCampus >= 0 && pinIndexInCampus < totalPinnedInCampus - 1 && !pinBusy;

  return (
    <div ref={rowRef} className="w-full bg-white" data-suid={pile.suid}>
      <div className="py-3 bg-white">
        {/* 第一行：左起【充电桩名（含置顶小标）】，中间【01 状态[ 2.0 W]】，右侧【距离 + 三个点】 */}
        <div className="flex items-center justify-between gap-2 min-h-[28px]">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-[15.5px] font-medium text-[#161617] truncate min-w-0">{pile.name}</h2>

            {isPinned && (
              <span className="shrink-0 px-1.5 py-[1px] rounded text-[10.5px] leading-tight font-medium bg-[#428675]/12 text-[#428675] select-none">
                置顶
              </span>
            )}

            {selectedPort !== null && (
              <button
                type="button"
                onClick={() => setSelectedPort(null)}
                title="点击收起选中端口"
                className={`shrink-0 inline-flex items-baseline text-[12px] tabular-nums leading-none select-none focus:outline-none transition-opacity duration-200 ${
                  expanded ? 'opacity-0 pointer-events-none' : 'opacity-100'
                }`}
              >
                <span className="text-[#161617] font-medium">
                  {String(selectedPort).padStart(2, '0')}
                </span>
                {selectedPortDetail ? (
                  <span className={`ml-1 font-medium ${TEXT_COLOR_CLASS[selectedPortDetail.barState]}`}>
                    {selectedPortDetail.statusText}
                    {formatPowerOptional(selectedPortDetail)}
                  </span>
                ) : (
                  <span className="ml-1 text-[#8E8E93]">—</span>
                )}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {distTag && (
              <span className="text-[12px] text-[#8E8E93] tabular-nums select-none">{distTag}</span>
            )}
            <button
              type="button"
              aria-label={`${pile.name} 详细信息`}
              aria-expanded={expanded}
              onClick={() => onToggleExpand(pile.suid)}
              className={`w-8 h-8 -mr-1.5 flex items-center justify-center transition-colors duration-200 ${
                expanded ? 'text-[#161617]' : 'text-[#8E8E93] hover:text-[#161617] active:text-[#161617]'
              }`}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="currentColor"
                className={`transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
                  expanded ? 'rotate-90' : 'rotate-0'
                }`}
              >
                <circle cx="8" cy="3" r="1.35" />
                <circle cx="8" cy="8" r="1.35" />
                <circle cx="8" cy="13" r="1.35" />
              </svg>
            </button>
          </div>
        </div>

        {/* 第二行（简略信息）：展开详细信息后平滑折叠消失，关闭详细信息后重新出现 */}
        <div
          aria-hidden={expanded}
          className={`grid transition-[grid-template-rows,opacity] duration-[300ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
            expanded ? 'pointer-events-none' : ''
          }`}
          style={{
            gridTemplateRows: expanded ? '0fr' : '1fr',
            opacity: expanded ? 0 : 1,
          }}
        >
          <div className="overflow-hidden">
            <div className="pt-2 select-none">
              <div
                ref={barsTrackRef}
                style={{ touchAction: 'pan-y' }}
                onPointerDown={handleTrackPointerDown}
                onPointerMove={handleTrackPointerMove}
                onPointerUp={finishTrackPointer}
                onPointerCancel={finishTrackPointer}
                className="flex items-center justify-between -mx-2"
              >
                {ports.map((p, idx) => {
                  const portNum = p?.port ?? idx + 1;
                  const isSelected = selectedPort === portNum;
                  const barColor = p ? BAR_COLOR_CLASS[p.barState] : 'bg-[#E5E5EA] animate-pulse';

                  return (
                    <button
                      key={portNum}
                      type="button"
                      tabIndex={expanded ? -1 : 0}
                      aria-label={`${portNum}号充电口`}
                      onClick={() => {
                        if (expanded || Date.now() < suppressClickUntilRef.current) return;
                        setSelectedPort(isSelected ? null : portNum);
                      }}
                      className="flex-1 py-1.5 flex flex-col items-center justify-center cursor-pointer focus:outline-none"
                    >
                      <span
                        className={`block w-[6px] sm:w-[6.5px] h-[20px] rounded-full transition-all duration-150 ${barColor} ${
                          isSelected ? 'scale-y-125 ring-2 ring-black/15' : 'hover:scale-y-110'
                        }`}
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 点击右侧竖向三点进入与退出详细界面（与简略信息隐藏/重现同步 300ms 过渡） */}
      {renderDetail && (
        <div
          className="grid transition-[grid-template-rows,opacity] duration-[300ms] ease-[cubic-bezier(0.32,0.72,0,1)] bg-white"
          style={{
            gridTemplateRows: detailVisible ? '1fr' : '0fr',
            opacity: detailVisible ? 1 : 0,
          }}
        >
          <div className="overflow-hidden">
            <div
              className={`pb-4 pt-0.5 space-y-3 bg-white transition-transform duration-[300ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
                detailVisible ? 'translate-y-0' : '-translate-y-1'
              }`}
            >
              <SplitMiniMap pile={pile} status={status} />

              {/* 四列表格展示 */}
              <div className="overflow-x-auto bg-white">
                <table className="w-full table-fixed text-left border-collapse text-[12.5px] tabular-nums">
                  <colgroup>
                    <col className="w-[21%]" />
                    <col className="w-[25%]" />
                    <col className="w-[28%]" />
                    <col className="w-[26%]" />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-black/[0.07] text-[11.5px] text-[#8E8E93] font-normal">
                      <th className="py-1.5 pl-2.5 pr-1 font-normal">端口</th>
                      <th className="py-1.5 px-1.5 font-normal">状态</th>
                      <th className="py-1.5 px-1.5 font-normal">功率</th>
                      <th className="py-1.5 pl-1.5 pr-2 font-normal">时长</th>
                    </tr>
                  </thead>
                  <tbody>
                    {status?.ports?.length
                      ? status.ports.map((p) => (
                          <tr key={p.port} className="border-b border-black/[0.04] last:border-b-0">
                            <td className="py-1.5 pl-2.5 pr-1 text-[#161617] font-medium">{p.port}</td>
                            <td className={`py-1.5 px-1.5 font-medium ${TEXT_COLOR_CLASS[p.barState]}`}>
                              {p.statusText}
                            </td>
                            <td className="py-1.5 px-1.5 text-[#3A3A3C]">
                              {p.powerW !== null && p.barState !== 'available'
                                ? `${p.powerW.toFixed(1)} W`
                                : '—'}
                            </td>
                            <td className="py-1.5 pl-1.5 pr-2 text-[#6E6E73]">
                              {formatDurationCell(p.durationMinutes)}
                            </td>
                          </tr>
                        ))
                      : Array.from({ length: portCount }, (_, i) => (
                          <tr key={i + 1} className="border-b border-black/[0.04] last:border-b-0 animate-pulse">
                            <td className="py-1.5 pl-2.5 pr-1 text-[#8E8E93] font-medium">{i + 1}</td>
                            <td className="py-1.5 px-1.5">
                              <span className="inline-block w-7 h-3 rounded bg-[#E5E5EA] align-middle" />
                            </td>
                            <td className="py-1.5 px-1.5 text-[#8E8E93]">—</td>
                            <td className="py-1.5 pl-1.5 pr-2 text-[#8E8E93]">—</td>
                          </tr>
                        ))}
                  </tbody>
                </table>
              </div>

              {/* 置顶操作栏：左侧提示/状态左居中，上下移动在置顶按钮左侧，置顶/取消置顶右侧对齐 */}
              <div className="pt-1 flex items-center justify-between gap-2 min-h-[32px] text-xs bg-white">
                <div className="flex items-center gap-1.5 min-w-0 text-[12px] text-[#6E6E73]">
                  {!isLoggedIn && showPinPrompt && (
                    <>
                      <span className="truncate">需登录后置顶</span>
                      <button
                        type="button"
                        onClick={onRequireAuthForPin}
                        className="text-[#007AFF] font-medium hover:underline shrink-0"
                      >
                        去登录
                      </button>
                    </>
                  )}
                  {isLoggedIn && isPinned && (
                    <span className="text-[#428675] font-medium truncate">
                      已置顶 · 第 {pinIndexInCampus + 1} 位
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                  <button
                    type="button"
                    disabled={isLoggedIn && !canMoveUp}
                    onClick={() => {
                      if (!isLoggedIn) {
                        setShowPinPrompt(true);
                        return;
                      }
                      if (canMoveUp) onPinMove(pile.suid, 'up');
                    }}
                    className="px-2.5 py-1.5 rounded-md border border-black/10 bg-white text-[#8E8E93] hover:text-[#161617] active:bg-black/[0.05] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                    title="置顶顺序上移"
                  >
                    ↑ 上移
                  </button>
                  <button
                    type="button"
                    disabled={isLoggedIn && !canMoveDown}
                    onClick={() => {
                      if (!isLoggedIn) {
                        setShowPinPrompt(true);
                        return;
                      }
                      if (canMoveDown) onPinMove(pile.suid, 'down');
                    }}
                    className="px-2.5 py-1.5 rounded-md border border-black/10 bg-white text-[#8E8E93] hover:text-[#161617] active:bg-black/[0.05] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                    title="置顶顺序下移"
                  >
                    ↓ 下移
                  </button>
                  <button
                    type="button"
                    disabled={pinBusy}
                    onClick={() => {
                      if (!isLoggedIn) {
                        setShowPinPrompt(true);
                        return;
                      }
                      onPinToggle(pile.suid, isPinned);
                    }}
                    className={`px-3 py-1.5 rounded-md border bg-white disabled:opacity-50 transition-colors ${
                      isLoggedIn && isPinned
                        ? 'border-[#AB372F]/25 text-[#AB372F] hover:bg-[#AB372F]/[0.04] active:bg-[#AB372F]/[0.08]'
                        : 'border-black/10 text-[#161617] hover:bg-black/[0.03] active:bg-black/[0.06]'
                    }`}
                  >
                    {isLoggedIn && isPinned ? '取消置顶' : '置顶充电桩'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
