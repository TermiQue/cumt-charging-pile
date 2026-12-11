import { CampusCode, PileLiveStatus, SortMode, StartPageMode, DefaultCampusMode } from '../types';

export interface AdminProfile {
  username: string;
  updatedAt: string;
}

export interface AdminLoginResponse {
  token: string;
  expiresAt: number;
  admin: AdminProfile;
}

export interface DailyStatPoint {
  date: string;
  visits: number;
  registeredUsers: number;
}

export interface CampusSupplySummary {
  totalPiles: number;
  activePiles: number;
  bufferedCount: number;
  onlineCount: number;
  offlineCount: number;
  faultPileCount: number;
  faultPortCount: number;
  availablePorts: number;
  almostFullPorts: number;
  busyPorts: number;
  totalPowerW: number;
}

export interface UpstreamMetricsSnapshot {
  activeUpstream: number;
  queuedUpstream: number;
  bufferedPiles: number;
  inflightPiles: number;
  bufferWindowMs: number;
  totalBufferHits: number;
  totalInflightCoalesced: number;
  totalUpstreamRequests: number;
  totalUpstreamErrors: number;
  totalQueries?: number;
  bufferSavedPct?: number;
}

export interface AdminOverviewData {
  siteStats: {
    totalVisits: number;
    cumulativeRegisteredUsers: number;
    currentActiveUsers: number;
    today: DailyStatPoint;
    recentDays: DailyStatPoint[];
    queriedAt: string;
  };
  mlDataset: {
    visitSessions: number;
    requestTraces: number;
    behaviorEvents: number;
    miniprogramLaunches: number;
    supplySnapshots: number;
  };
  campusSupply: {
    nh: CampusSupplySummary;
    wc: CampusSupplySummary;
  };
  preferenceStats: {
    disabledUsers: number;
    defaultPage: { home: number; map: number };
    defaultSort: { distance: number; alphabetical: number; frequency: number };
    defaultCampus: { distance: number; nh: number; wc: number };
  };
  hotPiles: Array<{
    suid: string;
    name: string;
    campusCode: CampusCode;
    pinCount: number;
    hitCount: number;
    activeUsers: number;
    miniprogramJumps: number;
  }>;
  upstream: UpstreamMetricsSnapshot;
}

export interface AdminPileItem {
  suid: string;
  deviceId: number;
  campusCode: CampusCode;
  campusName: string;
  regionName: string;
  groupKey: string;
  displayName: string;
  backendName: string;
  portCount: number;
  longitude: number;
  latitude: number;
  mapX: number;
  mapY: number;
  modelCode: string;
  isActive: boolean;
  updatedAt: string | null;
  pinCount: number;
  hitCount: number;
  liveStatus: PileLiveStatus | null;
}

export interface AdminInspectionResult {
  statuses: Record<string, PileLiveStatus>;
  summary: {
    totalChecked: number;
    bufferedCount: number;
    onlineCount: number;
    offlineCount: number;
    faultPileCount: number;
    faultPortCount: number;
    availablePorts: number;
    almostFullPorts: number;
    busyPorts: number;
    totalPowerW: number;
    durationMs: number;
    checkedAt: number;
  };
}

export interface AdminUserItem {
  id: number;
  email: string;
  status: 0 | 1;
  defaultPage: StartPageMode;
  defaultSort: SortMode;
  defaultCampus: DefaultCampusMode;
  createdAt: string;
  pinCount: number;
  interactedPiles: number;
  totalHits: number;
  lastActiveAt: string | null;
  searchCount: number;
}

export interface AdminUsersListResponse {
  total: number;
  page: number;
  pageSize: number;
  items: AdminUserItem[];
}

export type LogLevelName = 'TRACE' | 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';

export interface StructuredLogEntry {
  ts: string;
  level: LogLevelName;
  scope: string;
  msg: string;
  reqId?: string;
  userId?: number;
  ip?: string;
  method?: string;
  path?: string;
  meta?: Record<string, unknown>;
}

export interface LogFileSummary {
  name: string;
  stream: 'app' | 'error' | 'other';
  sizeBytes: number;
  updatedAt: string;
}

export interface AdminLogsResponse {
  runtimeLevel: LogLevelName;
  source: string;
  count: number;
  files: LogFileSummary[];
  entries: StructuredLogEntry[];
}

export interface AdminSystemSnapshot {
  uptimeSeconds: number;
  nodeVersion: string;
  pid: number;
  storageMode: string;
  runtimeLogLevel: LogLevelName;
  memory: {
    rssMB: number;
    heapUsedMB: number;
    heapTotalMB: number;
  };
  upstream: UpstreamMetricsSnapshot & {
    totalQueries: number;
    bufferSavedPct: number;
  };
  mlPending: {
    pendingSessions: number;
    pendingRequests: number;
    pendingEvents: number;
    pendingSupply: number;
  };
  serverTime: string;
}

export interface AdminMlSummaryResponse {
  counts: {
    visitSessions: number;
    requestTraces: number;
    behaviorEvents: number;
    miniprogramLaunches: number;
    supplySnapshots: number;
  };
  pending: {
    pendingSessions: number;
    pendingRequests: number;
    pendingEvents: number;
    pendingSupply: number;
  };
  eventBreakdown: Array<{
    eventType: string;
    count: number;
    avgDwellMs: number | null;
    weight: number;
  }>;
  envBreakdown: {
    clientEnv: Array<{ label: string; count: number }>;
    osFamily: Array<{ label: string; count: number }>;
    geoRatePct: number;
  };
  hourlyDemand: Array<{
    hour: number;
    events: number;
    requests: number;
  }>;
  recentEvents: Array<{
    id: number;
    eventType: string;
    rewardWeight: number;
    campusCode: string;
    pageMode: string;
    sortMode: string;
    targetSuid: string | null;
    pileName: string | null;
    listRank: number | null;
    distanceM: number | null;
    availPorts: number | null;
    almostFullPorts: number | null;
    busyPorts: number | null;
    channel: string;
    searchKeyword: string;
    dwellMs: number | null;
    userId: number | null;
    createdAt: string;
  }>;
}
