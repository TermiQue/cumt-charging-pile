import { CampusCode, ChargingPileItem, PileLiveStatus } from '../types';
import { deriveGroupBaseName } from './pileUtils';

export interface PileGroupCluster {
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

export interface GroupStatusSummary {
  color: string;
  loaded: boolean;
  available: number;
  almostFull: number;
}

export function resolvePileDotColor(
  status: PileLiveStatus | undefined,
  fallback = '#94A3B8'
): string {
  if (status?.ports?.length) {
    if (status.availableCount > 0) return '#428675';
    if (status.almostFullCount > 0) return '#007AFF';
    return '#AB372F';
  }
  return fallback;
}

/**
 * 静态桩组聚合：仅依赖 piles 与 campus，不随实时状态变化重算
 */
export function buildPileGroupClusters(
  piles: ChargingPileItem[],
  campus: CampusCode
): PileGroupCluster[] {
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
}

/**
 * 动态组团状态聚合：依据最新实时状态计算各组团颜色与可用/将满端口数
 */
export function summarizeGroupStatuses(
  groups: PileGroupCluster[],
  statuses: Record<string, PileLiveStatus>
): Map<string, GroupStatusSummary> {
  const meta = new Map<string, GroupStatusSummary>();
  for (const g of groups) {
    let loadedCount = 0;
    let available = 0;
    let almostFull = 0;

    for (const p of g.piles) {
      const st = statuses[p.suid];
      if (st?.ports?.length) {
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
    });
  }
  return meta;
}
