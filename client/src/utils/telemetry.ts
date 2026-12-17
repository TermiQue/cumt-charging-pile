import { CampusCode, ChargingPileItem, PileLiveStatus } from '../types';

const ANON_ID_STORAGE_KEY = 'lameichezhu_anon_id_v1';
const SESSION_KEY_STORAGE_KEY = 'lameichezhu_session_key_v1';
const BATCH_FLUSH_DELAY_MS = 850;
const MAX_PENDING_EVENTS = 30;

interface TelemetryBehaviorPayload {
  eventType:
    | 'launch_miniprogram'
    | 'pin_pile'
    | 'unpin_pile'
    | 'expand'
    | 'collapse_dwell'
    | 'refresh_focus'
    | 'inspect_port'
    | 'map_group'
    | 'search_hit'
    | 'switch_sort'
    | 'switch_campus'
    | 'switch_page';
  targetSuid?: string | null;
  portNumber?: number | null;
  channel?: string;
  searchKeyword?: string;
  dwellMs?: number | null;
  relatedSuids?: string[];
}

interface WireBehaviorEvent {
  eventType: string;
  campus: CampusCode;
  pageMode: string;
  sortMode: string;
  targetSuid?: string | null;
  listRank?: number | null;
  distanceM?: number | null;
  pileOnline?: boolean | null;
  availPorts?: number | null;
  almostFullPorts?: number | null;
  busyPorts?: number | null;
  portNumber?: number | null;
  channel?: string;
  searchKeyword?: string;
  dwellMs?: number | null;
  candidates?: Array<{
    suid: string;
    rank: number;
    avail: number | null;
    almost: number | null;
    dist: number | null;
  }> | null;
  viewportW?: number | null;
  viewportH?: number | null;
  userLat?: number | null;
  userLng?: number | null;
  geoAccuracyM?: number | null;
}

interface RuntimeTelemetrySnapshot {
  campus: CampusCode;
  pageMode: 'home' | 'map' | 'help';
  sortMode: string;
  authToken: string | null;
  coords: {
    latitude: number;
    longitude: number;
    accuracy?: number | null;
  } | null;
  displayedPiles: ChargingPileItem[];
  statuses: Record<string, PileLiveStatus>;
  onMiniProgramUsage?: (suid: string) => void;
}

function generateRandomId(prefix: string): string {
  const ts = Date.now().toString(36);
  let rand = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint8Array(8);
    crypto.getRandomValues(arr);
    rand = Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    rand = Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 8);
  }
  return `${prefix}_${ts}_${rand}`.slice(0, 38);
}

let cachedAnonId = '';
let cachedSessionKey = '';

function getOrInitAnonId(): string {
  if (cachedAnonId) return cachedAnonId;
  if (typeof window === 'undefined') return '';
  try {
    const existing = window.localStorage.getItem(ANON_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_.-]{8,40}$/.test(existing)) {
      cachedAnonId = existing;
      return existing;
    }
    const created = generateRandomId('cid');
    window.localStorage.setItem(ANON_ID_STORAGE_KEY, created);
    cachedAnonId = created;
    return created;
  } catch {
    cachedAnonId = generateRandomId('cid');
    return cachedAnonId;
  }
}

function getOrInitSessionKey(): string {
  if (cachedSessionKey) return cachedSessionKey;
  if (typeof window === 'undefined') return '';
  try {
    const existing = window.sessionStorage.getItem(SESSION_KEY_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_.-]{8,40}$/.test(existing)) {
      cachedSessionKey = existing;
      return existing;
    }
    const created = generateRandomId('sid');
    window.sessionStorage.setItem(SESSION_KEY_STORAGE_KEY, created);
    cachedSessionKey = created;
    return created;
  } catch {
    cachedSessionKey = generateRandomId('sid');
    return cachedSessionKey;
  }
}

const runtimeCtx: RuntimeTelemetrySnapshot = {
  campus: 'nh',
  pageMode: 'home',
  sortMode: 'alphabetical',
  authToken: null,
  coords: null,
  displayedPiles: [],
  statuses: {},
};

let pendingEvents: WireBehaviorEvent[] = [];
let flushTimer: number | null = null;
let lifecycleBound = false;

const expandOpenedAtMap = new Map<string, number>();

