import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import miniMapData from '../data/campusMiniMap.json';
import { CampusCode, ChargingPileItem, PileLiveStatus } from '../types';
import { PileRow } from './PileRow';

interface CampusVectorLayer {
  c: string;
  p: string;
  pl?: string;
  w: string;
  cr: string;
  mr?: string;
  fp?: string;
  b: string;
  l: Array<[number, number, string, number?]>;
  piles: Array<[string, string, number, number]>;
}

interface CampusBoundsConfig {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const CAMPUS_VIEW_BOUNDS: Record<CampusCode, CampusBoundsConfig> = {
  nh: { minX: 70, maxX: 1710, minY: 255, maxY: 1515 },
  wc: { minX: 55, maxX: 1150, minY: 55, maxY: 1025 },
};

const DEFAULT_SHEET_RATIO = 0.54;
const MIN_OPEN_SHEET_RATIO = 0.24;
const DETAIL_EXPANDED_SHEET_RATIO = 0.88;
const MAX_OPEN_SHEET_RATIO = 0.88;
const CLOSE_RATIO_THRESHOLD = 0.22;
const HARD_CLOSE_RATIO = 0.12;

interface PileGroupCluster {
  key: string;
  baseName: string;
  x: number;
  y: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  piles: ChargingPileItem[];
}

interface CameraState {
  scale: number;
  tx: number;
  ty: number;
}

interface CampusMapModeProps {
  campus: CampusCode;
  piles: ChargingPileItem[];
  statuses: Record<string, PileLiveStatus>;
  updateTimeText: string;
  isLoggedIn: boolean;
  pinnedSet: Set<string>;
  pinBusy: boolean;
  onObserveChange: (suid: string, isNear: boolean, isStrictlyVisible: boolean) => void;
  onRequireAuthForPin: () => void;
  onPinToggle: (suid: string, currentlyPinned: boolean) => void;
  onInspectPort: (suid: string) => void;
  onTrackExpand: (suid: string) => void;
  onTrackGroupVisit: (groupKey: string, suids: string[]) => void;
  onActiveFocusChange: (focusSuids: string[], expandedSuid: string | null) => void;
}

export function deriveGroupBaseName(displayName: string): string {
  let base = displayName.replace(/（[^）]+）$/, '').trim();
  if (base.startsWith('机电学院')) {
    base = '机电学院';
  } else if (base.startsWith('学15')) {
    base = '学15';
  }
  return base;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function solveSmoothBezier(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  let lo = 0;
  let hi = 1;
  let u = t;
  for (let i = 0; i < 12; i++) {
    u = (lo + hi) * 0.5;
    const inv = 1 - u;
    const x = 0.96 * u * inv * inv + u * u * u;
    if (x < t) lo = u;
    else hi = u;
  }
  const inv = 1 - u;
  return 2.16 * u * inv * inv + 3 * u * u * inv + u * u * u;
}

export const CampusMapMode: React.FC<CampusMapModeProps> = ({
  campus,
  piles,
  statuses,
  updateTimeText,
  isLoggedIn,
  pinnedSet,
  pinBusy,
  onObserveChange,
  onRequireAuthForPin,
  onPinToggle,
  onInspectPort,
  onTrackExpand,
  onTrackGroupVisit,
  onActiveFocusChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapStageRef = useRef<HTMLDivElement | null>(null);
  const sheetScrollRef = useRef<HTMLDivElement | null>(null);

  const [containerSize, setContainerSize] = useState<{ w: number; h: number }>({
    w: typeof window !== 'undefined' ? window.innerWidth : 390,
    h: typeof window !== 'undefined' ? Math.max(320, window.innerHeight - 48) : 750,
  });

  const [camera, setCamera] = useState<CameraState>({ scale: 0.3, tx: 0, ty: 0 });
  const cameraRef = useRef<CameraState>(camera);
  cameraRef.current = camera;

  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [sheetRatio, setSheetRatio] = useState<number>(0);
  const sheetRatioRef = useRef<number>(0);
  sheetRatioRef.current = sheetRatio;

  const [isDraggingSheet, setIsDraggingSheet] = useState(false);
  const [isAnimatingCamera, setIsAnimatingCamera] = useState(false);
  const [sheetExpandedSuid, setSheetExpandedSuid] = useState<string | null>(null);

  const cameraAnimRafRef = useRef<number>(0);
  const sheetScrollAnimRafRef = useRef<number>(0);
  const preFocusCameraRef = useRef<CameraState | null>(null);
  const preDetailSheetRatioRef = useRef<number | null>(null);
  const userAdjustedMapInSheetRef = useRef<boolean>(false);
  const initializedCampusRef = useRef<CampusCode | null>(null);

  // 地图手势指针状态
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

  // 底部信息面板拖拽状态（用于占比调节、阈值关闭与下滑加速度识别）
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

  const campusGeo = useMemo(
    () =>
      (campus === 'nh' ? miniMapData.nh : miniMapData.wc) as unknown as CampusVectorLayer,
    [campus]
  );

  // 按照充电桩组聚合当前校区所有桩（与后端距离组排序规则完全一致）
  const groups = useMemo<PileGroupCluster[]>(() => {
    const map = new Map<string, ChargingPileItem[]>();
    for (const p of piles) {
      if (p.campusCode !== campus) continue;
      const baseName = deriveGroupBaseName(p.name);
      const key = `${campus}:${baseName}`;
      const list = map.get(key);
      if (list) list.push(p);
      else map.set(key, [p]);
    }

    const out: PileGroupCluster[] = [];
    map.forEach((groupPiles, key) => {
      let sumX = 0;
      let sumY = 0;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of groupPiles) {
        sumX += p.mapX;
        sumY += p.mapY;
        if (p.mapX < minX) minX = p.mapX;
        if (p.mapX > maxX) maxX = p.mapX;
        if (p.mapY < minY) minY = p.mapY;
        if (p.mapY > maxY) maxY = p.mapY;
      }
      const n = groupPiles.length;
      out.push({
        key,
        baseName: deriveGroupBaseName(groupPiles[0].name),
        x: sumX / n,
        y: sumY / n,
        minX,
        maxX,
        minY,
        maxY,
        piles: groupPiles,
      });
    });
    return out;
  }, [piles, campus]);

  // 计算每组充电桩的三态实时颜色与汇总统计
  const groupStatusMeta = useMemo(() => {
    const meta = new Map<
      string,
      {
        color: string;
        loaded: boolean;
        available: number;
        almostFull: number;
        totalPorts: number;
      }
    >();

    for (const g of groups) {
      let loadedCount = 0;
      let available = 0;
      let almostFull = 0;
      let totalPorts = 0;

      for (const p of g.piles) {
        const st = statuses[p.suid];
        totalPorts += st?.portCount || p.portCount || 12;
        if (st && st.ports && st.ports.length > 0) {
          loadedCount += 1;
          available += st.availableCount || 0;
          almostFull += st.almostFullCount || 0;
        }
      }

      let color = '#94A3B8';
      if (loadedCount > 0) {
        if (available > 0) {
          color = '#428675'; // 重点色1：存在可用
        } else if (almostFull > 0) {
          color = '#007AFF'; // 重点色3：不存在可用但存在将满
        } else {
          color = '#AB372F'; // 重点色2：均占用
        }
      }

      meta.set(g.key, {
        color,
        loaded: loadedCount > 0,
        available,
        almostFull,
        totalPorts,
      });
    }
    return meta;
  }, [groups, statuses]);

  const selectedGroup = useMemo(
    () => (selectedGroupKey ? groups.find((g) => g.key === selectedGroupKey) || null : null),
    [groups, selectedGroupKey]
  );

  // 同步当前地图模式焦点桩与展开详情桩给上层，用于手动刷新计入频率及展开期间取消置顶延迟重排
  useEffect(() => {
    if (sheetExpandedSuid) {
      onActiveFocusChange([sheetExpandedSuid], sheetExpandedSuid);
    } else if (selectedGroup) {
      onActiveFocusChange(
        selectedGroup.piles.map((p) => p.suid),
        null
      );
    } else {
      onActiveFocusChange([], null);
    }
  }, [selectedGroup, sheetExpandedSuid, onActiveFocusChange]);

  // 测量地图全屏容器尺寸
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;

    const updateSize = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize({ w: rect.width, h: rect.height });
      }
    };
    updateSize();

