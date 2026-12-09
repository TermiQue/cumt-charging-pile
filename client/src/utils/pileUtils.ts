import { CampusCode, PortBarState, PortLiveDetail } from '../types';

export const BAR_COLOR_CLASS: Record<PortBarState, string> = {
  available: 'bg-[#428675]',
  unavailable: 'bg-[#AB372F]',
  almost_full: 'bg-[#007AFF]',
};

export const TEXT_COLOR_CLASS: Record<PortBarState, string> = {
  available: 'text-[#428675]',
  unavailable: 'text-[#AB372F]',
  almost_full: 'text-[#007AFF]',
};

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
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

export function formatUpdateClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatDistanceTag(meters: number | null): string | null {
  if (meters === null) return null;
  if (meters < 1000) return `${meters}m`;
  return `${(meters / 1000).toFixed(1)}km`;
}

export function formatDurationCell(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return '—';
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return h > 0 ? `${h}h ${rem}m` : `${rem}m`;
}

export function formatPowerOptional(detail: PortLiveDetail): string {
  if (detail.powerW === null || detail.barState === 'available') return '';
  return ` ${detail.powerW.toFixed(1)} W`;
}

/**
 * 精确求解 cubic-bezier(0.32, 0.72, 0, 1) 缓动曲线，统一驱动滚动与地图相机过渡
 */
export function solveSmoothBezier(t: number): number {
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

export interface ProjectedUserMapLocation {
  x: number;
  y: number;
  accuracyMapRadius: number | null;
  heading: number | null;
}

const CAMPUS_PROJECTIONS: Record<
  CampusCode,
  {
    ax: number;
    bx: number;
    ay: number;
    by: number;
    unitsPerMeter: number;
    validMinX: number;
    validMaxX: number;
    validMinY: number;
    validMaxY: number;
  }
> = {
  nh: {
    ax: 87224.6696,
    bx: -10216564.0806,
    ay: -105485.189,
    by: 3610052.2821,
    unitsPerMeter: 0.948,
    validMinX: -320,
    validMaxX: 2100,
    validMinY: -140,
    validMaxY: 1900,
  },
  wc: {
    ax: 72759.8829,
    bx: -8526416.0087,
    ay: -88000.0,
    by: 3011992.024,
    unitsPerMeter: 0.791,
    validMinX: -280,
    validMaxX: 1480,
    validMinY: -260,
    validMaxY: 1340,
  },
};

/**
 * 将浏览器 WGS-84 经纬度精确投影至当前校区矢量地图坐标系；
 * 若用户不在当前浏览的校区及周边（约 400m 缓冲带内），返回 null 不绘制越界点。
 */
export function projectWgs84ToCampusMap(
  campus: CampusCode,
  longitude: number,
  latitude: number,
  accuracyMeters?: number | null,
  heading?: number | null
): ProjectedUserMapLocation | null {
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
    return null;
  }
  const p = CAMPUS_PROJECTIONS[campus];
  const x = p.ax * longitude + p.bx;
  const y = p.ay * latitude + p.by;

  if (x < p.validMinX || x > p.validMaxX || y < p.validMinY || y > p.validMaxY) {
    return null;
  }

  const accuracyMapRadius =
    typeof accuracyMeters === 'number' &&
    Number.isFinite(accuracyMeters) &&
    accuracyMeters > 0
      ? accuracyMeters * p.unitsPerMeter
      : null;

  const cleanHeading =
    typeof heading === 'number' &&
    Number.isFinite(heading) &&
    heading >= 0 &&
    heading <= 360
      ? heading
      : null;

  return {
    x,
    y,
    accuracyMapRadius,
    heading: cleanHeading,
  };
}

export function mergeCampusHistoryLists(
  primary: string[],
  secondary: string[],
  maxItems = 5
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...primary, ...secondary]) {
    const clean = item.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}