export function syncTelemetryRuntimeContext(next: Partial<RuntimeTelemetrySnapshot>): void {
  Object.assign(runtimeCtx, next);
  bindLifecycleFlushOnce();
}

export function getTelemetryRequestHeaders(): Record<string, string> {
  const anonId = getOrInitAnonId();
  const sessionKey = getOrInitSessionKey();
  const headers: Record<string, string> = {};
  if (anonId) headers['X-Anon-Id'] = anonId;
  if (sessionKey) headers['X-Session-Key'] = sessionKey;
  if (runtimeCtx.campus) headers['X-Campus'] = runtimeCtx.campus;
  if (runtimeCtx.pageMode) headers['X-Page-Mode'] = runtimeCtx.pageMode;
  if (runtimeCtx.sortMode) headers['X-Sort-Mode'] = runtimeCtx.sortMode;
  return headers;
}

function buildCandidatesSnapshot(
  focusSuid?: string | null,
  relatedSuids?: string[]
): WireBehaviorEvent['candidates'] {
  const list = runtimeCtx.displayedPiles;
  if (!list || list.length === 0) return null;

  const focusIdx = focusSuid ? list.findIndex((p) => p.suid === focusSuid) : -1;
  let slice: Array<{ pile: ChargingPileItem; rank: number }> = [];

  if (relatedSuids && relatedSuids.length > 0) {
    const set = new Set(relatedSuids);
    list.forEach((pile, idx) => {
      if (set.has(pile.suid) && slice.length < 12) {
        slice.push({ pile, rank: idx });
      }
    });
  } else if (focusIdx >= 0) {
    const start = Math.max(0, focusIdx - 4);
    const end = Math.min(list.length, start + 10);
    for (let i = start; i < end; i++) {
      slice.push({ pile: list[i], rank: i });
    }
  } else {
    slice = list.slice(0, 8).map((pile, idx) => ({ pile, rank: idx }));
  }

  if (slice.length === 0) return null;

  return slice.map(({ pile, rank }) => {
    const st = runtimeCtx.statuses[pile.suid];
    const hasPorts = Boolean(st?.ports?.length);
    return {
      suid: pile.suid,
      rank,
      avail: hasPorts ? st!.availableCount : null,
      almost: hasPorts ? st!.almostFullCount : null,
      dist: pile.distanceMeters,
    };
  });
}

function flushOpenExpandDwells(): void {
  if (expandOpenedAtMap.size === 0) return;
  const now = Date.now();
  for (const [suid, openedAt] of expandOpenedAtMap.entries()) {
    const dwellMs = now - openedAt;
    if (dwellMs >= 400) {
      pendingEvents.push(
        buildWireEvent({
          eventType: 'collapse_dwell',
          targetSuid: suid,
          dwellMs,
        })
      );
    }
  }
  expandOpenedAtMap.clear();
}

function flushTelemetryQueue(useBeacon = false): void {
  if (flushTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingEvents.length === 0) return;

  const batch = pendingEvents;
  pendingEvents = [];

  const anonId = getOrInitAnonId();
  const sessionKey = getOrInitSessionKey();

  if (
    useBeacon &&
    typeof navigator !== 'undefined' &&
    typeof navigator.sendBeacon === 'function'
  ) {
    try {
      // sendBeacon 无法附带 Authorization 请求头，仅在信标模式才在请求体携带 token
      const beaconBody = JSON.stringify({
        anonId,
        sessionKey,
        ...(runtimeCtx.authToken ? { token: runtimeCtx.authToken } : {}),
        events: batch,
      });
      const ok = navigator.sendBeacon(
        '/api/telemetry/events',
        new Blob([beaconBody], { type: 'application/json' })
      );
      if (ok) return;
    } catch {
      // fallback to keepalive fetch
    }
  }

  if (typeof fetch !== 'undefined') {
    const fetchBody = JSON.stringify({
      anonId,
      sessionKey,
      events: batch,
    });
    void fetch('/api/telemetry/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getTelemetryRequestHeaders(),
        ...(runtimeCtx.authToken ? { Authorization: `Bearer ${runtimeCtx.authToken}` } : {}),
      },
      body: fetchBody,
      keepalive: true,
    }).catch(() => {});
  }
}

