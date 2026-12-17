export type CampusCode = 'nh' | 'wc';

export type PortBarState = 'available' | 'unavailable' | 'almost_full';

export type PortStatusLabel = '可用' | '将满' | '占用' | '故障' | '损坏' | '离线';

export type StartPageMode = 'home' | 'map';

export type SortMode = 'distance' | 'alphabetical' | 'frequency';

export type DefaultCampusMode = 'distance' | 'nh' | 'wc';

export type UsageActionType =
  | 'launch_miniprogram'
  | 'expand'
  | 'inspect_port'
  | 'search_hit'
  | 'refresh_focus'
  | 'map_group';

export interface CampusSearchHistory {
  nh: string[];
  wc: string[];
}

export interface PileCatalogBrief {
  suid: string;
  name: string;
  campusCode: CampusCode;
}

export interface ChargingPileItem {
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
  alphaRank?: number;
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

export interface PilesListResponse {
  campus: CampusCode;
  recommendedCampus: CampusCode;
  sortBy: 'distance' | 'alphabetical';
  count: number;
  piles: ChargingPileItem[];
}

export interface AuthUser {
  id: number;
  email: string;
}

export interface AuthSessionResponse {
  token: string;
  user: AuthUser;
  defaultPage?: StartPageMode;
  defaultSort?: SortMode;
  defaultCampus?: DefaultCampusMode;
  pinnedSuids: string[];
  searchHistory: CampusSearchHistory;
  frequencyScores: Record<string, number>;
}

export interface PinnedPileSummary {
  suid: string;
  name: string;
  campusCode: CampusCode;
}
