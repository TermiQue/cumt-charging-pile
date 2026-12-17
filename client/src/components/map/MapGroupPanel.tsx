import React from 'react';
import { PileLiveStatus } from '../../types';
import { GroupStatusSummary, PileGroupCluster } from '../../utils/pileGrouping';
import { clamp } from '../../utils/pileUtils';
import { PileRow } from '../PileRow';
import { CloseIcon } from '../ui/Icons';

export const CLOSE_RATIO_THRESHOLD = 0.22;

interface MapGroupPanelProps {
  isDesktop: boolean;
  panelOpen: boolean;
  selectedGroup: PileGroupCluster | null;
  selectedGroupMeta: GroupStatusSummary | undefined;
  statuses: Record<string, PileLiveStatus>;
  sheetExpandedSuid: string | null;
  pinnedSet: Set<string>;
  pinBusy: boolean;
  drawerWidth: number;
  sheetRatio: number;
  sheetHeightPercent: number;
  isDraggingDrawer: boolean;
  isDraggingSheet: boolean;
  sheetScrollRef: React.RefObject<HTMLDivElement>;
  onClosePanel: () => void;
  onTogglePileExpand: (suid: string) => void;
  onObserveChange: (suid: string, isNear: boolean, isStrictlyVisible: boolean) => void;
  onPinToggle: (suid: string, currentlyPinned: boolean) => void;
  onInspectPort: (suid: string, portNumber?: number) => void;
  onDrawerEdgePointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onDrawerEdgePointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onDrawerEdgePointerEnd: (e: React.PointerEvent<HTMLDivElement>) => void;
  onSheetEdgePointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onSheetEdgePointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onSheetEdgePointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
  onSheetEdgePointerCancel: (e: React.PointerEvent<HTMLDivElement>) => void;
}

