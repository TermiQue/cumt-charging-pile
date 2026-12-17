export type CampusCode = 'nh' | 'wc';

export type PortBarState = 'available' | 'unavailable' | 'almost_full';

export type PortStatusLabel = '可用' | '将满' | '占用' | '故障' | '损坏' | '离线';

export type StartPageMode = 'home' | 'map';
export type SortModePreference = 'distance' | 'alphabetical' | 'frequency';
export type CampusPreference = 'distance' | 'nh' | 'wc';

export interface UserPreferences {
  defaultPage: StartPageMode;
  defaultSort: SortModePreference;
  defaultCampus: CampusPreference;
}

export interface UserPreferencesPatch {
  defaultPage?: StartPageMode;
  defaultSort?: SortModePreference;
  defaultCampus?: CampusPreference;
}

export interface CampusSearchHistory {
  nh: string[];
  wc: string[];
}

export interface LocalFrequencySyncItem {
  suid: string;
  score: number;
  lastTs?: number;
}

export interface LocalActivitySyncInput {
  pinnedSuids?: string[];
  frequencyItems?: LocalFrequencySyncItem[];
  searchHistory?: {
    nh?: string[];
    wc?: string[];
  };
}

export type UsageActionType =
  | 'launch_miniprogram'
  | 'expand'
  | 'inspect_port'
  | 'search_hit'
  | 'refresh_focus'
  | 'map_group';

export const ACTION_WEIGHTS: Record<UsageActionType, number> = {
  launch_miniprogram: 5.0,
  expand: 3.0,
  refresh_focus: 2.0,
  inspect_port: 1.5,
  map_group: 1.5,
  search_hit: 1.0,
};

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

export interface PileCatalogBrief {
  suid: string;
  name: string;
  campusCode: CampusCode;
}

export interface AdminPileRecord extends ChargingPileRecord {
  group_key: string;
  broken_ports: number[];
  is_active: number;
  updated_at?: string;
}

export interface AdminPilePatchInput {
  displayName?: string;
  regionName?: string;
  campusCode?: CampusCode;
  longitude?: number;
  latitude?: number;
  mapX?: number;
  mapY?: number;
  isActive?: boolean;
  brokenPorts?: number[];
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
