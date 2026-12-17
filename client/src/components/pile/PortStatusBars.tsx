import React, { useCallback, useMemo, useRef } from 'react';
import { PortLiveDetail } from '../../types';
import { BAR_COLOR_CLASS } from '../../utils/pileUtils';

interface PortStatusBarsProps {
  suid: string;
  portsData: PortLiveDetail[] | undefined;
  portCount: number;
  inlineExpanded: boolean;
  selectedPort: number | null;
  activePreviewPort: number | null;
  onSelectPort: (port: number | null) => void;
  onHoverPort: (port: number | null) => void;
  onInspectPort: (suid: string, portNumber?: number) => void;
}

/**
 * 12 路交互式色条轨道：
 * 在 pointerenter / pointerdown 时缓存 track 的 DOMRect，消除 PC 鼠标掠过与移动端滑动擦选期间逐像素强制回流。
 */
export const PortStatusBars: React.FC<PortStatusBarsProps> = React.memo(
  ({
    suid,
    portsData,
    portCount,
    inlineExpanded,
    selectedPort,
    activePreviewPort,
    onSelectPort,
    onHoverPort,
    onInspectPort,
  }) => {
    const barsTrackRef = useRef<HTMLDivElement | null>(null);
    const cachedRectRef = useRef<{ left: number; width: number } | null>(null);
    const suppressClickUntilRef = useRef<number>(0);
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

    const ports = useMemo<Array<PortLiveDetail | null>>(
      () => (portsData?.length ? portsData : Array.from({ length: portCount }, () => null)),
      [portsData, portCount]
    );

    const refreshCachedRect = useCallback(() => {
      const track = barsTrackRef.current;
      if (!track) {
        cachedRectRef.current = null;
        return;
      }
      const rect = track.getBoundingClientRect();
      cachedRectRef.current = rect.width > 0 ? { left: rect.left, width: rect.width } : null;
    }, []);

    const resolvePortAtClientX = useCallback(
      (clientX: number): number | null => {
        if (ports.length === 0) return null;
        if (!cachedRectRef.current) {
          refreshCachedRect();
        }
        const rect = cachedRectRef.current;
        if (!rect || rect.width <= 0) return null;
        const ratio = Math.min(0.9999, Math.max(0, (clientX - rect.left) / rect.width));
        const idx = Math.floor(ratio * ports.length);
        return ports[idx]?.port ?? idx + 1;
      },
      [ports, refreshCachedRect]
    );

    const handleTrackPointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && !inlineExpanded) {
        refreshCachedRect();
      }
    };

    const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (inlineExpanded) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      refreshCachedRect();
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

      if (!st.active && e.pointerType === 'mouse' && !inlineExpanded) {
        const hoverTarget = resolvePortAtClientX(e.clientX);
        if (hoverTarget !== null) {
          onHoverPort(hoverTarget);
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
          onInspectPort(suid, initialPort ?? undefined);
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
          onSelectPort(targetPort);
        }
      }
    };

    const handleTrackPointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
      cachedRectRef.current = null;
      if (e.pointerType === 'mouse') {
        onHoverPort(null);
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

    return (
      <div
        ref={barsTrackRef}
        style={{ touchAction: 'pan-y' }}
        onPointerEnter={handleTrackPointerEnter}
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
          const barColor = p ? BAR_COLOR_CLASS[p.barState] : 'bg-[#E5E5EA] animate-pulse';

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
                onSelectPort(next);
                if (next !== null) {
                  onInspectPort(suid, portNum);
                }
              }}
              className="flex-1 py-1.5 flex flex-col items-center justify-center cursor-pointer focus:outline-none"
            >
              <span
                className={`block w-[6px] sm:w-[6.5px] lg:w-[7.5px] h-[20px] lg:h-[22px] rounded-full transition-all duration-150 ${barColor} ${
                  isHighlighted ? 'scale-y-125 ring-2 ring-black/15' : 'hover:scale-y-110'
                }`}
              />
            </button>
          );
        })}
      </div>
    );
  }
);
PortStatusBars.displayName = 'PortStatusBars';