    const ro = new ResizeObserver(updateSize);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  const { fitScale, minScale, maxScale } = useMemo(() => {
    const b = CAMPUS_VIEW_BOUNDS[campus];
    const spanW = b.maxX - b.minX;
    const spanH = b.maxY - b.minY;
    const fit = Math.min(
      Math.max(120, containerSize.w - 24) / spanW,
      Math.max(120, containerSize.h - 40) / spanH
    );
    return {
      fitScale: fit,
      minScale: fit * 0.82,
      maxScale: Math.max(3.6, fit * 13),
    };
  }, [campus, containerSize.w, containerSize.h]);

  const computeOverviewCamera = useCallback(
    (targetCampus: CampusCode, w: number, h: number): CameraState => {
      const b = CAMPUS_VIEW_BOUNDS[targetCampus];
      const spanW = b.maxX - b.minX;
      const spanH = b.maxY - b.minY;
      const s = Math.min(Math.max(120, w - 24) / spanW, Math.max(120, h - 40) / spanH);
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
    (next: CameraState, visibleHeight: number): CameraState => {
      const b = CAMPUS_VIEW_BOUNDS[campus];
      const s = clamp(next.scale, minScale, maxScale);
      const padX = containerSize.w * 0.42;
      const padY = Math.max(110, visibleHeight * 0.45);

      const minTx = padX - b.maxX * s;
      const maxTx = containerSize.w - padX - b.minX * s;
      const minTy = padY - b.maxY * s;
      const maxTy = visibleHeight - padY - b.minY * s;

      const tx =
        minTx <= maxTx ? clamp(next.tx, minTx, maxTx) : (minTx + maxTx) * 0.5;
      const ty =
        minTy <= maxTy ? clamp(next.ty, minTy, maxTy) : (minTy + maxTy) * 0.5;

      return { scale: s, tx, ty };
    },
    [campus, containerSize.w, minScale, maxScale]
  );

  const cancelCameraAnimation = useCallback(() => {
    if (cameraAnimRafRef.current) {
      window.cancelAnimationFrame(cameraAnimRafRef.current);
      cameraAnimRafRef.current = 0;
    }
    setIsAnimatingCamera(false);
  }, []);

  const animateCameraTo = useCallback(
    (target: CameraState, durationMs = 300) => {
      cancelCameraAnimation();
      const from = cameraRef.current;
      const startTime = performance.now();
      setIsAnimatingCamera(true);

      const tick = (now: number) => {
        const elapsed = now - startTime;
        const p = Math.min(1, elapsed / durationMs);
        const e = solveSmoothBezier(p);
        setCamera({
          scale: from.scale + (target.scale - from.scale) * e,
          tx: from.tx + (target.tx - from.tx) * e,
          ty: from.ty + (target.ty - from.ty) * e,
        });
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
      if (sheetScrollAnimRafRef.current) window.cancelAnimationFrame(sheetScrollAnimRafRef.current);
    };
  }, []);

  // 初次进入或切换校区时重置全屏地图视野并收起底部面板
  useEffect(() => {
    if (containerSize.w <= 0 || containerSize.h <= 0) return;
    if (initializedCampusRef.current !== campus) {
      initializedCampusRef.current = campus;
      cancelCameraAnimation();
      setSelectedGroupKey(null);
      setSheetRatio(0);
      setSheetExpandedSuid(null);
      preFocusCameraRef.current = null;
      preDetailSheetRatioRef.current = null;
      userAdjustedMapInSheetRef.current = false;
      setCamera(computeOverviewCamera(campus, containerSize.w, containerSize.h));
    }
  }, [campus, containerSize.w, containerSize.h, cancelCameraAnimation, computeOverviewCamera]);

  // 聚焦某一充电桩组：底部滑出信息面板，地图缩小到上部分并居中聚焦该组
  const focusOnGroup = useCallback(
    (group: PileGroupCluster) => {
      const wasClosed = sheetRatioRef.current <= 0.01;
      if (wasClosed) {
        preFocusCameraRef.current = cameraRef.current;
        userAdjustedMapInSheetRef.current = false;
      }

      // 若此前因展开单桩详情处于地图最小化态，点击新组时恢复标准面板比例
      const baseRatio =
        sheetExpandedSuid !== null && preDetailSheetRatioRef.current !== null
          ? preDetailSheetRatioRef.current
          : sheetRatioRef.current;

      const nextRatio =
        wasClosed || baseRatio < MIN_OPEN_SHEET_RATIO || sheetExpandedSuid !== null
          ? preDetailSheetRatioRef.current ?? DEFAULT_SHEET_RATIO
          : baseRatio;

      preDetailSheetRatioRef.current = null;

      const upperH = Math.max(120, containerSize.h * (1 - nextRatio));
      const focusSpanX = Math.max(250, group.maxX - group.minX + 165);
      const focusSpanY = Math.max(180, group.maxY - group.minY + 130);
      const idealScale = Math.min(
        Math.max(100, containerSize.w - 36) / focusSpanX,
        Math.max(90, upperH - 32) / focusSpanY
      );
      const targetScale = clamp(idealScale, fitScale * 2.35, maxScale * 0.85);

      const targetCam: CameraState = clampCamera(
        {
          scale: targetScale,
          tx: containerSize.w * 0.5 - group.x * targetScale,
          ty: upperH * 0.5 - group.y * targetScale,
        },
        upperH
      );

      onTrackGroupVisit(
        group.key,
        group.piles.map((p) => p.suid)
      );

      setSelectedGroupKey((prevKey) => {
        if (prevKey !== group.key) {
          setSheetExpandedSuid(null);
          if (sheetScrollRef.current) {
            sheetScrollRef.current.scrollTop = 0;
          }
        }
        return group.key;
      });
      setSheetRatio(nextRatio);
      animateCameraTo(targetCam, 300);
    },
    [
      containerSize.w,
      containerSize.h,
      fitScale,
      maxScale,
      sheetExpandedSuid,
      clampCamera,
      animateCameraTo,
      onTrackGroupVisit,
    ]
  );

  // 彻底关闭底部信息面板并回到全屏地图
  const closeGroupSheet = useCallback(() => {
    const prevRatio = sheetRatioRef.current;
    setSheetRatio(0);
    setSheetExpandedSuid(null);
    setSelectedGroupKey(null);
    preDetailSheetRatioRef.current = null;

    if (
      preFocusCameraRef.current &&
      !userAdjustedMapInSheetRef.current
    ) {
      animateCameraTo(
        clampCamera(preFocusCameraRef.current, containerSize.h),
        300
      );
    } else if (prevRatio > 0.01) {
      const cur = cameraRef.current;
      const expandDeltaY = containerSize.h * prevRatio * 0.5;
      animateCameraTo(
        clampCamera(
          {
            scale: cur.scale,
            tx: cur.tx,
            ty: cur.ty + expandDeltaY,
          },
          containerSize.h
        ),
        300
      );
    }
    preFocusCameraRef.current = null;
    userAdjustedMapInSheetRef.current = false;
  }, [containerSize.h, clampCamera, animateCameraTo]);

  // 桌面端滚轮 / 触控板无级缩放（以光标位置为锚点）
  useEffect(() => {
    const stage = mapStageRef.current;
    if (!stage) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelCameraAnimation();
      if (sheetRatioRef.current > 0.01) {
        userAdjustedMapInSheetRef.current = true;
      }

      const rect = stage.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const cur = cameraRef.current;

      const zoomFactor = Math.exp(-e.deltaY * 0.0016);
      const nextScale = clamp(cur.scale * zoomFactor, minScale, maxScale);
      const anchorX = (px - cur.tx) / cur.scale;
      const anchorY = (py - cur.ty) / cur.scale;

      const visibleH = Math.max(100, containerSize.h * (1 - sheetRatioRef.current));
      setCamera(
        clampCamera(
          {
            scale: nextScale,
            tx: px - anchorX * nextScale,
            ty: py - anchorY * nextScale,
          },
          visibleH
        )
      );
    };

    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [containerSize.h, minScale, maxScale, clampCamera, cancelCameraAnimation]);

  // 查找点击位置命中的充电桩组（结合 DOM 属性与 26px 屏幕像素最近中心判定）
  const resolveTappedGroup = useCallback(
    (clientX: number, clientY: number, targetEl: EventTarget | null): PileGroupCluster | null => {
      const stage = mapStageRef.current;
      if (!stage) return null;
      const rect = stage.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const cur = cameraRef.current;

      let bestGroup: PileGroupCluster | null = null;
      let bestDist = 26;
      for (const g of groups) {
        const gxScreen = g.x * cur.scale + cur.tx;
        const gyScreen = g.y * cur.scale + cur.ty;
        const d = Math.hypot(gxScreen - sx, gyScreen - sy);
        if (d <= bestDist) {
          bestDist = d;
          bestGroup = g;
        }
      }
      if (bestGroup) return bestGroup;

      if (targetEl instanceof Element) {
        const groupNode = targetEl.closest('[data-group-key]');
        const gKey = groupNode?.getAttribute('data-group-key');
        if (gKey) {
          return groups.find((g) => g.key === gKey) || null;
        }
      }
      return null;
    },
    [groups]
  );

  // 地图画布单指平移 / 双指捏合缩放 / 点击选组
  const handleMapPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cancelCameraAnimation();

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
  };