function bindLifecycleFlushOnce(): void {
  if (lifecycleBound || typeof window === 'undefined') return;
  lifecycleBound = true;

  const flushOnHide = () => {
    if (document.visibilityState === 'hidden') {
      flushTelemetryQueue(true);
    }
  };
  document.addEventListener('visibilitychange', flushOnHide);
  window.addEventListener('pagehide', () => {
    flushOpenExpandDwells();
    flushTelemetryQueue(true);
  });
}

function buildWireEvent(payload: TelemetryBehaviorPayload): WireBehaviorEvent {
  const suid = payload.targetSuid || null;
  const list = runtimeCtx.displayedPiles;
  const rankIdx = suid ? list.findIndex((p) => p.suid === suid) : -1;
  const targetPile = rankIdx >= 0 ? list[rankIdx] : null;
  const st = suid ? runtimeCtx.statuses[suid] : undefined;
  const hasPorts = Boolean(st?.ports?.length);

  const includeCandidates =
    payload.eventType === 'launch_miniprogram' ||
    payload.eventType === 'expand' ||
    payload.eventType === 'pin_pile' ||
    payload.eventType === 'map_group' ||
    payload.eventType === 'search_hit';

  return {
    eventType: payload.eventType,
    campus: runtimeCtx.campus,
    pageMode: runtimeCtx.pageMode,
    sortMode: runtimeCtx.sortMode,
    targetSuid: suid,
    listRank: rankIdx >= 0 ? rankIdx : null,
    distanceM: targetPile?.distanceMeters ?? null,
    pileOnline: hasPorts ? st!.online : null,
    availPorts: hasPorts ? st!.availableCount : null,
    almostFullPorts: hasPorts ? st!.almostFullCount : null,
    busyPorts: hasPorts ? st!.unavailableCount : null,
    portNumber: payload.portNumber ?? null,
    channel: payload.channel,
    searchKeyword: payload.searchKeyword,
    dwellMs: payload.dwellMs ?? null,
    candidates: includeCandidates
      ? buildCandidatesSnapshot(suid, payload.relatedSuids)
      : null,
    viewportW: window.innerWidth || null,
    viewportH: window.innerHeight || null,
    userLat: runtimeCtx.coords?.latitude ?? null,
    userLng: runtimeCtx.coords?.longitude ?? null,
    geoAccuracyM: runtimeCtx.coords?.accuracy ?? null,
  };
}

export function emitTelemetryBehavior(
  payload: TelemetryBehaviorPayload,
  options?: { urgent?: boolean }
): void {
  if (typeof window === 'undefined') return;

  pendingEvents.push(buildWireEvent(payload));

  if (options?.urgent || pendingEvents.length >= MAX_PENDING_EVENTS) {
    flushTelemetryQueue(Boolean(options?.urgent));
    return;
  }

  if (flushTimer === null) {
    flushTimer = window.setTimeout(() => {
      flushTimer = null;
      flushTelemetryQueue(false);
    }, BATCH_FLUSH_DELAY_MS);
  }
}

export function notifyDetailExpanded(suid: string): void {
  expandOpenedAtMap.set(suid, Date.now());
  emitTelemetryBehavior({
    eventType: 'expand',
    targetSuid: suid,
  });
}

export function notifyDetailCollapsed(suid: string | null): void {
  if (!suid) return;
  const openedAt = expandOpenedAtMap.get(suid);
  expandOpenedAtMap.delete(suid);
  if (!openedAt) return;
  const dwellMs = Date.now() - openedAt;
  if (dwellMs >= 400) {
    emitTelemetryBehavior({
      eventType: 'collapse_dwell',
      targetSuid: suid,
      dwellMs,
    });
  }
}

export function notifyMiniProgramLaunch(suid: string, channel: 'wechat' | 'alipay'): void {
  const openedAt = expandOpenedAtMap.get(suid);
  const dwellMs = openedAt ? Math.max(0, Date.now() - openedAt) : null;

  runtimeCtx.onMiniProgramUsage?.(suid);

  emitTelemetryBehavior(
    {
      eventType: 'launch_miniprogram',
      targetSuid: suid,
      channel,
      dwellMs,
    },
    { urgent: true }
  );
}
