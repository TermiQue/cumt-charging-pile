import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { UserCoordinates } from '../api';
import { CameraState, useMapCamera } from '../hooks/useMapCamera';
import {
  DEFAULT_DRAWER_WIDTH,
  DEFAULT_SHEET_RATIO,
  DETAIL_EXPANDED_SHEET_RATIO,
  MAX_OPEN_SHEET_RATIO,
  MIN_OPEN_SHEET_RATIO,
  useMapPanelDrag,
} from '../hooks/useMapPanelDrag';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { CampusCode, ChargingPileItem, PileLiveStatus } from '../types';
import { useCampusVectorLayer } from '../utils/campusVectorLoader';
import {
  buildPileGroupClusters,
  PileGroupCluster,
  summarizeGroupStatuses,
} from '../utils/pileGrouping';
import { clamp, projectWgs84ToCampusMap, solveSmoothBezier } from '../utils/pileUtils';
import { CampusBasemapSvg } from './map/CampusBasemapSvg';
import { CampusLabelsLayer } from './map/CampusLabelsLayer';
import { CampusMarkersLayer } from './map/CampusMarkersLayer';
import { MapGroupPanel } from './map/MapGroupPanel';
import { MapHudOverlay } from './map/MapHudOverlay';
import { UserLocationMarker } from './map/UserLocationMarker';

interface CampusMapModeProps {
  campus: CampusCode;
  piles: ChargingPileItem[];
  statuses: Record<string, PileLiveStatus>;
  userCoords: UserCoordinates | null;
  updateTimeText: string;
  pinnedSet: Set<string>;
  pinBusy: boolean;
  onObserveChange: (suid: string, isNear: boolean, isStrictlyVisible: boolean) => void;
  onPinToggle: (suid: string, currentlyPinned: boolean) => void;
  onInspectPort: (suid: string, portNumber?: number) => void;
  onTrackExpand: (suid: string) => void;
  onTrackGroupVisit: (groupKey: string, suids: string[]) => void;
  onActiveFocusChange: (focusSuids: string[], expandedSuid: string | null) => void;
}