  const handleMapPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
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

    const visibleH = Math.max(100, containerSize.h * (1 - sheetRatioRef.current));

    if (pointers.size === 1) {
      const dx = e.clientX - prevPt.x;
      const dy = e.clientY - prevPt.y;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) {
        if (sheetRatioRef.current > 0.01) {
          userAdjustedMapInSheetRef.current = true;
        }
        const cur = cameraRef.current;
        setCamera(
          clampCamera(
            {
              scale: cur.scale,
              tx: cur.tx + dx,
              ty: cur.ty + dy,
            },
            visibleH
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

      const stage = mapStageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();

      const prevMidX = (ptA.x + ptB.x) * 0.5 - rect.left;
      const prevMidY = (ptA.y + ptB.y) * 0.5 - rect.top;
      const nextMidX = (nextA.x + nextB.x) * 0.5 - rect.left;
      const nextMidY = (nextA.y + nextB.y) * 0.5 - rect.top;

      const prevDist = Math.max(12, Math.hypot(ptA.x - ptB.x, ptA.y - ptB.y));
      const nextDist = Math.max(12, Math.hypot(nextA.x - nextB.x, nextA.y - nextB.y));
      const ratio = nextDist / prevDist;

      if (sheetRatioRef.current > 0.01) {
        userAdjustedMapInSheetRef.current = true;
      }

      const cur = cameraRef.current;
      const nextScale = clamp(cur.scale * ratio, minScale, maxScale);
      const anchorX = (prevMidX - cur.tx) / cur.scale;
      const anchorY = (prevMidY - cur.ty) / cur.scale;

      setCamera(
        clampCamera(
          {
            scale: nextScale,
            tx: nextMidX - anchorX * nextScale,
            ty: nextMidY - anchorY * nextScale,
          },
          visibleH
        )
      );
    }
  };

  const finishMapPointer = (e: React.PointerEvent<HTMLDivElement>, isCancel: boolean) => {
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
      const hitGroup = resolveTappedGroup(e.clientX, e.clientY, e.target);
      if (hitGroup) {
        focusOnGroup(hitGroup);
      } else {
        // 双击空白地图区域放大
        const now = performance.now();
        const prevEmpty = lastEmptyTapRef.current;
        if (
          now - prevEmpty.time < 290 &&
          Math.hypot(e.clientX - prevEmpty.x, e.clientY - prevEmpty.y) < 26
        ) {
          lastEmptyTapRef.current = { time: 0, x: 0, y: 0 };
          const stage = mapStageRef.current;
          if (stage) {
            const rect = stage.getBoundingClientRect();
            const px = e.clientX - rect.left;
            const py = e.clientY - rect.top;
            const cur = cameraRef.current;
            const nextScale = clamp(cur.scale * 1.75, minScale, maxScale);
            const anchorX = (px - cur.tx) / cur.scale;
            const anchorY = (py - cur.ty) / cur.scale;
            const visibleH = Math.max(100, containerSize.h * (1 - sheetRatioRef.current));
            animateCameraTo(
              clampCamera(
                {
                  scale: nextScale,
                  tx: px - anchorX * nextScale,
                  ty: py - anchorY * nextScale,
                },
                visibleH
              ),
              240
            );
          }
        } else {
          lastEmptyTapRef.current = { time: now, x: e.clientX, y: e.clientY };
        }
      }
    }

    if (pointers.size === 0) {
      tapCandidateRef.current = null;
    }
  };

