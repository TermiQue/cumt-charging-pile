import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CampusCode } from '../types';
import { clamp, solveSmoothBezier } from '../utils/pileUtils';

export interface CameraState {
  scale: number;
  tx: number;
  ty: number;
}

interface CampusBoundsConfig {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export const CAMPUS_VIEW_BOUNDS: Record<CampusCode, CampusBoundsConfig> = {
  nh: { minX: 70, maxX: 1710, minY: 255, maxY: 1515 },
  wc: { minX: 55, maxX: 1150, minY: 55, maxY: 1025 },
};

interface UseMapCameraOptions {
  campus: CampusCode;
  containerRef: React.RefObject<HTMLDivElement>;
  mapStageRef: React.RefObject<HTMLDivElement>;
  getVisibleMapBox: (overrideRatio?: number, overrideDrawerW?: number) => { w: number; h: number };
  onUserAdjustedMap: () => void;
  /** 返回 true 表示已命中组团或单桩，不再触发空白双击放大 */
  onMapTap: (clientX: number, clientY: number, targetEl: EventTarget | null) => boolean;
}

export function useMapCamera({
  campus,
  containerRef,
  mapStageRef,
  getVisibleMapBox,
  onUserAdjustedMap,
  onMapTap,
}: UseMapCameraOptions) {
  const [containerSize, setContainerSize] = useState<{ w: number; h: number }>({
    w: typeof window !== 'undefined' ? window.innerWidth : 390,
    h: typeof window !== 'undefined' ? Math.max(320, window.innerHeight - 48) : 750,
  });

  const stageOffsetRef = useRef<{ left: number; top: number }>({ left: 0, top: 48 });

  const [camera, setCamera] = useState<CameraState>({ scale: 0.3, tx: 0, ty: 0 });
  const cameraRef = useRef<CameraState>(camera);

  const [isAnimatingCamera, setIsAnimatingCamera] = useState(false);
  const cameraAnimRafRef = useRef<number>(0);
  const pendingCommitRafRef = useRef<number>(0);

  // 最新回调 ref，避免 wheel 事件监听反复解绑重绑
  const getVisibleMapBoxRef = useRef(getVisibleMapBox);
  getVisibleMapBoxRef.current = getVisibleMapBox;
  const onUserAdjustedMapRef = useRef(onUserAdjustedMap);
  onUserAdjustedMapRef.current = onUserAdjustedMap;
  const onMapTapRef = useRef(onMapTap);
  onMapTapRef.current = onMapTap;

  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const tapCandidateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startTime: number;
    moved: boolean;
  } | null>(null);
  const lastEmptyTapRef = useRef<{ time: number; x: number; y: number }>({
    time: 0,
    x: 0,
    y: 0,
  });

