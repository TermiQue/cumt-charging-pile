import { sumOccupiedPowerW } from '../../services/powerliberService';
import { AdminPileRecord, PileLiveStatus } from '../../types';

export function summarizeLiveStatuses(
  suids: string[],
  statuses: Record<string, PileLiveStatus>
): {
  bufferedCount: number;
  onlineCount: number;
  offlineCount: number;
  faultPileCount: number;
  faultPortCount: number;
  availablePorts: number;
  almostFullPorts: number;
  busyPorts: number;
  totalPowerW: number;
} {
  let bufferedCount = 0;
  let onlineCount = 0;
  let offlineCount = 0;
  let faultPileCount = 0;
  let faultPortCount = 0;
  let availablePorts = 0;
  let almostFullPorts = 0;
  let busyPorts = 0;
  let totalPowerW = 0;

  for (const suid of suids) {
    const st = statuses[suid];
    if (!st) continue;
    bufferedCount += 1;
    if (st.online) onlineCount += 1;
    else offlineCount += 1;

    availablePorts += st.availableCount;
    almostFullPorts += st.almostFullCount;
    busyPorts += st.unavailableCount;
    totalPowerW += sumOccupiedPowerW(st.ports);

    let pileHasFault = false;
    for (const p of st.ports) {
      if (p.statusText === '故障') {
        pileHasFault = true;
        faultPortCount += 1;
      }
    }
    if (pileHasFault) faultPileCount += 1;
  }

  return {
    bufferedCount,
    onlineCount,
    offlineCount,
    faultPileCount,
    faultPortCount,
    availablePorts,
    almostFullPorts,
    busyPorts,
    totalPowerW: Math.round(totalPowerW),
  };
}

export function toAdminPileDto(
  r: AdminPileRecord,
  liveStatus: PileLiveStatus | null,
  extras?: { pinCount: number; hitCount: number }
) {
  return {
    suid: r.suid,
    deviceId: r.device_id,
    campusCode: r.campus_code,
    campusName: r.campus_name,
    regionName: r.region_name,
    groupKey: r.group_key,
    displayName: r.display_name,
    backendName: r.backend_name,
    portCount: r.port_count,
    brokenPorts: r.broken_ports,
    longitude: r.longitude,
    latitude: r.latitude,
    mapX: r.map_x,
    mapY: r.map_y,
    modelCode: r.model_code,
    isActive: r.is_active === 1,
    updatedAt: r.updated_at || null,
    ...(extras || {}),
    liveStatus,
  };
}

export function csvEscapeCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
