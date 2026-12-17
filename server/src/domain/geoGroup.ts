import { CampusCode, ChargingPileRecord } from '../types';

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_M = 6371000;

const CAMPUS_CENTERS: Record<CampusCode, { lat: number; lng: number }> = {
  nh: { lat: 34.2152, lng: 117.1392 },
  wc: { lat: 34.2206, lng: 117.1945 },
};

export interface PrecomputedGeoPoint {
  radLat: number;
  radLng: number;
  cosLat: number;
}

export function toPrecomputedGeoPoint(lat: number, lng: number): PrecomputedGeoPoint {
  const radLat = lat * DEG_TO_RAD;
  return {
    radLat,
    radLng: lng * DEG_TO_RAD,
    cosLat: Math.cos(radLat),
  };
}

export function haversineMetersPrecomputed(
  a: PrecomputedGeoPoint,
  b: PrecomputedGeoPoint
): number {
  const dLat = b.radLat - a.radLat;
  const dLng = b.radLng - a.radLng;
  const sinLat = Math.sin(dLat * 0.5);
  const sinLng = Math.sin(dLng * 0.5);
  const h = sinLat * sinLat + a.cosLat * b.cosLat * sinLng * sinLng;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

export function haversineMetersExact(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  return haversineMetersPrecomputed(
    toPrecomputedGeoPoint(lat1, lng1),
    toPrecomputedGeoPoint(lat2, lng2)
  );
}

const PRECOMPUTED_CAMPUS_CENTERS: Record<CampusCode, PrecomputedGeoPoint> = {
  nh: toPrecomputedGeoPoint(CAMPUS_CENTERS.nh.lat, CAMPUS_CENTERS.nh.lng),
  wc: toPrecomputedGeoPoint(CAMPUS_CENTERS.wc.lat, CAMPUS_CENTERS.wc.lng),
};

export function detectNearestCampus(lat: number, lng: number): CampusCode {
  const pt = toPrecomputedGeoPoint(lat, lng);
  const distNh = haversineMetersPrecomputed(pt, PRECOMPUTED_CAMPUS_CENTERS.nh);
  const distWc = haversineMetersPrecomputed(pt, PRECOMPUTED_CAMPUS_CENTERS.wc);
  return distWc < distNh ? 'wc' : 'nh';
}

function deriveGroupBaseName(displayName: string): string {
  let base = displayName.replace(/（[^）]+）$/, '').trim();
  if (base.startsWith('机电学院')) {
    base = '机电学院';
  } else if (base.startsWith('学15')) {
    base = '学15';
  }
  return base;
}

/**
 * 提取同一物理站点/组团的聚合键（例如“桃2北（东/中/西）”同属“nh:桃2北”），
 * 同时作为数据库标准化字段与按组中心距离排序键。
 */
export function derivePileGroupKey(
  record: Pick<ChargingPileRecord, 'campus_code' | 'display_name'>
): string {
  return `${record.campus_code}:${deriveGroupBaseName(record.display_name)}`;
}
