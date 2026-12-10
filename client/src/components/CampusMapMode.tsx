import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { UserCoordinates } from '../api';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { CampusCode, ChargingPileItem, PileLiveStatus } from '../types';
import {
  clamp,
  deriveGroupBaseName,
  ProjectedUserMapLocation,
  projectWgs84ToCampusMap,
  solveSmoothBezier,
} from '../utils/pileUtils';
import {
  CampusVectorLayers,
  GroupStatusSummary,
  PileGroupCluster,
} from './CampusVectorLayers';
import { PileRow } from './PileRow';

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

// 移动端底部上滑面板比例常量
const DEFAULT_SHEET_RATIO = 0.54;
const MIN_OPEN_SHEET_RATIO = 0.24;
const DETAIL_EXPANDED_SHEET_RATIO = 0.88;
const MAX_OPEN_SHEET_RATIO = 0.88;
const CLOSE_RATIO_THRESHOLD = 0.22;
const HARD_CLOSE_RATIO = 0.12;

// PC 桌面端右侧平铺侧栏宽度常量
const DEFAULT_DRAWER_WIDTH = 420;
const MIN_DRAWER_WIDTH = 340;
const MAX_DRAWER_WIDTH = 580;
const CLOSE_DRAWER_WIDTH_THRESHOLD = 220;

interface CameraState {
  scale: number;
  tx: number;
  ty: number;
}

interface UserLocationMarkerProps {
  location: ProjectedUserMapLocation;
  scale: number;
}

const UserLocationMarker: React.FC<UserLocationMarkerProps> = React.memo(
  ({ location, scale }) => {
    const invScale = 1 / Math.max(0.08, scale);
    const { x, y, accuracyMapRadius, heading } = location;

    const showAccuracyRing =
      accuracyMapRadius !== null &&
      accuracyMapRadius <= 115 &&
      accuracyMapRadius > 13 * invScale;

    const coneLen = 22 * invScale;
    const coneHalfWidth = 10.5 * invScale;

    return (
      <g
        data-user-location="true"
        aria-label="我的当前位置"
        className="pointer-events-none"
      >
        {showAccuracyRing && (
          <circle
            cx={x}
            cy={y}
            r={accuracyMapRadius!}
            fill="#161617"
            fillOpacity="0.045"
            stroke="#161617"
            strokeOpacity="0.14"
            strokeWidth={1 * invScale}
          />
        )}

        {heading !== null && (
          <path
            d={`M ${x} ${y} L ${x - coneHalfWidth} ${y - coneLen} A ${coneLen} ${coneLen} 0 0 1 ${x + coneHalfWidth} ${y - coneLen} Z`}
            fill="#161617"
            fillOpacity="0.14"
            transform={`rotate(${heading.toFixed(1)} ${x} ${y})`}
          />
        )}

        <circle cx={x} cy={y} r={7.5 * invScale} fill="#161617" opacity="0.28">
          <animate
            attributeName="r"
            values={`${(7.5 * invScale).toFixed(2)};${(21 * invScale).toFixed(2)}`}
            dur="2.2s"
            repeatCount="indefinite"
          />
          <animate
            attributeName="opacity"
            values="0.32;0"
            dur="2.2s"
            repeatCount="indefinite"
          />
        </circle>

        <circle cx={x} cy={y} r={8.4 * invScale} fill="#FFFFFF" />
        <circle cx={x} cy={y} r={6.5 * invScale} fill="#161617" />
        <circle cx={x} cy={y} r={3.6 * invScale} fill="#FFFFFF" />
        <circle cx={x} cy={y} r={2.1 * invScale} fill="#161617" />
      </g>
    );
  }
);
UserLocationMarker.displayName = 'UserLocationMarker';

interface CampusMapModeProps {
  campus: CampusCode;
  piles: ChargingPileItem[];
  statuses: Record<string, PileLiveStatus>;
  userCoords: UserCoordinates | null;
  updateTimeText: string;
  isLoggedIn: boolean;
  pinnedSet: Set<string>;
  pinBusy: boolean;
  onObserveChange: (suid: string, isNear: boolean, isStrictlyVisible: boolean) => void;
  onRequireAuthForPin: () => void;
  onPinToggle: (suid: string, currentlyPinned: boolean) => void;
  onInspectPort: (suid: string, portNumber?: number) => void;
  onTrackExpand: (suid: string) => void;
  onTrackGroupVisit: (groupKey: string, suids: string[]) => void;
  onActiveFocusChange: (focusSuids: string[], expandedSuid: string | null) => void;
}

