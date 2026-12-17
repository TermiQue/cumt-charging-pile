import React, { useCallback, useRef, useState } from 'react';
import { CLOSE_RATIO_THRESHOLD } from '../components/map/MapGroupPanel';
import { clamp } from '../utils/pileUtils';
import { CameraState } from './useMapCamera';

// 移动端底部上滑面板比例常量
export const DEFAULT_SHEET_RATIO = 0.54;
export const MIN_OPEN_SHEET_RATIO = 0.24;
export const DETAIL_EXPANDED_SHEET_RATIO = 0.88;
export const MAX_OPEN_SHEET_RATIO = 0.88;
const HARD_CLOSE_RATIO = 0.12;

// PC 桌面端右侧平铺侧栏宽度常量
export const DEFAULT_DRAWER_WIDTH = 420;
const MIN_DRAWER_WIDTH = 340;
const MAX_DRAWER_WIDTH = 580;
const CLOSE_DRAWER_WIDTH_THRESHOLD = 220;

interface UseMapPanelDragOptions {
  containerSize: { w: number; h: number };
  cameraRef: React.MutableRefObject<CameraState>;
  sheetRatioRef: React.MutableRefObject<number>;
  drawerWidthRef: React.MutableRefObject<number>;
  setSheetRatio: (ratio: number) => void;
  setDrawerWidth: (width: number) => void;
  scheduleCameraCommit: (next: CameraState) => void;
  setCameraImmediate: (next: CameraState) => void;
  cancelCameraAnimation: () => void;
  closeGroupPanel: () => void;
}

