import { CampusCode, ChargingPileRecord } from '../types';

export const CAMPUS_CENTERS: Record<CampusCode, { lat: number; lng: number }> = {
  nh: { lat: 34.2152, lng: 117.1392 },
  wc: { lat: 34.2206, lng: 117.1945 },
};

export function haversineMetersExact(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  return Math.round(haversineMetersExact(lat1, lng1, lat2, lng2));
}

export function detectNearestCampus(lat: number, lng: number): CampusCode {
  const distNh = haversineMetersExact(
    lat,
    lng,
    CAMPUS_CENTERS.nh.lat,
    CAMPUS_CENTERS.nh.lng
  );
  const distWc = haversineMetersExact(
    lat,
    lng,
    CAMPUS_CENTERS.wc.lat,
    CAMPUS_CENTERS.wc.lng
  );
  return distWc < distNh ? 'wc' : 'nh';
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

/**
 * 提取同一物理站点/组团的聚合键（例如“桃2北（东/中/西）”同属“nh:桃2北”），
 * 同时作为数据库标准化字段与按组中心距离排序键。
 */
export function derivePileGroupKey(
  record: Pick<ChargingPileRecord, 'campus_code' | 'display_name'>
): string {
  return `${record.campus_code}:${deriveGroupBaseName(record.display_name)}`;
}