export const CampusMapMode: React.FC<CampusMapModeProps> = React.memo(
  ({
    campus,
    piles,
    statuses,
    userCoords,
    updateTimeText,
    pinnedSet,
    pinBusy,
    onObserveChange,
    onPinToggle,
    onInspectPort,
    onTrackExpand,
    onTrackGroupVisit,
    onActiveFocusChange,
  }) => {
    const isDesktop = useIsDesktop();
    const isDesktopRef = useRef<boolean>(isDesktop);
    isDesktopRef.current = isDesktop;

    const campusGeo = useCampusVectorLayer(campus);

    const containerRef = useRef<HTMLDivElement | null>(null);
    const mapStageRef = useRef<HTMLDivElement | null>(null);
    const sheetScrollRef = useRef<HTMLDivElement | null>(null);

    const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
    const selectedGroupKeyRef = useRef<string | null>(null);
    selectedGroupKeyRef.current = selectedGroupKey;

    const [sheetRatio, setSheetRatio] = useState<number>(0);
    const sheetRatioRef = useRef<number>(0);
    sheetRatioRef.current = sheetRatio;

    const [drawerWidth, setDrawerWidth] = useState<number>(DEFAULT_DRAWER_WIDTH);
    const drawerWidthRef = useRef<number>(DEFAULT_DRAWER_WIDTH);
    drawerWidthRef.current = drawerWidth;

    const [sheetExpandedSuid, setSheetExpandedSuid] = useState<string | null>(null);
    const sheetExpandedSuidRef = useRef<string | null>(null);
    sheetExpandedSuidRef.current = sheetExpandedSuid;

    const sheetScrollAnimRafRef = useRef<number>(0);
    const preFocusCameraRef = useRef<CameraState | null>(null);
    const preDetailSheetRatioRef = useRef<number | null>(null);
    const preDetailCameraScaleRef = useRef<number | null>(null);
    const userAdjustedMapInSheetRef = useRef<boolean>(false);
    const initializedCampusRef = useRef<CampusCode | null>(null);

    const groups = useMemo<PileGroupCluster[]>(
      () => buildPileGroupClusters(piles, campus),
      [piles, campus]
    );

    const groupStatusMeta = useMemo(
      () => summarizeGroupStatuses(groups, statuses),
      [groups, statuses]
    );

    const selectedGroup = useMemo(
      () => (selectedGroupKey ? groups.find((g) => g.key === selectedGroupKey) || null : null),
      [groups, selectedGroupKey]
    );

    const containerSizeRef = useRef<{ w: number; h: number }>({ w: 390, h: 750 });

    const getVisibleMapBox = useCallback(
      (overrideRatio?: number, overrideDrawerW?: number): { w: number; h: number } => {
        const size = containerSizeRef.current;
        if (isDesktopRef.current) {
          const hasOpenGroup =
            overrideDrawerW !== undefined ? overrideDrawerW > 0 : selectedGroupKeyRef.current !== null;
          const dw = hasOpenGroup ? overrideDrawerW ?? drawerWidthRef.current : 0;
          return {
            w: Math.max(200, size.w - dw),
            h: Math.max(200, size.h),
          };
        }
        const r = overrideRatio !== undefined ? overrideRatio : sheetRatioRef.current;
        return {
          w: size.w,
          h: Math.max(70, size.h * (1 - r)),
        };
      },
      []
    );

    const handleUserAdjustedMap = useCallback(() => {
      if (selectedGroupKeyRef.current !== null) {
        userAdjustedMapInSheetRef.current = true;
      }
    }, []);

    // Forward-declared tap resolver ref wired below after focusOnGroup & handleToggleSheetPileExpand exist
    const mapTapHandlerRef = useRef<
      (clientX: number, clientY: number, targetEl: EventTarget | null) => boolean
    >(() => false);

    const {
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
    } = useMapCamera({
      campus,
      containerRef,
      mapStageRef,
      getVisibleMapBox,
      onUserAdjustedMap: handleUserAdjustedMap,
      onMapTap: (x, y, target) => mapTapHandlerRef.current(x, y, target),
    });

    containerSizeRef.current = containerSize;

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
      return () => {
        if (sheetScrollAnimRafRef.current) {
          window.cancelAnimationFrame(sheetScrollAnimRafRef.current);
        }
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
        setCameraImmediate(computeOverviewCamera(campus, containerSize.w, containerSize.h));
      }
    }, [
      campus,
      containerSize.w,
      containerSize.h,
      cancelCameraAnimation,
      computeOverviewCamera,
      setCameraImmediate,
    ]);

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
    }, [containerSize.w, containerSize.h, cameraRef, clampCamera, animateCameraTo]);

    const {
      isDraggingSheet,
      isDraggingDrawer,
      handleSheetEdgePointerDown,
      handleSheetEdgePointerMove,
      finishSheetEdgePointer,
      handleDrawerEdgePointerDown,
      handleDrawerEdgePointerMove,
      finishDrawerEdgePointer,
    } = useMapPanelDrag({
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
    });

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
          const restoredUpperH = Math.max(110, containerSize.h * (1 - restoredRatio));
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
      cameraRef,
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
        const prevKey = selectedGroupKeyRef.current;
        const wasClosed = desktopMode ? prevKey === null : sheetRatioRef.current <= 0.01;

        if (wasClosed) {
          preFocusCameraRef.current = cameraRef.current;
          userAdjustedMapInSheetRef.current = false;
        }

        onTrackGroupVisit(
          group.key,
          group.piles.map((p) => p.suid)
        );

        const switchedGroup = prevKey !== group.key;
        if (switchedGroup) {
          setSheetExpandedSuid(null);
          preDetailCameraScaleRef.current = null;
          if (sheetScrollRef.current) {
            sheetScrollRef.current.scrollTop = 0;
          }
        }
        setSelectedGroupKey(group.key);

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

          setSheetRatio(DEFAULT_SHEET_RATIO);
          animateCameraTo(targetCam, 300);
          return;
        }

        const currentExpanded = sheetExpandedSuidRef.current;
        const baseRatio =
          currentExpanded !== null && preDetailSheetRatioRef.current !== null
            ? preDetailSheetRatioRef.current
            : sheetRatioRef.current;

        const nextRatio =
          wasClosed || baseRatio < MIN_OPEN_SHEET_RATIO || currentExpanded !== null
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

        setSheetRatio(nextRatio);
        animateCameraTo(targetCam, 300);
      },
      [
        containerSize.w,
        containerSize.h,
        fitScale,
        maxScale,
        cameraRef,
        clampCamera,
        animateCameraTo,
        onTrackGroupVisit,
      ]
    );

    const handleToggleSheetPileExpand = useCallback(
      (suid: string) => {
        if (sheetScrollAnimRafRef.current) {
          window.cancelAnimationFrame(sheetScrollAnimRafRef.current);
          sheetScrollAnimRafRef.current = 0;
        }

        const willOpen = sheetExpandedSuidRef.current !== suid;
        const desktopMode = isDesktopRef.current;

        if (!willOpen) {
          collapseExpandedPileToGroup();
          return;
        }

        onTrackExpand(suid);
        const cur = cameraRef.current;
        if (sheetExpandedSuidRef.current === null) {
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
          if (sheetExpandedSuidRef.current === null) {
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

        if (sheetScrollRef.current) {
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
        selectedGroup,
        piles,
        fitScale,
        maxScale,
        containerSize.w,
        containerSize.h,
        cameraRef,
        onTrackExpand,
        collapseExpandedPileToGroup,
        getVisibleMapBox,
        clampCamera,
        animateCameraTo,
      ]
    );

    // 绑定地图点击命中解析器（复用 stageOffsetRef 避免回流）
    mapTapHandlerRef.current = (clientX, clientY, targetEl) => {
      const offset = stageOffsetRef.current;
      const sx = clientX - offset.left;
      const sy = clientY - offset.top;
      const cur = cameraRef.current;

      if (sheetExpandedSuidRef.current !== null && selectedGroup) {
        let hitPile: ChargingPileItem | null = null;
        if (targetEl instanceof Element) {
          const pSuid = targetEl.closest('[data-pile-suid]')?.getAttribute('data-pile-suid');
          if (pSuid) {
            hitPile = selectedGroup.piles.find((p) => p.suid === pSuid) || null;
          }
        }
        if (!hitPile) {
          let bestDist = 22;
          for (const p of selectedGroup.piles) {
            const d = Math.hypot(p.mapX * cur.scale + cur.tx - sx, p.mapY * cur.scale + cur.ty - sy);
            if (d <= bestDist) {
              bestDist = d;
              hitPile = p;
            }
          }
        }
        if (hitPile && hitPile.suid !== sheetExpandedSuidRef.current) {
          handleToggleSheetPileExpand(hitPile.suid);
          return true;
        }
        return false;
      }

      let bestGroup: PileGroupCluster | null = null;
      let bestDist = 26;
      for (const g of groups) {
        const d = Math.hypot(g.x * cur.scale + cur.tx - sx, g.y * cur.scale + cur.ty - sy);
        if (d <= bestDist) {
          bestDist = d;
          bestGroup = g;
        }
      }
      if (!bestGroup && targetEl instanceof Element) {
        const gKey = targetEl.closest('[data-group-key]')?.getAttribute('data-group-key');
        if (gKey) {
          bestGroup = groups.find((g) => g.key === gKey) || null;
        }
      }
      if (bestGroup) {
        focusOnGroup(bestGroup);
        return true;
      }
      return false;
    };

    const handleDesktopZoomStep = useCallback(
      (factor: number) => {
        const box = getVisibleMapBox();
        const cx = box.w * 0.5;
        const cy = box.h * 0.5;
        const cur = cameraRef.current;
        const nextScale = clamp(cur.scale * factor, minScale, maxScale);
        const anchorX = (cx - cur.tx) / cur.scale;
        const anchorY = (cy - cur.ty) / cur.scale;
        if (selectedGroupKeyRef.current) {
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
      [getVisibleMapBox, cameraRef, minScale, maxScale, animateCameraTo, clampCamera]
    );

    const handleZoomIn = useCallback(() => handleDesktopZoomStep(1.45), [handleDesktopZoomStep]);
    const handleZoomOut = useCallback(
      () => handleDesktopZoomStep(1 / 1.45),
      [handleDesktopZoomStep]
    );

    const handleResetOverview = useCallback(() => {
      if (selectedGroupKeyRef.current) {
        closeGroupPanel();
      } else {
        animateCameraTo(computeOverviewCamera(campus, containerSize.w, containerSize.h), 280);
      }
    }, [closeGroupPanel, animateCameraTo, computeOverviewCamera, campus, containerSize.w, containerSize.h]);

    const handleSheetPointerUp = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => finishSheetEdgePointer(e, false),
      [finishSheetEdgePointer]
    );
    const handleSheetPointerCancel = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => finishSheetEdgePointer(e, true),
      [finishSheetEdgePointer]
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

    const zoomRatio = camera.scale / Math.max(0.08, fitScale);
    const showFootpaths = zoomRatio >= 1.15;

    return (
      <div
        ref={containerRef}
        className="fixed top-12 inset-x-0 bottom-0 z-10 overflow-hidden bg-[#F3F5F3] select-none"
      >
        <MapHudOverlay
          isDesktop={isDesktop}
          panelOpen={panelOpen}
          drawerWidth={drawerWidth}
          isDraggingDrawer={isDraggingDrawer}
          hasUserLocation={Boolean(projectedUserLocation)}
          updateTimeText={updateTimeText}
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
          onResetOverview={handleResetOverview}
        />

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
                  isAnimatingCamera || isDraggingSheet || isDraggingDrawer ? 'transform' : 'auto',
              }}
            >
              {campusGeo && (
                <>
                  <CampusBasemapSvg
                    campusGeo={campusGeo}
                    variant="interactive"
                    showFootpaths={showFootpaths}
                  />
                  <CampusLabelsLayer
                    labels={campusGeo.l}
                    scale={camera.scale}
                    zoomRatio={zoomRatio}
                  />
                </>
              )}

              <CampusMarkersLayer
                groups={groups}
                groupStatusMeta={groupStatusMeta}
                statuses={statuses}
                scale={camera.scale}
                zoomRatio={zoomRatio}
                selectedGroupKey={selectedGroupKey}
                focusedPileSuid={sheetExpandedSuid}
              />

              {projectedUserLocation && (
                <UserLocationMarker location={projectedUserLocation} scale={camera.scale} />
              )}
            </g>
          </svg>
        </div>

        <MapGroupPanel
          isDesktop={isDesktop}
          panelOpen={panelOpen}
          selectedGroup={selectedGroup}
          selectedGroupMeta={selectedGroupMeta}
          statuses={statuses}
          sheetExpandedSuid={sheetExpandedSuid}
          pinnedSet={pinnedSet}
          pinBusy={pinBusy}
          drawerWidth={drawerWidth}
          sheetRatio={sheetRatio}
          sheetHeightPercent={sheetHeightPercent}
          isDraggingDrawer={isDraggingDrawer}
          isDraggingSheet={isDraggingSheet}
          sheetScrollRef={sheetScrollRef}
          onClosePanel={closeGroupPanel}
          onTogglePileExpand={handleToggleSheetPileExpand}
          onObserveChange={onObserveChange}
          onPinToggle={onPinToggle}
          onInspectPort={onInspectPort}
          onDrawerEdgePointerDown={handleDrawerEdgePointerDown}
          onDrawerEdgePointerMove={handleDrawerEdgePointerMove}
          onDrawerEdgePointerEnd={finishDrawerEdgePointer}
          onSheetEdgePointerDown={handleSheetEdgePointerDown}
          onSheetEdgePointerMove={handleSheetEdgePointerMove}
          onSheetEdgePointerUp={handleSheetPointerUp}
          onSheetEdgePointerCancel={handleSheetPointerCancel}
        />
      </div>
    );
  }
);
CampusMapMode.displayName = 'CampusMapMode';