  const refreshStageOffset = useCallback(() => {
    const stage = mapStageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    stageOffsetRef.current = { left: rect.left, top: rect.top };
  }, [mapStageRef]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;

    const updateSize = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize((prev) =>
          Math.abs(prev.w - rect.width) < 0.5 && Math.abs(prev.h - rect.height) < 0.5
            ? prev
            : { w: rect.width, h: rect.height }
        );
      }
      refreshStageOffset();
    };
    updateSize();

    const ro = new ResizeObserver(updateSize);
    ro.observe(node);
    return () => ro.disconnect();
  }, [containerRef, refreshStageOffset]);

  const { fitScale, minScale, maxScale } = useMemo(() => {
    const b = CAMPUS_VIEW_BOUNDS[campus];
    const spanW = b.maxX - b.minX;
    const spanH = b.maxY - b.minY;
    const fit = Math.min(
      Math.max(120, containerSize.w - 32) / spanW,
      Math.max(120, containerSize.h - 48) / spanH
    );
    return {
      fitScale: fit,
      minScale: fit * 0.82,
      maxScale: Math.max(4.0, fit * 13),
    };
  }, [campus, containerSize.w, containerSize.h]);

  const computeOverviewCamera = useCallback(
    (targetCampus: CampusCode, w: number, h: number): CameraState => {
      const b = CAMPUS_VIEW_BOUNDS[targetCampus];
      const spanW = b.maxX - b.minX;
      const spanH = b.maxY - b.minY;
      const s = Math.min(Math.max(120, w - 32) / spanW, Math.max(120, h - 48) / spanH);
      const cx = (b.minX + b.maxX) * 0.5;
      const cy = (b.minY + b.maxY) * 0.5;
      return {
        scale: s,
        tx: w * 0.5 - cx * s,
        ty: h * 0.5 - cy * s,
      };
    },
    []
  );

  const clampCamera = useCallback(
    (next: CameraState, visibleW: number, visibleH: number): CameraState => {
      const b = CAMPUS_VIEW_BOUNDS[campus];
      const s = clamp(next.scale, minScale, maxScale);
      const padX = visibleW * 0.5;
      const padY = visibleH * 0.5;

      const minTx = padX - b.maxX * s;
      const maxTx = visibleW - padX - b.minX * s;
      const minTy = padY - b.maxY * s;
      const maxTy = visibleH - padY - b.minY * s;

      const tx = minTx <= maxTx ? clamp(next.tx, minTx, maxTx) : (minTx + maxTx) * 0.5;
      const ty = minTy <= maxTy ? clamp(next.ty, minTy, maxTy) : (minTy + maxTy) * 0.5;

      return { scale: s, tx, ty };
    },
    [campus, minScale, maxScale]
  );

  const cancelCameraAnimation = useCallback(() => {
    if (cameraAnimRafRef.current) {
      window.cancelAnimationFrame(cameraAnimRafRef.current);
      cameraAnimRafRef.current = 0;
    }
    setIsAnimatingCamera(false);
  }, []);

  /**
   * rAF 合并提交：高频 120-240Hz 拖拽/滚轮/捏合事件先累加至 cameraRef，每帧仅触发一次 React 状态更新
   */
  const scheduleCameraCommit = useCallback((next: CameraState) => {
    cameraRef.current = next;
    if (pendingCommitRafRef.current) return;
    pendingCommitRafRef.current = window.requestAnimationFrame(() => {
      pendingCommitRafRef.current = 0;
      setCamera(cameraRef.current);
    });
  }, []);

  const setCameraImmediate = useCallback((next: CameraState) => {
    if (pendingCommitRafRef.current) {
      window.cancelAnimationFrame(pendingCommitRafRef.current);
      pendingCommitRafRef.current = 0;
    }
    cameraRef.current = next;
    setCamera(next);
  }, []);

  const animateCameraTo = useCallback(
    (target: CameraState, durationMs = 300) => {
      cancelCameraAnimation();
      if (pendingCommitRafRef.current) {
        window.cancelAnimationFrame(pendingCommitRafRef.current);
        pendingCommitRafRef.current = 0;
      }
      const from = cameraRef.current;
      const startTime = performance.now();
      setIsAnimatingCamera(true);

      const tick = (now: number) => {
        const elapsed = now - startTime;
        const p = Math.min(1, elapsed / durationMs);
        const e = solveSmoothBezier(p);
        const frameCam: CameraState = {
          scale: from.scale + (target.scale - from.scale) * e,
          tx: from.tx + (target.tx - from.tx) * e,
          ty: from.ty + (target.ty - from.ty) * e,
        };
        cameraRef.current = frameCam;
        setCamera(frameCam);
        if (p < 1) {
          cameraAnimRafRef.current = window.requestAnimationFrame(tick);
        } else {
          cameraAnimRafRef.current = 0;
          setIsAnimatingCamera(false);
        }
      };

      cameraAnimRafRef.current = window.requestAnimationFrame(tick);
    },
    [cancelCameraAnimation]
  );

  useEffect(() => {
    return () => {
      if (cameraAnimRafRef.current) window.cancelAnimationFrame(cameraAnimRafRef.current);
      if (pendingCommitRafRef.current) window.cancelAnimationFrame(pendingCommitRafRef.current);
    };
  }, []);

  // 滚轮缩放（零强制回流 + rAF 帧合并）
  useEffect(() => {
    const stage = mapStageRef.current;
    if (!stage) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelCameraAnimation();
      onUserAdjustedMapRef.current();

      const offset = stageOffsetRef.current;
      const px = e.clientX - offset.left;
      const py = e.clientY - offset.top;
      const cur = cameraRef.current;

      const zoomFactor = Math.exp(-e.deltaY * 0.0016);
      const nextScale = clamp(cur.scale * zoomFactor, minScale, maxScale);
      const anchorX = (px - cur.tx) / cur.scale;
      const anchorY = (py - cur.ty) / cur.scale;

      const box = getVisibleMapBoxRef.current();
      scheduleCameraCommit(
        clampCamera(
          {
            scale: nextScale,
            tx: px - anchorX * nextScale,
            ty: py - anchorY * nextScale,
          },
          box.w,
          box.h
        )
      );
    };

    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [mapStageRef, minScale, maxScale, clampCamera, cancelCameraAnimation, scheduleCameraCommit]);

  const handleMapPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      cancelCameraAnimation();
      refreshStageOffset();

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointersRef.current.size === 1) {
        tapCandidateRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startTime: performance.now(),
          moved: false,
        };
      } else if (tapCandidateRef.current) {
        tapCandidateRef.current.moved = true;
      }
    },
    [cancelCameraAnimation, refreshStageOffset]
  );

  const handleMapPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const pointers = activePointersRef.current;
      const prevPt = pointers.get(e.pointerId);
      if (!prevPt) return;

      if (
        tapCandidateRef.current &&
        !tapCandidateRef.current.moved &&
        Math.hypot(
          e.clientX - tapCandidateRef.current.startX,
          e.clientY - tapCandidateRef.current.startY
        ) > 6
      ) {
        tapCandidateRef.current.moved = true;
      }

      const box = getVisibleMapBoxRef.current();

      if (pointers.size === 1) {
        const dx = e.clientX - prevPt.x;
        const dy = e.clientY - prevPt.y;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) {
          onUserAdjustedMapRef.current();
          const cur = cameraRef.current;
          scheduleCameraCommit(
            clampCamera(
              {
                scale: cur.scale,
                tx: cur.tx + dx,
                ty: cur.ty + dy,
              },
              box.w,
              box.h
            )
          );
        }
        return;
      }

      if (pointers.size >= 2) {
        const entries = Array.from(pointers.entries());
        const [idA, ptA] = entries[0];
        const [idB, ptB] = entries[1];

        const nextA = idA === e.pointerId ? { x: e.clientX, y: e.clientY } : ptA;
        const nextB = idB === e.pointerId ? { x: e.clientX, y: e.clientY } : ptB;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        const offset = stageOffsetRef.current;
        const prevMidX = (ptA.x + ptB.x) * 0.5 - offset.left;
        const prevMidY = (ptA.y + ptB.y) * 0.5 - offset.top;
        const nextMidX = (nextA.x + nextB.x) * 0.5 - offset.left;
        const nextMidY = (nextA.y + nextB.y) * 0.5 - offset.top;

        const prevDist = Math.max(12, Math.hypot(ptA.x - ptB.x, ptA.y - ptB.y));
        const nextDist = Math.max(12, Math.hypot(nextA.x - nextB.x, nextA.y - nextB.y));
        const ratio = nextDist / prevDist;

        onUserAdjustedMapRef.current();

        const cur = cameraRef.current;
        const nextScale = clamp(cur.scale * ratio, minScale, maxScale);
        const anchorX = (prevMidX - cur.tx) / cur.scale;
        const anchorY = (prevMidY - cur.ty) / cur.scale;

        scheduleCameraCommit(
          clampCamera(
            {
              scale: nextScale,
              tx: nextMidX - anchorX * nextScale,
              ty: nextMidY - anchorY * nextScale,
            },
            box.w,
            box.h
          )
        );
      }
    },
    [clampCamera, minScale, maxScale, scheduleCameraCommit]
  );

  const finishMapPointer = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, isCancel: boolean) => {
      const pointers = activePointersRef.current;
      pointers.delete(e.pointerId);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }

      const tap = tapCandidateRef.current;
      if (
        !isCancel &&
        tap &&
        tap.pointerId === e.pointerId &&
        !tap.moved &&
        pointers.size === 0 &&
        performance.now() - tap.startTime < 480
      ) {
        if (onMapTapRef.current(e.clientX, e.clientY, e.target)) {
          tapCandidateRef.current = null;
          return;
        }

        const now = performance.now();
        const prevEmpty = lastEmptyTapRef.current;
        if (
          now - prevEmpty.time < 290 &&
          Math.hypot(e.clientX - prevEmpty.x, e.clientY - prevEmpty.y) < 26
        ) {
          lastEmptyTapRef.current = { time: 0, x: 0, y: 0 };
          const offset = stageOffsetRef.current;
          const px = e.clientX - offset.left;
          const py = e.clientY - offset.top;
          const cur = cameraRef.current;
          const nextScale = clamp(cur.scale * 1.75, minScale, maxScale);
          const anchorX = (px - cur.tx) / cur.scale;
          const anchorY = (py - cur.ty) / cur.scale;
          const box = getVisibleMapBoxRef.current();
          animateCameraTo(
            clampCamera(
              {
                scale: nextScale,
                tx: px - anchorX * nextScale,
                ty: py - anchorY * nextScale,
              },
              box.w,
              box.h
            ),
            240
          );
        } else {
          lastEmptyTapRef.current = { time: now, x: e.clientX, y: e.clientY };
        }
      }

      if (pointers.size === 0) {
        tapCandidateRef.current = null;
      }
    },
    [minScale, maxScale, clampCamera, animateCameraTo]
  );

  return {
    containerSize,
    stageOffsetRef,
    camera,
    cameraRef,
    fitScale,
    minScale,
    maxScale,
    isAnimatingCamera,
    computeOverviewCamera,
    clampCamera,
    cancelCameraAnimation,
    animateCameraTo,
    setCameraImmediate,
    scheduleCameraCommit,
    handleMapPointerDown,
    handleMapPointerMove,
    finishMapPointer,
  };
}
