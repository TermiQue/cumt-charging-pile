import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { usePileVisibilityObserver } from '../hooks/useVisibilityObserver';
import { ChargingPileItem, PileLiveStatus, PortLiveDetail } from '../types';
import {
  BAR_COLOR_CLASS,
  formatDistanceTag,
  formatDurationCell,
  formatPowerOptional,
  TEXT_COLOR_CLASS,
} from '../utils/pileUtils';
import { MiniProgramActions } from './MiniProgramActions';

const LazySplitMiniMap = React.lazy(() =>
  import('./SplitMiniMap').then((m) => ({ default: m.SplitMiniMap }))
);

interface PileRowProps {
  pile: ChargingPileItem;
  status: PileLiveStatus | undefined;
  expanded: boolean;
  desktopSplitMode?: boolean;
  desktopSelected?: boolean;
  isLoggedIn: boolean;
  isPinned: boolean;
  pinBusy: boolean;
  hideMiniMap?: boolean;
  onToggleExpand: (suid: string) => void;
  onObserveChange: (suid: string, isNear: boolean, isStrictlyVisible: boolean) => void;
  onRequireAuthForPin: () => void;
  onPinToggle: (suid: string, currentlyPinned: boolean) => void;
  onInspectPort: (suid: string, portNumber?: number) => void;
}