export const MapGroupPanel: React.FC<MapGroupPanelProps> = React.memo(
  ({
    isDesktop,
    panelOpen,
    selectedGroup,
    selectedGroupMeta,
    statuses,
    sheetExpandedSuid,
    pinnedSet,
    pinBusy,
    drawerWidth,
    sheetRatio,
    sheetHeightPercent,
    isDraggingDrawer,
    isDraggingSheet,
    sheetScrollRef,
    onClosePanel,
    onTogglePileExpand,
    onObserveChange,
    onPinToggle,
    onInspectPort,
    onDrawerEdgePointerDown,
    onDrawerEdgePointerMove,
    onDrawerEdgePointerEnd,
    onSheetEdgePointerDown,
    onSheetEdgePointerMove,
    onSheetEdgePointerUp,
    onSheetEdgePointerCancel,
  }) => {
    const pileListContent = selectedGroup ? (
      <div
        className={
          isDesktop
            ? 'px-5 pb-20 bg-white'
            : 'w-full max-w-[640px] mx-auto px-4 pb-16 bg-white'
        }
      >
        {selectedGroup.piles.map((pile, idx) => (
          <React.Fragment key={pile.suid}>
            <PileRow
              pile={pile}
              status={statuses[pile.suid]}
              expanded={sheetExpandedSuid === pile.suid}
              isPinned={pinnedSet.has(pile.suid)}
              pinBusy={pinBusy}
              hideMiniMap={true}
              onToggleExpand={onTogglePileExpand}
              onObserveChange={onObserveChange}
              onPinToggle={onPinToggle}
              onInspectPort={onInspectPort}
            />
            {idx < selectedGroup.piles.length - 1 && <div className="pile-divider" />}
          </React.Fragment>
        ))}
      </div>
    ) : null;

    if (isDesktop) {
      return (
        <aside
          data-map-desktop-drawer="true"
          aria-hidden={!panelOpen}
          style={{
            width: `${drawerWidth}px`,
            transform: panelOpen ? 'translateX(0%)' : 'translateX(100%)',
            transition: isDraggingDrawer
              ? 'none'
              : 'transform 300ms cubic-bezier(0.32, 0.72, 0, 1), width 200ms ease',
          }}
          className={`absolute top-0 right-0 bottom-0 z-20 bg-white border-l border-black/[0.08] shadow-[-8px_0_28px_rgba(0,0,0,0.06)] flex flex-col ${
            panelOpen ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          {panelOpen && (
            <div
              data-map-drawer-handle="true"
              onPointerDown={onDrawerEdgePointerDown}
              onPointerMove={onDrawerEdgePointerMove}
              onPointerUp={onDrawerEdgePointerEnd}
              onPointerCancel={onDrawerEdgePointerEnd}
              style={{ touchAction: 'none' }}
              title="按住左右拖拽调整侧栏宽度"
              className="absolute top-0 bottom-0 -left-2 w-4 z-30 cursor-ew-resize flex items-center justify-center group"
            >
              <span className="w-1 h-10 rounded-full bg-black/0 group-hover:bg-black/15 transition-colors" />
            </div>
          )}

          <div className="shrink-0 px-5 py-3.5 border-b border-black/[0.06] flex items-center justify-between gap-3 bg-white">
            {selectedGroup ? (
              <div className="min-w-0">
                <h2 className="text-[15.5px] font-medium text-[#161617] truncate">
                  {selectedGroup.baseName}
                  <span className="ml-1.5 text-[12px] font-normal text-[#8E8E93]">
                    ({selectedGroup.piles.length}台)
                  </span>
                </h2>
                {selectedGroupMeta?.loaded && (
                  <div className="mt-0.5 flex items-center gap-3 text-[11.5px] tabular-nums text-[#6E6E73]">
                    <span>
                      <span className="text-[#428675]">可用端口 </span>
                      <strong className="font-semibold text-[#161617]">
                        {selectedGroupMeta.available}
                      </strong>
                    </span>
                    <span>
                      <span className="text-[#007AFF]">将满端口 </span>
                      <strong className="font-semibold text-[#161617]">
                        {selectedGroupMeta.almostFull}
                      </strong>
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <span />
            )}

            <button
              type="button"
              onClick={onClosePanel}
              aria-label="关闭组团侧栏"
              title="关闭 (Esc)"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#8E8E93] hover:text-[#161617] hover:bg-black/[0.04] transition-colors shrink-0"
            >
              <CloseIcon size={15} strokeWidth={1.8} />
            </button>
          </div>

          <div
            ref={sheetScrollRef}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-white"
          >
            {pileListContent}
          </div>
        </aside>
      );
    }

    return (
      <div
        aria-hidden={!panelOpen}
        style={{
          height: `${sheetHeightPercent}%`,
          opacity: !panelOpen
            ? 0
            : isDraggingSheet && sheetRatio < CLOSE_RATIO_THRESHOLD
            ? clamp(sheetRatio / CLOSE_RATIO_THRESHOLD, 0.35, 1)
            : 1,
          transition: isDraggingSheet
            ? 'none'
            : 'height 300ms cubic-bezier(0.32, 0.72, 0, 1), opacity 220ms ease',
        }}
        className={`absolute inset-x-0 bottom-0 z-20 bg-white rounded-none flex flex-col ${
          panelOpen
            ? 'pointer-events-auto border-t border-black/[0.08] shadow-[0_-6px_24px_rgba(0,0,0,0.08)]'
            : 'pointer-events-none overflow-hidden border-t-0'
        }`}
      >
        <div
          data-map-sheet-handle="true"
          onPointerDown={onSheetEdgePointerDown}
          onPointerMove={onSheetEdgePointerMove}
          onPointerUp={onSheetEdgePointerUp}
          onPointerCancel={onSheetEdgePointerCancel}
          style={{ touchAction: 'none' }}
          className="relative z-10 shrink-0 pt-3.5 pb-3 px-4 cursor-ns-resize select-none bg-white rounded-none"
        >
          {panelOpen && (
            <>
              <div className="absolute -top-6 inset-x-0 h-6" aria-hidden="true" />
              <div className="absolute -bottom-3 left-0 right-16 h-3" aria-hidden="true" />
            </>
          )}
          <div className="w-10 h-1 rounded-full bg-[#D1D1D6] mx-auto" />
        </div>

        <div
          ref={sheetScrollRef}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-white"
        >
          {pileListContent}
        </div>
      </div>
    );
  }
);
MapGroupPanel.displayName = 'MapGroupPanel';
