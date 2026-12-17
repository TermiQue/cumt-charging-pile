import React, { Suspense, useRef, useState } from 'react';
import { useCollapsibleMount } from '../hooks/useCollapsibleMount';
import { usePileVisibilityObserver } from '../hooks/useVisibilityObserver';
import { ChargingPileItem, PileLiveStatus } from '../types';
import { formatDistanceTag, formatPowerOptional, TEXT_COLOR_CLASS } from '../utils/pileUtils';
import { MiniProgramActions } from './MiniProgramActions';
import { PortDetailTable } from './pile/PortDetailTable';
import { PortStatusBars } from './pile/PortStatusBars';
import { PinIcon } from './ui/Icons';

const LazySplitMiniMap = React.lazy(() =>
  import('./SplitMiniMap').then((m) => ({ default: m.SplitMiniMap }))
);

interface PileRowProps {
  pile: ChargingPileItem;
  status: PileLiveStatus | undefined;
  expanded: boolean;
  desktopSplitMode?: boolean;
  desktopSelected?: boolean;
  isPinned: boolean;
  pinBusy: boolean;
  hideMiniMap?: boolean;
  onToggleExpand: (suid: string) => void;
  onObserveChange: (suid: string, isNear: boolean, isStrictlyVisible: boolean) => void;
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
    isPinned,
    pinBusy,
    hideMiniMap = false,
    onToggleExpand,
    onObserveChange,
    onPinToggle,
    onInspectPort,
  }) => {
    const rowRef = useRef<HTMLDivElement | null>(null);
    const [selectedPort, setSelectedPort] = useState<number | null>(null);
    const [hoveredPort, setHoveredPort] = useState<number | null>(null);

    // 桌面平铺双栏模式下详情展示在右侧粘性栏，左侧列表行始终保持 12 路状态条可见以便快速横向对比
    const inlineExpanded = !desktopSplitMode && expanded;
    const isRowActive = desktopSplitMode ? desktopSelected : expanded;

    const { shouldRender: renderDetail, isVisible: detailVisible } = useCollapsibleMount(
      inlineExpanded,
      300
    );

    // 复用全局单例双 IntersectionObserver 池
    usePileVisibilityObserver(rowRef, pile.suid, onObserveChange);

    const portCount = status?.portCount || pile.portCount || 12;
    const activePreviewPort = hoveredPort ?? selectedPort;
    const selectedPortDetail =
      activePreviewPort !== null && status?.ports
        ? status.ports.find((p) => p.port === activePreviewPort) || null
        : null;

    const distTag = formatDistanceTag(pile.distanceMeters);
    const showInteractivePin = isRowActive;
    const showPinSlot = showInteractivePin || isPinned;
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
                    aria-label={isPinned ? '取消置顶' : '置顶充电桩'}
                    title={isPinned ? '取消置顶' : '置顶充电桩'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onPinToggle(pile.suid, isPinned);
                    }}
                    className={`w-7 h-7 flex items-center justify-center rounded-md transition-colors disabled:opacity-45 ${
                      isPinned
                        ? 'text-[#428675]'
                        : 'text-[#8E8E93] hover:text-[#161617] active:text-[#161617]'
                    }`}
                  >
                    <PinIcon filled={isPinned} />
                  </button>
                ) : (
                  <span
                    className="w-7 h-7 flex items-center justify-center text-[#428675] select-none"
                    title="已置顶"
                    aria-label="已置顶"
                  >
                    <PinIcon filled={true} />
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
                <PortStatusBars
                  suid={pile.suid}
                  portsData={status?.ports}
                  portCount={portCount}
                  inlineExpanded={inlineExpanded}
                  selectedPort={selectedPort}
                  activePreviewPort={activePreviewPort}
                  onSelectPort={setSelectedPort}
                  onHoverPort={setHoveredPort}
                  onInspectPort={onInspectPort}
                />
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
                  <PortDetailTable status={status} portCount={portCount} variant="compact" />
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