  // 按住信息部分上边缘拖拽调整地图与信息部分占比，支持阈值彻底关闭及快速下滑加速度直接关闭
  const handleSheetEdgePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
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
  };

  const handleSheetEdgePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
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

    // 拖拽到极低高度硬阈值时立即彻底关闭回到地图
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
      closeGroupSheet();
      return;
    }

    setSheetRatio(clampedRatio);

    // 实时同步调整上部分地图聚焦中心偏移，使聚焦的充电桩组始终居中于上部分可见地图
    const deltaUpperH = containerSize.h * (st.startRatio - clampedRatio);
    setCamera((prev) => ({
      ...prev,
      ty: st.startCamTy + deltaUpperH * 0.5,
    }));
  };

  const finishSheetEdgePointer = (
    e: React.PointerEvent<HTMLDivElement>,
    isCancel: boolean
  ) => {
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
        closeGroupSheet();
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
      // 取最近 ~130ms 窗口计算下滑末速度与下滑加速度
      const windowStartIdx = (() => {
        for (let i = 0; i < st.samples.length - 1; i++) {
          if (now - st.samples[i].t <= 135) return i;
        }
        return Math.max(0, st.samples.length - 2);
      })();

      const recent = st.samples.slice(windowStartIdx);
      const first = recent[0];
      const last = recent[recent.length - 1];
      const dtTotal = Math.max(10, last.t - first.t);
      const vOverall = (last.y - first.y) / dtTotal; // px/ms (>0 表示向下)

      let vEnd = vOverall;
      let accelDown = vOverall / dtTotal; // px/ms²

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
      closeGroupSheet();
      return;
    }

    // 保持在合法展开比例区间内
    const settledRatio = clamp(
      sheetRatioRef.current,
      MIN_OPEN_SHEET_RATIO,
      MAX_OPEN_SHEET_RATIO
    );
    if (Math.abs(settledRatio - sheetRatioRef.current) > 0.002) {
      const deltaUpperH = containerSize.h * (sheetRatioRef.current - settledRatio);
      setSheetRatio(settledRatio);
      setCamera((prev) => ({
        ...prev,
        ty: prev.ty + deltaUpperH * 0.5,
      }));
    }
  };

  // 底部面板内点击进入某桩详细信息时：信息展开、地图缩至最小；关闭详细时：返回展开前地图与面板占比
  const handleToggleSheetPileExpand = useCallback(
    (suid: string) => {
      if (sheetScrollAnimRafRef.current) {
        window.cancelAnimationFrame(sheetScrollAnimRafRef.current);
        sheetScrollAnimRafRef.current = 0;
      }

      const willOpen = sheetExpandedSuid !== suid;
      if (willOpen) {
        onTrackExpand(suid);
        if (sheetExpandedSuid === null) {
          preDetailSheetRatioRef.current = clamp(
            sheetRatioRef.current || DEFAULT_SHEET_RATIO,
            MIN_OPEN_SHEET_RATIO,
            DETAIL_EXPANDED_SHEET_RATIO
          );
        }
        setSheetRatio(DETAIL_EXPANDED_SHEET_RATIO);

        const minUpperH = Math.max(
          64,
          containerSize.h * (1 - DETAIL_EXPANDED_SHEET_RATIO)
        );
        const cur = cameraRef.current;
        const targetPile = selectedGroup?.piles.find((p) => p.suid === suid);
        const focusX = targetPile ? targetPile.mapX : selectedGroup?.x ?? 0;
        const focusY = targetPile ? targetPile.mapY : selectedGroup?.y ?? 0;

        animateCameraTo(
          clampCamera(
            {
              scale: cur.scale,
              tx: containerSize.w * 0.5 - focusX * cur.scale,
              ty: minUpperH * 0.5 - focusY * cur.scale,
            },
            minUpperH
          ),
          300
        );
      } else {
        const restoredRatio = clamp(
          Math.min(
            sheetRatioRef.current,
            preDetailSheetRatioRef.current ?? DEFAULT_SHEET_RATIO
          ),
          MIN_OPEN_SHEET_RATIO,
          MAX_OPEN_SHEET_RATIO
        );
        preDetailSheetRatioRef.current = null;
        setSheetRatio(restoredRatio);

        if (selectedGroup) {
          const restoredUpperH = Math.max(
            110,
            containerSize.h * (1 - restoredRatio)
          );
          const cur = cameraRef.current;
          animateCameraTo(
            clampCamera(
              {
                scale: cur.scale,
                tx: containerSize.w * 0.5 - selectedGroup.x * cur.scale,
                ty: restoredUpperH * 0.5 - selectedGroup.y * cur.scale,
              },
              restoredUpperH
            ),
            300
          );
        }
      }

      setSheetExpandedSuid(willOpen ? suid : null);

      if (willOpen && sheetScrollRef.current) {
        const scrollBox = sheetScrollRef.current;
        const rowEl = scrollBox.querySelector<HTMLElement>(
          `[data-suid="${CSS.escape(suid)}"]`
        );
        if (rowEl) {
          const initialOffset =
            rowEl.getBoundingClientRect().top - scrollBox.getBoundingClientRect().top;
          const startTime = performance.now();
          const durationMs = 300;

          const step = (now: number) => {
            const elapsed = now - startTime;
            const p = Math.min(1, elapsed / durationMs);
            const ease = solveSmoothBezier(p);
            const desiredOffset = initialOffset * (1 - ease);
            const curOffset =
              rowEl.getBoundingClientRect().top - scrollBox.getBoundingClientRect().top;
            const delta = curOffset - desiredOffset;
            if (Math.abs(delta) > 0.3) {
              scrollBox.scrollTop = Math.max(0, scrollBox.scrollTop + delta);
            }
            if (elapsed < 330) {
              sheetScrollAnimRafRef.current = window.requestAnimationFrame(step);
            } else {
              sheetScrollAnimRafRef.current = 0;
            }
          };

          sheetScrollAnimRafRef.current = window.requestAnimationFrame(step);
        }
      }
    },
    [
      sheetExpandedSuid,
      selectedGroup,
      containerSize.w,
      containerSize.h,
      onTrackExpand,
      clampCamera,
      animateCameraTo,
    ]
  );

  const sheetOpen = selectedGroup !== null && sheetRatio > 0.005;
  const upperHeightPercent = sheetOpen ? (1 - sheetRatio) * 100 : 100;
  const sheetHeightPercent = sheetOpen ? sheetRatio * 100 : 0;

  const invScale = 1 / Math.max(0.08, camera.scale);
  const zoomRatio = camera.scale / Math.max(0.08, fitScale);
  const showTier2Labels = zoomRatio >= 1.35;
  const showTier3Labels = zoomRatio >= 2.15;
  const showIndividualSubPiles = zoomRatio >= 2.25;

  return (
    <div
      ref={containerRef}
      className="fixed top-12 inset-x-0 bottom-0 z-10 overflow-hidden bg-[#F3F5F3] select-none"
    >
      {/* 地图模式右上角实时数据更新时间 */}
      <div
        data-map-update-time="true"
        className="absolute top-2.5 right-3.5 z-20 pointer-events-none px-2 py-0.5 rounded-md bg-white/80 backdrop-blur-sm text-[11.5px] text-[#6E6E73] tabular-nums shadow-[0_1px_3px_rgba(0,0,0,0.05)]"
      >
        {updateTimeText}
      </div>
      {/* 上部分（或全屏）可缩放平移矢量地图区域 */}
      <div
        ref={mapStageRef}
        onPointerDown={handleMapPointerDown}
        onPointerMove={handleMapPointerMove}
        onPointerUp={(e) => finishMapPointer(e, false)}
        onPointerCancel={(e) => finishMapPointer(e, true)}
        style={{
          height: `${upperHeightPercent}%`,
          touchAction: 'none',
          transition: isDraggingSheet
            ? 'none'
            : 'height 300ms cubic-bezier(0.32, 0.72, 0, 1)',
        }}
        className="relative w-full overflow-hidden bg-[#F3F5F3] cursor-grab active:cursor-grabbing"
      >
        <svg
          width={containerSize.w}
          height={Math.max(120, containerSize.h)}
          style={{
            width: `${containerSize.w}px`,
            height: `${Math.max(120, containerSize.h)}px`,
          }}
          className="block"
          aria-label={`${campus === 'nh' ? '南湖校区' : '文昌校区'}充电桩全屏地图`}
        >
          <g
            transform={`translate(${camera.tx.toFixed(2)} ${camera.ty.toFixed(2)}) scale(${camera.scale.toFixed(5)})`}
            style={{
              willChange: isAnimatingCamera || isDraggingSheet ? 'transform' : 'auto',
            }}
          >
            {/* 校区基底轮廓 */}
            <path
              d={campusGeo.c}
              fill="#FCFBF8"
              stroke="#CBD5E1"
              strokeWidth={1.6 * invScale}
              strokeDasharray={`${5 * invScale} ${3.5 * invScale}`}
            />

            {/* 绿地、运动场与广场 */}
            {campusGeo.p && <path d={campusGeo.p} fill="#E2F1E6" fillRule="evenodd" />}
            {campusGeo.pl && <path d={campusGeo.pl} fill="#EFECE6" />}

            {/* 镜湖、河道等水系 */}
            {campusGeo.w && (
              <path
                d={campusGeo.w}
                fill="#D5EBFA"
                fillRule="evenodd"
                stroke="#BFE0F5"
                strokeWidth={0.7 * invScale}
              />
            )}

            {/* 步道与内部连廊（随放大渐显细节） */}
            {campusGeo.fp && zoomRatio >= 1.15 && (
              <path
                d={campusGeo.fp}
                fill="none"
                stroke="#FFFFFF"
                strokeWidth={Math.max(1.2, 1.5 * invScale)}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={clamp((zoomRatio - 1.05) * 0.85, 0.35, 0.9)}
              />
            )}

            {/* 次干道 */}
            {campusGeo.mr && (
              <>
                <path
                  d={campusGeo.mr}
                  fill="none"
                  stroke="#E2E8F0"
                  strokeWidth={Math.max(3.6, 3.8 * invScale)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={campusGeo.mr}
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth={Math.max(2.6, 2.8 * invScale)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </>
            )}

            {/* 校园主干路网 */}
            {campusGeo.cr && (
              <>
                <path
                  d={campusGeo.cr}
                  fill="none"
                  stroke="#E2E8F0"
                  strokeWidth={Math.max(5.2, 5.2 * invScale)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={campusGeo.cr}
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth={Math.max(3.8, 4.0 * invScale)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </>
            )}

            {/* 精细楼宇轮廓（支持内院镂空） */}
            {campusGeo.b && (
              <path
                d={campusGeo.b}
                fill="#E5E8EC"
                fillRule="evenodd"
                stroke="#CBD5E1"
                strokeWidth={Math.min(1.0, 0.85 * invScale)}
              />
            )}

            {/* 分级地标与楼宇标注 */}
            {campusGeo.l.map(([lx, ly, label, rawTier], idx) => {
              const tier = rawTier ?? 2;
              if (tier === 2 && !showTier2Labels) return null;
              if (tier >= 3 && !showTier3Labels) return null;
              const fontPx = tier === 1 ? 11.2 : tier === 2 ? 10.4 : 9.8;
              return (
                <text
                  key={idx}
                  x={lx}
                  y={ly}
                  fontSize={fontPx * invScale}
                  fontWeight={tier === 1 ? '600' : '500'}
                  fill={tier === 1 ? '#475569' : '#64748B'}
                  stroke="#FCFBF8"
                  strokeWidth={2.6 * invScale}
                  paintOrder="stroke"
                  textAnchor="middle"
                  className="pointer-events-none"
                >
                  {label}
                </text>
              );
            })}

            {/* 放大或选中组时展示组内各单台充电桩的精确桩位细节点 */}
            {groups.map((g) => {
              const isSelected = selectedGroupKey === g.key;
              if (!isSelected && (!showIndividualSubPiles || g.piles.length <= 1)) {
                return null;
              }
              return g.piles.map((p) => {
                const st = statuses[p.suid];
                let dotColor = '#94A3B8';
                if (st && st.ports && st.ports.length > 0) {
                  if (st.availableCount > 0) dotColor = '#428675';
                  else if (st.almostFullCount > 0) dotColor = '#007AFF';
                  else dotColor = '#AB372F';
                }
                return (
                  <circle
                    key={p.suid}
                    cx={p.mapX}
                    cy={p.mapY}
                    r={(isSelected ? 4.2 : 3.2) * invScale}
                    fill={dotColor}
                    stroke="#FFFFFF"
                    strokeWidth={1.2 * invScale}
                    opacity={isSelected ? 0.92 : 0.78}
                    className="pointer-events-none"
                  />
                );
              });
            })}

            {/* 充电桩组可点击圆点区域（未选中组先绘制，当前选中组置顶绘制） */}
            {groups
              .slice()
              .sort((a, b) =>
                a.key === selectedGroupKey ? 1 : b.key === selectedGroupKey ? -1 : 0
              )
              .map((g) => {
                const meta = groupStatusMeta.get(g.key);
                const color = meta?.color || '#94A3B8';
                const isSelected = selectedGroupKey === g.key;
                const baseScreenR = isSelected
                  ? 9.5
                  : g.piles.length > 1
                  ? 7.8
                  : 6.8;
                const r = baseScreenR * invScale;

                return (
                  <g
                    key={g.key}
                    data-group-key={g.key}
                    role="button"
                    aria-label={`${g.baseName} 充电桩组`}
                    className="cursor-pointer"
                  >
                    {/* 宽裕的触控命中热区 */}
                    <circle
                      cx={g.x}
                      cy={g.y}
                      r={20 * invScale}
                      fill="transparent"
                    />

                    {/* 选中态呼吸光晕 */}
                    {isSelected && (
                      <circle
                        cx={g.x}
                        cy={g.y}
                        r={18 * invScale}
                        fill={color}
                        opacity="0.24"
                      />
                    )}

                    {/* 组核心状态点 */}
                    <circle
                      cx={g.x}
                      cy={g.y}
                      r={r}
                      fill={color}
                      stroke="#FFFFFF"
                      strokeWidth={(isSelected ? 2.4 : 1.9) * invScale}
                    />

                    {/* 放大或选中时在点下方显示组名 */}
                    {(isSelected || zoomRatio >= 1.85) && (
                      <text
                        x={g.x}
                        y={g.y + (baseScreenR + 11.5) * invScale}
                        fontSize={(isSelected ? 11.5 : 10.2) * invScale}
                        fontWeight={isSelected ? '600' : '500'}
                        fill="#161617"
                        stroke="#FFFFFF"
                        strokeWidth={3 * invScale}
                        paintOrder="stroke"
                        textAnchor="middle"
                        className="pointer-events-none"
                      >
                        {g.baseName}
                      </text>
                    )}
                  </g>
                );
              })}
          </g>
        </svg>
      </div>

      {/* 下方向上滑出的充电桩组信息面板 */}
      <div
        aria-hidden={!sheetOpen}
        style={{
          height: `${sheetHeightPercent}%`,
          opacity: !sheetOpen
            ? 0
            : isDraggingSheet && sheetRatio < CLOSE_RATIO_THRESHOLD
            ? clamp(sheetRatio / CLOSE_RATIO_THRESHOLD, 0.35, 1)
            : 1,
          transition: isDraggingSheet
            ? 'none'
            : 'height 300ms cubic-bezier(0.32, 0.72, 0, 1), opacity 220ms ease',
        }}
        className={`absolute inset-x-0 bottom-0 z-20 bg-white rounded-t-2xl flex flex-col ${
          sheetOpen
            ? 'pointer-events-auto border-t border-black/[0.07] shadow-[0_-6px_24px_rgba(0,0,0,0.08)]'
            : 'pointer-events-none overflow-hidden border-t-0'
        }`}
      >
        {/* 上边缘大热区拖拽手柄区（向上延伸 24px + 内部 30px + 向下延伸 12px 共 66px 垂直检测带，右侧留空不遮挡首行操作按钮） */}
        <div
          data-map-sheet-handle="true"
          onPointerDown={handleSheetEdgePointerDown}
          onPointerMove={handleSheetEdgePointerMove}
          onPointerUp={(e) => finishSheetEdgePointer(e, false)}
          onPointerCancel={(e) => finishSheetEdgePointer(e, true)}
          style={{ touchAction: 'none' }}
          className="relative z-10 shrink-0 pt-3.5 pb-3 px-4 cursor-ns-resize select-none bg-white rounded-t-2xl"
        >
          {sheetOpen && (
            <>
              <div className="absolute -top-6 inset-x-0 h-6" aria-hidden="true" />
              <div className="absolute -bottom-3 left-0 right-16 h-3" aria-hidden="true" />
            </>
          )}
          <div className="w-10 h-1 rounded-full bg-[#D1D1D6] mx-auto" />
        </div>

        {/* 组内充电桩列表（复用主界面一致的 PileRow，且 hideMiniMap=true 展开详情不再提供地图） */}
        <div
          ref={sheetScrollRef}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-white"
        >
          {selectedGroup && (
            <div className="w-full max-w-[640px] mx-auto px-4 pb-16 bg-white">
              {selectedGroup.piles.map((pile, idx) => (
                <React.Fragment key={pile.suid}>
                  <PileRow
                    pile={pile}
                    status={statuses[pile.suid]}
                    expanded={sheetExpandedSuid === pile.suid}
                    isLoggedIn={isLoggedIn}
                    isPinned={pinnedSet.has(pile.suid)}
                    pinBusy={pinBusy}
                    hideMiniMap={true}
                    onToggleExpand={handleToggleSheetPileExpand}
                    onObserveChange={onObserveChange}
                    onRequireAuthForPin={onRequireAuthForPin}
                    onPinToggle={onPinToggle}
                    onInspectPort={onInspectPort}
                  />
                  {idx < selectedGroup.piles.length - 1 && <div className="pile-divider" />}
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