export const PileRow: React.FC<PileRowProps> = React.memo(
  ({
    pile,
    status,
    expanded,
    desktopSplitMode = false,
    desktopSelected = false,
    isLoggedIn,
    isPinned,
    pinBusy,
    hideMiniMap = false,
    onToggleExpand,
    onObserveChange,
    onRequireAuthForPin,
    onPinToggle,
    onInspectPort,
  }) => {
    const rowRef = useRef<HTMLDivElement | null>(null);
    const barsTrackRef = useRef<HTMLDivElement | null>(null);

    const [selectedPort, setSelectedPort] = useState<number | null>(null);
    const [hoveredPort, setHoveredPort] = useState<number | null>(null);

    // 桌面平铺双栏模式下详情展示在右侧粘性栏，左侧列表行始终保持 12 路状态条可见以便快速横向对比
    const inlineExpanded = !desktopSplitMode && expanded;
    const isRowActive = desktopSplitMode ? desktopSelected : expanded;

    const [renderDetail, setRenderDetail] = useState(inlineExpanded);
    const [detailVisible, setDetailVisible] = useState(inlineExpanded);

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
      let raf1 = 0;
      let raf2 = 0;
      let exitTimer: number | null = null;

      if (inlineExpanded) {
        setRenderDetail(true);
        raf1 = window.requestAnimationFrame(() => {
          raf2 = window.requestAnimationFrame(() => {
            setDetailVisible(true);
          });
        });
      } else {
        setDetailVisible(false);
        exitTimer = window.setTimeout(() => {
          setRenderDetail(false);
        }, 300);
      }

      return () => {
        if (raf1) window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
        if (exitTimer !== null) window.clearTimeout(exitTimer);
      };
    }, [inlineExpanded]);

    // 复用全局单例双 IntersectionObserver 池
    usePileVisibilityObserver(rowRef, pile.suid, onObserveChange);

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
      if (inlineExpanded) return;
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

      // PC 鼠标无按压掠过 12 路色条时提供零点击即时端口状态预览
      if (!st.active && e.pointerType === 'mouse' && !inlineExpanded) {
        const hoverTarget = resolvePortAtClientX(e.clientX);
        if (hoverTarget !== null) {
          setHoveredPort((prev) => (prev === hoverTarget ? prev : hoverTarget));
        }
        return;
      }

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
          const initialPort = resolvePortAtClientX(e.clientX);
          onInspectPort(pile.suid, initialPort ?? undefined);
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

    const handleTrackPointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse') {
        setHoveredPort(null);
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

    const activePreviewPort = hoveredPort ?? selectedPort;
    const selectedPortDetail =
      activePreviewPort !== null && status?.ports
        ? status.ports.find((p) => p.port === activePreviewPort) || null
        : null;

    const distTag = formatDistanceTag(pile.distanceMeters);
    const showInteractivePin = isRowActive;
    const showPinSlot = showInteractivePin || (isLoggedIn && isPinned);
    const hasCounts = Boolean(status?.ports?.length);

    return (
      <div
        ref={rowRef}
        data-suid={pile.suid}
        className={`w-full transition-colors duration-150 ${
          desktopSplitMode
            ? desktopSelected
              ? 'bg-[#F5F9F7] -mx-3 px-3 rounded-lg shadow-[inset_2.5px_0_0_#428675]'
              : 'bg-white hover:bg-black/[0.015] -mx-3 px-3 rounded-lg'
            : 'bg-white'
        }`}
      >
        <div>
          {/* 第一行（整行可点击切换详情展开/收起：覆盖充电桩名、行内空白处、距离与三个点；内部选口提示与展开态置顶按钮独立拦截冒泡） */}
          <div
            data-pile-header="true"
            onClick={() => onToggleExpand(pile.suid)}
            className={`group/header flex items-center justify-between gap-2 min-h-[28px] pt-3 ${
              inlineExpanded ? 'pb-3' : 'pb-2'
            } ${desktopSplitMode ? '-mx-3 px-3' : ''} cursor-pointer select-none`}
          >
            <div className="flex items-baseline gap-2.5 min-w-0">
              <h2
                className={`text-[15.5px] font-medium text-[#161617] truncate min-w-0 transition-colors ${
                  desktopSplitMode ? 'group-hover/header:text-[#428675]' : ''
                }`}
              >
                {pile.name}
              </h2>

              {activePreviewPort !== null && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedPort(null);
                    setHoveredPort(null);
                  }}
                  title="点击收起选中端口"
                  className={`shrink-0 inline-flex items-baseline text-[12px] tabular-nums leading-none select-none focus:outline-none transition-opacity duration-200 ${
                    inlineExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100'
                  }`}
                >
                  <span className="text-[#161617] font-medium">
                    {String(activePreviewPort).padStart(2, '0')}
                  </span>
                  {selectedPortDetail ? (
                    <span
                      className={`ml-1 font-medium ${TEXT_COLOR_CLASS[selectedPortDetail.barState]}`}
                    >
                      {selectedPortDetail.statusText}
                      {formatPowerOptional(selectedPortDetail)}
                    </span>
                  ) : (
                    <span className="ml-1 text-[#8E8E93]">—</span>
                  )}
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {showPinSlot &&
                (showInteractivePin ? (
                  <button
                    type="button"
                    disabled={pinBusy}
                    aria-label={isLoggedIn && isPinned ? '取消置顶' : '置顶充电桩'}
                    title={isLoggedIn && isPinned ? '取消置顶' : '置顶充电桩'}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!isLoggedIn) {
                        onRequireAuthForPin();
                        return;
                      }
                      onPinToggle(pile.suid, isPinned);
                    }}
                    className={`w-7 h-7 flex items-center justify-center rounded-md transition-colors disabled:opacity-45 ${
                      isLoggedIn && isPinned
                        ? 'text-[#428675]'
                        : 'text-[#8E8E93] hover:text-[#161617] active:text-[#161617]'
                    }`}
                  >
                    <svg
                      width="16.5"
                      height="16.5"
                      viewBox="0 0 24 24"
                      fill={isLoggedIn && isPinned ? 'currentColor' : 'none'}
                      stroke="currentColor"
                      strokeWidth={isLoggedIn && isPinned ? '1.5' : '1.85'}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M16 3l-1.8 1.8 1.4 5.6 2.1 2.1H6.3l2.1-2.1 1.4-5.6L8 3h8z" />
                      <line x1="12" y1="14.5" x2="12" y2="21" />
                    </svg>
                  </button>
                ) : (
                  <span
                    className="w-7 h-7 flex items-center justify-center text-[#428675] select-none"
                    title="已置顶"
                    aria-label="已置顶"
                  >
                    <svg
                      width="16.5"
                      height="16.5"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M16 3l-1.8 1.8 1.4 5.6 2.1 2.1H6.3l2.1-2.1 1.4-5.6L8 3h8z" />
                      <line x1="12" y1="14.5" x2="12" y2="21" />
                    </svg>
                  </span>
                ))}

              {distTag && (
                <span className="text-[12px] text-[#8E8E93] tabular-nums select-none">
                  {distTag}
                </span>
              )}

              <button
                type="button"
                aria-label={`${pile.name} 详细信息`}
                aria-expanded={isRowActive}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleExpand(pile.suid);
                }}
                className={`w-8 h-8 -mr-1.5 flex items-center justify-center transition-colors duration-200 ${
                  isRowActive
                    ? 'text-[#161617]'
                    : 'text-[#8E8E93] group-hover/header:text-[#161617] hover:text-[#161617] active:text-[#161617]'
                }`}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                  className={`transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
                    isRowActive ? 'rotate-90' : 'rotate-0'
                  }`}
                >
                  <circle cx="8" cy="3" r="1.35" />
                  <circle cx="8" cy="8" r="1.35" />
                  <circle cx="8" cy="13" r="1.35" />
                </svg>
              </button>
            </div>
          </div>

          {/* 第二行（12路简略状态条）：移动端展开详情后折叠，桌面端双栏模式下常驻展示 */}
          <div
            aria-hidden={inlineExpanded}
            className={`grid transition-[grid-template-rows,opacity] duration-[300ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
              inlineExpanded ? 'pointer-events-none' : ''
            }`}
            style={{
              gridTemplateRows: inlineExpanded ? '0fr' : '1fr',
              opacity: inlineExpanded ? 0 : 1,
            }}
          >
            <div className="overflow-hidden">
              <div className="pb-3 select-none">
                <div
                  ref={barsTrackRef}
                  style={{ touchAction: 'pan-y' }}
                  onPointerDown={handleTrackPointerDown}
                  onPointerMove={handleTrackPointerMove}
                  onPointerLeave={handleTrackPointerLeave}
                  onPointerUp={finishTrackPointer}
                  onPointerCancel={finishTrackPointer}
                  className="flex items-center justify-between -mx-2"
                >
                  {ports.map((p, idx) => {
                    const portNum = p?.port ?? idx + 1;
                    const isHighlighted = activePreviewPort === portNum;
                    const barColor = p
                      ? BAR_COLOR_CLASS[p.barState]
                      : 'bg-[#E5E5EA] animate-pulse';

                    return (
                      <button
                        key={portNum}
                        type="button"
                        tabIndex={inlineExpanded ? -1 : 0}
                        aria-label={`${portNum}号充电口`}
                        onClick={() => {
                          if (inlineExpanded || Date.now() < suppressClickUntilRef.current) {
                            return;
                          }
                          const next = selectedPort === portNum ? null : portNum;
                          setSelectedPort(next);
                          if (next !== null) {
                            onInspectPort(pile.suid, portNum);
                          }
                        }}
                        className="flex-1 py-1.5 flex flex-col items-center justify-center cursor-pointer focus:outline-none"
                      >
                        <span
                          className={`block w-[6px] sm:w-[6.5px] lg:w-[7.5px] h-[20px] lg:h-[22px] rounded-full transition-all duration-150 ${barColor} ${
                            isHighlighted
                              ? 'scale-y-125 ring-2 ring-black/15'
                              : 'hover:scale-y-110'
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

        {/* 移动端内联展开详细信息（桌面端平铺双栏由右侧 DesktopDetailPane 承载） */}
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
                className={`pb-3.5 pt-0.5 space-y-2.5 bg-white transition-transform duration-[300ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
                  detailVisible ? 'translate-y-0' : '-translate-y-1'
                }`}
              >
                {hideMiniMap ? (
                  <div className="py-2 px-1 border-t border-b border-black/[0.06] text-xs tabular-nums bg-white">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3.5">
                        <span>
                          <span className="text-[#428675] font-medium">可用 </span>
                          <strong className="text-[#161617] font-semibold">
                            {hasCounts ? status!.availableCount : '—'}/{portCount}
                          </strong>
                        </span>
                        <span>
                          <span className="text-[#007AFF] font-medium">将满 </span>
                          <strong className="text-[#161617] font-semibold">
                            {hasCounts ? status!.almostFullCount : '—'}/{portCount}
                          </strong>
                        </span>
                      </div>
                      <span className="text-[10.5px] text-[#8E8E93] font-mono">{pile.suid}</span>
                    </div>
                    <div className="mt-1.5 pt-1.5 border-t border-black/[0.04]">
                      <MiniProgramActions pile={pile} layout="inline" />
                    </div>
                  </div>
                ) : (
                  <Suspense
                    fallback={
                      <div className="h-[144px] border-t border-b border-black/[0.06] bg-[#F3F5F3] animate-pulse" />
                    }
                  >
                    <LazySplitMiniMap pile={pile} status={status} />
                  </Suspense>
                )}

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
                            <tr
                              key={p.port}
                              className="border-b border-black/[0.04] last:border-b-0"
                            >
                              <td className="py-1.5 pl-2.5 pr-1 text-[#161617] font-medium">
                                {p.port}
                              </td>
                              <td
                                className={`py-1.5 px-1.5 font-medium ${TEXT_COLOR_CLASS[p.barState]}`}
                              >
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
                            <tr
                              key={i + 1}
                              className="border-b border-black/[0.04] last:border-b-0 animate-pulse"
                            >
                              <td className="py-1.5 pl-2.5 pr-1 text-[#8E8E93] font-medium">
                                {i + 1}
                              </td>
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
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }
);
PileRow.displayName = 'PileRow';