export function useMapPanelDrag({
  containerSize,
  cameraRef,
  sheetRatioRef,
  drawerWidthRef,
  setSheetRatio,
  setDrawerWidth,
  scheduleCameraCommit,
  setCameraImmediate,
  cancelCameraAnimation,
  closeGroupPanel,
}: UseMapPanelDragOptions) {
  const [isDraggingSheet, setIsDraggingSheet] = useState(false);
  const [isDraggingDrawer, setIsDraggingDrawer] = useState(false);

  const sheetDragRef = useRef<{
    active: boolean;
    pointerId: number;
    startY: number;
    startRatio: number;
    startCamTy: number;
    samples: Array<{ y: number; t: number }>;
  }>({
    active: false,
    pointerId: -1,
    startY: 0,
    startRatio: 0,
    startCamTy: 0,
    samples: [],
  });

  const drawerDragRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startWidth: number;
    startCamTx: number;
    samples: Array<{ x: number; t: number }>;
  }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startWidth: DEFAULT_DRAWER_WIDTH,
    startCamTx: 0,
    samples: [],
  });

  // 移动端底部上滑面板上边缘拖拽调节占比与下滑加速度关闭
  const handleSheetEdgePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      cancelCameraAnimation();

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      const now = performance.now();
      sheetDragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startY: e.clientY,
        startRatio: sheetRatioRef.current,
        startCamTy: cameraRef.current.ty,
        samples: [{ y: e.clientY, t: now }],
      };
      setIsDraggingSheet(true);
    },
    [cancelCameraAnimation, sheetRatioRef, cameraRef]
  );

  const handleSheetEdgePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const st = sheetDragRef.current;
      if (!st.active || st.pointerId !== e.pointerId) return;

      const now = performance.now();
      st.samples.push({ y: e.clientY, t: now });
      while (st.samples.length > 14 && now - st.samples[0].t > 160) {
        st.samples.shift();
      }

      const deltaY = e.clientY - st.startY;
      const rawRatio = st.startRatio - deltaY / Math.max(200, containerSize.h);
      const clampedRatio = clamp(rawRatio, 0.04, MAX_OPEN_SHEET_RATIO);

      if (rawRatio <= HARD_CLOSE_RATIO && deltaY > 36) {
        st.active = false;
        setIsDraggingSheet(false);
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // ignore
        }
        closeGroupPanel();
        return;
      }

      sheetRatioRef.current = clampedRatio;
      setSheetRatio(clampedRatio);

      const deltaUpperH = containerSize.h * (st.startRatio - clampedRatio);
      const cur = cameraRef.current;
      scheduleCameraCommit({
        ...cur,
        ty: st.startCamTy + deltaUpperH * 0.5,
      });
    },
    [containerSize.h, closeGroupPanel, sheetRatioRef, setSheetRatio, cameraRef, scheduleCameraCommit]
  );

  const finishSheetEdgePointer = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, isCancel: boolean) => {
      const st = sheetDragRef.current;
      if (!st.active || st.pointerId !== e.pointerId) return;

      st.active = false;
      setIsDraggingSheet(false);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }

      if (isCancel) {
        if (sheetRatioRef.current < CLOSE_RATIO_THRESHOLD) {
          closeGroupPanel();
        }
        return;
      }

      const now = performance.now();
      const lastSample = st.samples[st.samples.length - 1];
      const pausedBeforeRelease = lastSample ? now - lastSample.t > 95 : false;

      if (!pausedBeforeRelease) {
        st.samples.push({ y: e.clientY, t: now });
      }

      const totalDy = e.clientY - st.startY;
      let shouldFlickClose = false;

      if (!pausedBeforeRelease && totalDy > 22 && st.samples.length >= 2) {
        let windowStartIdx = Math.max(0, st.samples.length - 2);
        for (let i = 0; i < st.samples.length - 1; i++) {
          if (now - st.samples[i].t <= 135) {
            windowStartIdx = i;
            break;
          }
        }

        const recent = st.samples.slice(windowStartIdx);
        const first = recent[0];
        const last = recent[recent.length - 1];
        const dtTotal = Math.max(10, last.t - first.t);
        const vOverall = (last.y - first.y) / dtTotal;

        let vEnd = vOverall;
        let accelDown = vOverall / dtTotal;

        if (recent.length >= 3) {
          const mid = recent[Math.floor(recent.length / 2)];
          const dt1 = Math.max(8, mid.t - first.t);
          const dt2 = Math.max(8, last.t - mid.t);
          const v1 = (mid.y - first.y) / dt1;
          const v2 = (last.y - mid.y) / dt2;
          vEnd = v2;
          accelDown = (v2 - Math.min(v1, v2 * 0.5)) / Math.max(10, (dt1 + dt2) * 0.5);
        }

        if (vEnd >= 0.56 || (accelDown >= 0.0032 && vEnd >= 0.24)) {
          shouldFlickClose = true;
        }
      }

      if (shouldFlickClose || sheetRatioRef.current < CLOSE_RATIO_THRESHOLD) {
        closeGroupPanel();
        return;
      }

      const settledRatio = clamp(
        sheetRatioRef.current,
        MIN_OPEN_SHEET_RATIO,
        MAX_OPEN_SHEET_RATIO
      );
      if (Math.abs(settledRatio - sheetRatioRef.current) > 0.002) {
        const deltaUpperH = containerSize.h * (sheetRatioRef.current - settledRatio);
        sheetRatioRef.current = settledRatio;
        setSheetRatio(settledRatio);
        const cur = cameraRef.current;
        setCameraImmediate({
          ...cur,
          ty: cur.ty + deltaUpperH * 0.5,
        });
      }
    },
    [containerSize.h, closeGroupPanel, sheetRatioRef, setSheetRatio, cameraRef, setCameraImmediate]
  );

  // PC 桌面端右侧抽屉左边缘拖拽调节宽度与右滑关闭
  const handleDrawerEdgePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      cancelCameraAnimation();

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      const now = performance.now();
      drawerDragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        startWidth: drawerWidthRef.current,
        startCamTx: cameraRef.current.tx,
        samples: [{ x: e.clientX, t: now }],
      };
      setIsDraggingDrawer(true);
    },
    [cancelCameraAnimation, drawerWidthRef, cameraRef]
  );

  const handleDrawerEdgePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const st = drawerDragRef.current;
      if (!st.active || st.pointerId !== e.pointerId) return;

      const now = performance.now();
      st.samples.push({ x: e.clientX, t: now });
      while (st.samples.length > 12 && now - st.samples[0].t > 160) {
        st.samples.shift();
      }

      const dx = e.clientX - st.startX;
      const rawW = st.startWidth - dx;
      if (rawW <= 130 && dx > 60) {
        st.active = false;
        setIsDraggingDrawer(false);
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // ignore
        }
        closeGroupPanel();
        return;
      }

      const nextW = clamp(rawW, 160, Math.min(MAX_DRAWER_WIDTH, containerSize.w * 0.52));
      drawerWidthRef.current = nextW;
      setDrawerWidth(nextW);
      const deltaVisW = st.startWidth - nextW;
      const cur = cameraRef.current;
      scheduleCameraCommit({
        ...cur,
        tx: st.startCamTx + deltaVisW * 0.5,
      });
    },
    [containerSize.w, closeGroupPanel, drawerWidthRef, setDrawerWidth, cameraRef, scheduleCameraCommit]
  );

  const finishDrawerEdgePointer = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const st = drawerDragRef.current;
      if (!st.active || st.pointerId !== e.pointerId) return;

      st.active = false;
      setIsDraggingDrawer(false);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }

      const now = performance.now();
      const first = st.samples[0];
      const dt = Math.max(12, now - (first?.t ?? now));
      const vx = first ? (e.clientX - first.x) / dt : 0;

      if (
        drawerWidthRef.current < CLOSE_DRAWER_WIDTH_THRESHOLD ||
        (vx > 0.65 && e.clientX - st.startX > 45)
      ) {
        closeGroupPanel();
        return;
      }

      const settledW = clamp(
        drawerWidthRef.current,
        MIN_DRAWER_WIDTH,
        Math.min(MAX_DRAWER_WIDTH, containerSize.w * 0.52)
      );
      if (Math.abs(settledW - drawerWidthRef.current) > 1) {
        const deltaVisW = drawerWidthRef.current - settledW;
        drawerWidthRef.current = settledW;
        setDrawerWidth(settledW);
        const cur = cameraRef.current;
        setCameraImmediate({
          ...cur,
          tx: cur.tx + deltaVisW * 0.5,
        });
      }
    },
    [containerSize.w, closeGroupPanel, drawerWidthRef, setDrawerWidth, cameraRef, setCameraImmediate]
  );

  return {
    isDraggingSheet,
    isDraggingDrawer,
    handleSheetEdgePointerDown,
    handleSheetEdgePointerMove,
    finishSheetEdgePointer,
    handleDrawerEdgePointerDown,
    handleDrawerEdgePointerMove,
    finishDrawerEdgePointer,
  };
}