export const CampusMapMode: React.FC<CampusMapModeProps> = ({
  campus,
  piles,
  statuses,
  userCoords,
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
  const isDesktop = useIsDesktop();
  const isDesktopRef = useRef<boolean>(isDesktop);
  isDesktopRef.current = isDesktop;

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

  const [drawerWidth, setDrawerWidth] = useState<number>(DEFAULT_DRAWER_WIDTH);
  const drawerWidthRef = useRef<number>(DEFAULT_DRAWER_WIDTH);
  drawerWidthRef.current = drawerWidth;

  const [isDraggingSheet, setIsDraggingSheet] = useState(false);
  const [isDraggingDrawer, setIsDraggingDrawer] = useState(false);
  const [isAnimatingCamera, setIsAnimatingCamera] = useState(false);
  const [sheetExpandedSuid, setSheetExpandedSuid] = useState<string | null>(null);

  const cameraAnimRafRef = useRef<number>(0);
  const sheetScrollAnimRafRef = useRef<number>(0);
  const preFocusCameraRef = useRef<CameraState | null>(null);
  const preDetailSheetRatioRef = useRef<number | null>(null);
  const preDetailCameraScaleRef = useRef<number | null>(null);
  const userAdjustedMapInSheetRef = useRef<boolean>(false);
  const initializedCampusRef = useRef<CampusCode | null>(null);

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

  // 按充电桩组聚合当前校区所有桩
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

  const groupStatusMeta = useMemo(() => {
    const meta = new Map<string, GroupStatusSummary>();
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
        if (available > 0) color = '#428675';
        else if (almostFull > 0) color = '#007AFF';
        else color = '#AB372F';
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

  const getVisibleMapBox = useCallback(
    (overrideRatio?: number, overrideDrawerW?: number): { w: number; h: number } => {
      if (isDesktopRef.current) {
        const hasOpenGroup =
          overrideDrawerW !== undefined ? overrideDrawerW > 0 : selectedGroupKey !== null;
        const dw = hasOpenGroup ? overrideDrawerW ?? drawerWidthRef.current : 0;
        return {
          w: Math.max(200, containerSize.w - dw),
          h: Math.max(200, containerSize.h),
        };
      }
      const r = overrideRatio !== undefined ? overrideRatio : sheetRatioRef.current;
      return {
        w: containerSize.w,
        h: Math.max(70, containerSize.h * (1 - r)),
      };
    },
    [containerSize.w, containerSize.h, selectedGroupKey]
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

      const tx =
        minTx <= maxTx ? clamp(next.tx, minTx, maxTx) : (minTx + maxTx) * 0.5;
      const ty =
        minTy <= maxTy ? clamp(next.ty, minTy, maxTy) : (minTy + maxTy) * 0.5;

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

  useEffect(() => {
    if (containerSize.w <= 0 || containerSize.h <= 0) return;
    if (initializedCampusRef.current !== campus) {
      initializedCampusRef.current = campus;
      cancelCameraAnimation();
      setSelectedGroupKey(null);
      setSheetRatio(0);
      setDrawerWidth(DEFAULT_DRAWER_WIDTH);
      setSheetExpandedSuid(null);
      preFocusCameraRef.current = null;
      preDetailSheetRatioRef.current = null;
      preDetailCameraScaleRef.current = null;
      userAdjustedMapInSheetRef.current = false;
      setCamera(computeOverviewCamera(campus, containerSize.w, containerSize.h));
    }
  }, [campus, containerSize.w, containerSize.h, cancelCameraAnimation, computeOverviewCamera]);

  const closeGroupPanel = useCallback(() => {
    const prevRatio = sheetRatioRef.current;
    const prevDrawerW = drawerWidthRef.current;
    const wasDesktop = isDesktopRef.current;

    setSheetRatio(0);
    setDrawerWidth(DEFAULT_DRAWER_WIDTH);
    setSheetExpandedSuid(null);
    setSelectedGroupKey(null);
    preDetailSheetRatioRef.current = null;
    preDetailCameraScaleRef.current = null;

    if (preFocusCameraRef.current && !userAdjustedMapInSheetRef.current) {
      animateCameraTo(
        clampCamera(preFocusCameraRef.current, containerSize.w, containerSize.h),
        300
      );
    } else if (wasDesktop) {
      const cur = cameraRef.current;
      animateCameraTo(
        clampCamera(
          {
            scale: cur.scale,
            tx: cur.tx + prevDrawerW * 0.5,
            ty: cur.ty,
          },
          containerSize.w,
          containerSize.h
        ),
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
          containerSize.w,
          containerSize.h
        ),
        300
      );
    }
    preFocusCameraRef.current = null;
    userAdjustedMapInSheetRef.current = false;
  }, [containerSize.w, containerSize.h, clampCamera, animateCameraTo]);

  const collapseExpandedPileToGroup = useCallback(() => {
    const desktopMode = isDesktopRef.current;
    const restoredScale = preDetailCameraScaleRef.current ?? cameraRef.current.scale;
    preDetailCameraScaleRef.current = null;
    setSheetExpandedSuid(null);

    if (!desktopMode) {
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
        animateCameraTo(
          clampCamera(
            {
              scale: restoredScale,
              tx: containerSize.w * 0.5 - selectedGroup.x * restoredScale,
              ty: restoredUpperH * 0.5 - selectedGroup.y * restoredScale,
            },
            containerSize.w,
            restoredUpperH
          ),
          300
        );
      }
    } else if (selectedGroup) {
      const box = getVisibleMapBox(undefined, drawerWidthRef.current);
      animateCameraTo(
        clampCamera(
          {
            scale: restoredScale,
            tx: box.w * 0.5 - selectedGroup.x * restoredScale,
            ty: box.h * 0.5 - selectedGroup.y * restoredScale,
          },
          box.w,
          box.h
        ),
        300
      );
    }
  }, [
    selectedGroup,
    containerSize.w,
    containerSize.h,
    getVisibleMapBox,
    clampCamera,
    animateCameraTo,
  ]);

  // PC 端键盘 Esc 逐级关闭展开详情（回退至桩组聚焦）或关闭组团侧栏
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (sheetExpandedSuid !== null) {
        collapseExpandedPileToGroup();
      } else if (selectedGroupKey !== null) {
        closeGroupPanel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sheetExpandedSuid, selectedGroupKey, collapseExpandedPileToGroup, closeGroupPanel]);

  const focusOnGroup = useCallback(
    (group: PileGroupCluster) => {
      const desktopMode = isDesktopRef.current;
      const wasClosed = desktopMode
        ? selectedGroupKey === null
        : sheetRatioRef.current <= 0.01;

      if (wasClosed) {
        preFocusCameraRef.current = cameraRef.current;
        userAdjustedMapInSheetRef.current = false;
      }

      onTrackGroupVisit(
        group.key,
        group.piles.map((p) => p.suid)
      );

      if (desktopMode) {
        const activeDw = wasClosed ? DEFAULT_DRAWER_WIDTH : drawerWidthRef.current;
        if (wasClosed) setDrawerWidth(DEFAULT_DRAWER_WIDTH);

        const visW = Math.max(240, containerSize.w - activeDw);
        const visH = Math.max(240, containerSize.h);
        const focusSpanX = Math.max(280, group.maxX - group.minX + 190);
        const focusSpanY = Math.max(210, group.maxY - group.minY + 150);
        const idealScale = Math.min((visW - 64) / focusSpanX, (visH - 64) / focusSpanY);
        const targetScale = clamp(idealScale, fitScale * 2.1, maxScale * 0.8);

        const targetCam = clampCamera(
          {
            scale: targetScale,
            tx: visW * 0.5 - group.x * targetScale,
            ty: visH * 0.5 - group.y * targetScale,
          },
          visW,
          visH
        );

        setSelectedGroupKey((prevKey) => {
          if (prevKey !== group.key) {
            setSheetExpandedSuid(null);
            preDetailCameraScaleRef.current = null;
            if (sheetScrollRef.current) sheetScrollRef.current.scrollTop = 0;
          }
          return group.key;
        });
        setSheetRatio(DEFAULT_SHEET_RATIO);
        animateCameraTo(targetCam, 300);
        return;
      }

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

      const targetCam = clampCamera(
        {
          scale: targetScale,
          tx: containerSize.w * 0.5 - group.x * targetScale,
          ty: upperH * 0.5 - group.y * targetScale,
        },
        containerSize.w,
        upperH
      );

      setSelectedGroupKey((prevKey) => {
        if (prevKey !== group.key) {
          setSheetExpandedSuid(null);
          preDetailCameraScaleRef.current = null;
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
      selectedGroupKey,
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

  // PC 桌面端左上角快捷缩放按钮
  const handleDesktopZoomStep = useCallback(
    (factor: number) => {
      const box = getVisibleMapBox();
      const cx = box.w * 0.5;
      const cy = box.h * 0.5;
      const cur = cameraRef.current;
      const nextScale = clamp(cur.scale * factor, minScale, maxScale);
      const anchorX = (cx - cur.tx) / cur.scale;
      const anchorY = (cy - cur.ty) / cur.scale;
      if (selectedGroupKey) {
        userAdjustedMapInSheetRef.current = true;
      }
      animateCameraTo(
        clampCamera(
          {
            scale: nextScale,
            tx: cx - anchorX * nextScale,
            ty: cy - anchorY * nextScale,
          },
          box.w,
          box.h
        ),
        220
      );
    },
    [getVisibleMapBox, minScale, maxScale, selectedGroupKey, animateCameraTo, clampCamera]
  );

  const handleResetOverview = useCallback(() => {
    if (selectedGroupKey) {
      closeGroupPanel();
    } else {
      animateCameraTo(computeOverviewCamera(campus, containerSize.w, containerSize.h), 280);
    }
  }, [
    selectedGroupKey,
    closeGroupPanel,
    animateCameraTo,
    computeOverviewCamera,
    campus,
    containerSize.w,
    containerSize.h,
  ]);

  useEffect(() => {
    const stage = mapStageRef.current;
    if (!stage) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelCameraAnimation();
      if (selectedGroupKey !== null) {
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

      const box = getVisibleMapBox();
      setCamera(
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
  }, [
    selectedGroupKey,
    minScale,
    maxScale,
    getVisibleMapBox,
    clampCamera,
    cancelCameraAnimation,
  ]);

  const resolveTappedSiblingPile = useCallback(
    (clientX: number, clientY: number, targetEl: EventTarget | null): ChargingPileItem | null => {
      if (!selectedGroup) return null;
      if (targetEl instanceof Element) {
        const pileNode = targetEl.closest('[data-pile-suid]');
        const pSuid = pileNode?.getAttribute('data-pile-suid');
        if (pSuid) {
          return selectedGroup.piles.find((p) => p.suid === pSuid) || null;
        }
      }

      const stage = mapStageRef.current;
      if (!stage) return null;
      const rect = stage.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const cur = cameraRef.current;

      let bestPile: ChargingPileItem | null = null;
      let bestDist = 22;
      for (const p of selectedGroup.piles) {
        const pxScreen = p.mapX * cur.scale + cur.tx;
        const pyScreen = p.mapY * cur.scale + cur.ty;
        const d = Math.hypot(pxScreen - sx, pyScreen - sy);
        if (d <= bestDist) {
          bestDist = d;
          bestPile = p;
        }
      }
      return bestPile;
    },
    [selectedGroup]
  );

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

    const box = getVisibleMapBox();

    if (pointers.size === 1) {
      const dx = e.clientX - prevPt.x;
      const dy = e.clientY - prevPt.y;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) {
        if (selectedGroupKey !== null) {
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

      if (selectedGroupKey !== null) {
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
          box.w,
          box.h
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
      if (sheetExpandedSuid !== null) {
        // 单桩详情态下所有桩组圆点已隐藏，点击同组兄弟单桩点位可直接切换聚焦该单桩
        const hitPile = resolveTappedSiblingPile(e.clientX, e.clientY, e.target);
        if (hitPile && hitPile.suid !== sheetExpandedSuid) {
          handleToggleSheetPileExpand(hitPile.suid);
          return;
        }
      } else {
        const hitGroup = resolveTappedGroup(e.clientX, e.clientY, e.target);
        if (hitGroup) {
          focusOnGroup(hitGroup);
          return;
        }
      }

      {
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
            const box = getVisibleMapBox();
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

  // 移动端底部上滑面板上边缘拖拽调节占比与下滑加速度关闭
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

    setSheetRatio(clampedRatio);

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
      setSheetRatio(settledRatio);
      setCamera((prev) => ({
        ...prev,
        ty: prev.ty + deltaUpperH * 0.5,
      }));
    }
  };

  // PC 桌面端右侧抽屉左边缘拖拽调节宽度与右滑关闭
  const handleDrawerEdgePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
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
  };

  const handleDrawerEdgePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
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
    setDrawerWidth(nextW);
    const deltaVisW = st.startWidth - nextW;
    setCamera((prev) => ({
      ...prev,
      tx: st.startCamTx + deltaVisW * 0.5,
    }));
  };

  const finishDrawerEdgePointer = (e: React.PointerEvent<HTMLDivElement>) => {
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

    if (drawerWidthRef.current < CLOSE_DRAWER_WIDTH_THRESHOLD || (vx > 0.65 && e.clientX - st.startX > 45)) {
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
      setDrawerWidth(settledW);
      setCamera((prev) => ({
        ...prev,
        tx: prev.tx + deltaVisW * 0.5,
      }));
    }
  };

  const handleToggleSheetPileExpand = useCallback(
    (suid: string) => {
      if (sheetScrollAnimRafRef.current) {
        window.cancelAnimationFrame(sheetScrollAnimRafRef.current);
        sheetScrollAnimRafRef.current = 0;
      }

      const willOpen = sheetExpandedSuid !== suid;
      const desktopMode = isDesktopRef.current;

      if (!willOpen) {
        collapseExpandedPileToGroup();
        return;
      }

      onTrackExpand(suid);
      const cur = cameraRef.current;
      if (sheetExpandedSuid === null) {
        preDetailCameraScaleRef.current = cur.scale;
      }

      const targetPile =
        selectedGroup?.piles.find((p) => p.suid === suid) ||
        piles.find((p) => p.suid === suid) ||
        null;
      const focusX = targetPile ? targetPile.mapX : selectedGroup?.x ?? 0;
      const focusY = targetPile ? targetPile.mapY : selectedGroup?.y ?? 0;
      const targetScale = Math.max(
        cur.scale,
        clamp(fitScale * (desktopMode ? 4.4 : 6.2), 1.65, maxScale * 0.72)
      );

      if (desktopMode) {
        const box = getVisibleMapBox(undefined, drawerWidthRef.current);
        animateCameraTo(
          clampCamera(
            {
              scale: targetScale,
              tx: box.w * 0.5 - focusX * targetScale,
              ty: box.h * 0.5 - focusY * targetScale,
            },
            box.w,
            box.h
          ),
          300
        );
      } else {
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

        animateCameraTo(
          clampCamera(
            {
              scale: targetScale,
              tx: containerSize.w * 0.5 - focusX * targetScale,
              ty: minUpperH * 0.46 - focusY * targetScale,
            },
            containerSize.w,
            minUpperH
          ),
          300
        );
      }

      setSheetExpandedSuid(suid);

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
      piles,
      fitScale,
      maxScale,
      containerSize.w,
      containerSize.h,
      onTrackExpand,
      collapseExpandedPileToGroup,
      getVisibleMapBox,
      clampCamera,
      animateCameraTo,
    ]
  );

  const panelOpen = selectedGroup !== null && (isDesktop || sheetRatio > 0.005);
  const upperHeightPercent = !isDesktop && panelOpen ? (1 - sheetRatio) * 100 : 100;
  const sheetHeightPercent = !isDesktop && panelOpen ? sheetRatio * 100 : 0;
  const selectedGroupMeta = selectedGroup
    ? groupStatusMeta.get(selectedGroup.key)
    : undefined;

  const projectedUserLocation = useMemo(
    () =>
      userCoords
        ? projectWgs84ToCampusMap(
            campus,
            userCoords.longitude,
            userCoords.latitude,
            userCoords.accuracy,
            userCoords.heading
          )
        : null,
    [campus, userCoords]
  );

  return (
    <div
      ref={containerRef}
      className="fixed top-12 inset-x-0 bottom-0 z-10 overflow-hidden bg-[#F3F5F3] select-none"
    >
      {/* 地图模式右上角实时数据更新时间（桌面端打开右侧栏时同步向左避让，永不遮挡） */}
      <div
        data-map-update-time="true"
        style={{
          right: isDesktop && panelOpen ? `${drawerWidth + 16}px` : '14px',
          transition: isDraggingDrawer
            ? 'none'
            : 'right 300ms cubic-bezier(0.32, 0.72, 0, 1)',
        }}
        className="absolute top-2.5 lg:top-3.5 z-20 pointer-events-none px-2.5 py-1 rounded-md bg-white/85 backdrop-blur-sm text-[11.5px] text-[#6E6E73] tabular-nums shadow-[0_1px_4px_rgba(0,0,0,0.06)] flex items-center gap-3"
      >
        {isDesktop && (
          <span className="inline-flex items-center gap-2.5 pr-2.5 border-r border-black/[0.08] text-[11px]">
            <span className="inline-flex items-center gap-1">
              <i className="w-2 h-2 rounded-full bg-[#428675] inline-block" />
              可用
            </span>
            <span className="inline-flex items-center gap-1">
              <i className="w-2 h-2 rounded-full bg-[#007AFF] inline-block" />
              将满
            </span>
            <span className="inline-flex items-center gap-1">
              <i className="w-2 h-2 rounded-full bg-[#AB372F] inline-block" />
              占用
            </span>
            {projectedUserLocation && (
              <span className="inline-flex items-center gap-1">
                <i className="w-2 h-2 rounded-full border-[1.8px] border-[#161617] bg-white inline-block" />
                我的位置
              </span>
            )}
          </span>
        )}
        <span>{updateTimeText}</span>
      </div>

      {/* PC 桌面端左上角缩放与全图复位控件 */}
      {isDesktop && (
        <div className="absolute top-3.5 left-4 z-20 flex flex-col gap-1.5">
          <button
            type="button"
            aria-label="放大地图"
            title="放大地图"
            onClick={() => handleDesktopZoomStep(1.45)}
            className="floating-glass-btn w-9 h-9 rounded-[10px] flex items-center justify-center shadow-sm focus:outline-none"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M8 3.5v9M3.5 8h9" />
            </svg>
          </button>
          <button
            type="button"
            aria-label="缩小地图"
            title="缩小地图"
            onClick={() => handleDesktopZoomStep(1 / 1.45)}
            className="floating-glass-btn w-9 h-9 rounded-[10px] flex items-center justify-center shadow-sm focus:outline-none"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M3.5 8h9" />
            </svg>
          </button>
          <button
            type="button"
            aria-label="重置全图视野"
            title="重置全图视野"
            onClick={handleResetOverview}
            className="floating-glass-btn w-9 h-9 rounded-[10px] flex items-center justify-center shadow-sm focus:outline-none text-[11px] font-medium"
          >
            全图
          </button>
        </div>
      )}

      {/* 可缩放平移矢量地图主画布 */}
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
              willChange:
                isAnimatingCamera || isDraggingSheet || isDraggingDrawer
                  ? 'transform'
                  : 'auto',
            }}
          >
            <CampusVectorLayers
              campus={campus}
              scale={camera.scale}
              fitScale={fitScale}
              groups={groups}
              groupStatusMeta={groupStatusMeta}
              statuses={statuses}
              selectedGroupKey={selectedGroupKey}
              focusedPileSuid={sheetExpandedSuid}
            />
            {projectedUserLocation && (
              <UserLocationMarker
                location={projectedUserLocation}
                scale={camera.scale}
              />
            )}
          </g>
        </svg>
      </div>

      {isDesktop ? (
        /* PC 桌面端：右侧全高平铺侧栏抽屉（支持左边缘拖拽调宽与 Esc / × 关闭，不纵向挤压宽屏地图） */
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
          {/* 左侧垂直调宽手柄热区 */}
          {panelOpen && (
            <div
              data-map-drawer-handle="true"
              onPointerDown={handleDrawerEdgePointerDown}
              onPointerMove={handleDrawerEdgePointerMove}
              onPointerUp={finishDrawerEdgePointer}
              onPointerCancel={finishDrawerEdgePointer}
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
              onClick={closeGroupPanel}
              aria-label="关闭组团侧栏"
              title="关闭 (Esc)"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#8E8E93] hover:text-[#161617] hover:bg-black/[0.04] transition-colors shrink-0"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              >
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>

          <div
            ref={sheetScrollRef}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-white"
          >
            {selectedGroup && (
              <div className="px-5 pb-20 bg-white">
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
        </aside>
      ) : (
        /* 移动端：下方向上滑出的充电桩组信息面板（直角平铺无圆角 + 66px 大上边缘热区 + 展开详情缩图至 12%） */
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
            onPointerDown={handleSheetEdgePointerDown}
            onPointerMove={handleSheetEdgePointerMove}
            onPointerUp={(e) => finishSheetEdgePointer(e, false)}
            onPointerCancel={(e) => finishSheetEdgePointer(e, true)}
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
      )}
    </div>
  );
};
