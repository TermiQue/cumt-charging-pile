export type CampusCode = 'nh' | 'wc';

export type PortBarState = 'available' | 'unavailable' | 'almost_full';

export type PortStatusLabel = '可用' | '将满' | '占用' | '故障' | '损坏' | '离线';

export interface ChargingPileRecord {
  suid: string;
  device_id: number;
  uid: string | null;
  campus_code: CampusCode;
  campus_name: string;
  region_name: string;
  display_name: string;
  backend_name: string;
  pinyin_sort_key: string;
  node_index: number;
  station_id: number | null;
  station_device_count: number;
  port_count: number;
  longitude: number;
  latitude: number;
  map_x: number;
  map_y: number;
  model_code: string;
  org_name: string;
}

export interface ChargingPileListItem {
  suid: string;
  deviceId: number;
  campusCode: CampusCode;
  campusName: string;
  regionName: string;
  name: string;
  backendName: string;
  portCount: number;
  longitude: number;
  latitude: number;
  mapX: number;
  mapY: number;
  alphaRank: number;
  distanceMeters: number | null;
}

export interface PortLiveDetail {
  port: number;
  barState: PortBarState;
  statusText: PortStatusLabel;
  powerW: number | null;
  durationMinutes: number | null;
  lastReportedAt: number | null;
}

export interface PileLiveStatus {
  suid: string;
  online: boolean;
  portCount: number;
  availableCount: number;
  almostFullCount: number;
  unavailableCount: number;
  ports: PortLiveDetail[];
  updatedAt: number;
}
