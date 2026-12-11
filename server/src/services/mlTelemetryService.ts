import crypto from 'crypto';
import { Request } from 'express';
import { RowDataPacket } from 'mysql2/promise';
import { config } from '../config';
import { database } from '../db/database';
import { pileRepository } from '../db/pileRepository';
import { createLogger, getLogContext } from '../logger';
import { CampusCode, PileLiveStatus } from '../types';

const log = createLogger('MLTelemetry');

const HASH_SALT = `cumt_charging_ml_v1:${(config.auth.jwtSecret || 'default_salt').slice(0, 12)}`;
const FLUSH_INTERVAL_MS = 1500;
const MAX_QUEUE_SIZE = 3000;
const BATCH_CHUNK_SIZE = 80;

const SUPPLY_SAMPLE_INTERVAL_MS = 5 * 60 * 1000;
const SUPPLY_STATE_FLIP_MIN_MS = 60 * 1000;

export type MlBehaviorEventType =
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

export const ML_DEFAULT_WEIGHTS: Record<string, number> = {
  launch_miniprogram: 5.0,
  pin_pile: 4.0,
  expand: 3.0,
  refresh_focus: 2.0,
  inspect_port: 1.5,
  map_group: 1.5,
  search_hit: 1.0,
  collapse_dwell: 0.5,
  unpin_pile: -1.5,
  switch_sort: 0,
  switch_campus: 0,
  switch_page: 0,
};

export interface ClientBehaviorEventInput {
  eventType: string;
  campus?: string;
  pageMode?: string;
  sortMode?: string;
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
    rank?: number;
    avail?: number | null;
    almost?: number | null;
    dist?: number | null;
  }> | null;
  viewportW?: number | null;
  viewportH?: number | null;
  userLat?: number | null;
  userLng?: number | null;
  geoAccuracyM?: number | null;
}

interface SessionUpsertRecord {
  sessionKey: string;
  anonId: string;
  userId: number | null;
  ipHash: string;
  ipSubnetHash: string;
  campusCode: CampusCode;
  entryPage: 'home' | 'map';
  initialSortMode: string;
  hasGeo: number;
  userLat: number | null;
  userLng: number | null;
  geoAccuracyM: number | null;
  deviceType: string;
  containerEnv: string;
  osFamily: string;
  viewportW: number | null;
  viewportH: number | null;
  dayOfWeek: number;
  hourOfDay: number;
  requestDelta: number;
  eventDelta: number;
}

interface RequestTraceRow {
  reqId: string;
  sessionKey: string;
  anonId: string;
  userId: number | null;
  ipHash: string;
  ipSubnetHash: string;
  httpMethod: string;
  endpoint: string;
  statusCode: number;
  durationMs: number;
  campusCode: string;
  pageMode: string;
  sortMode: string;
  triggerType: string;
  hasGeo: number;
  userLat: number | null;
  userLng: number | null;
  geoAccuracyM: number | null;
  targetSuidCount: number;
  targetSuidsCsv: string;
  requestParamsJson: string | null;
  clientEnv: string;
  deviceType: string;
  osFamily: string;
  userAgent: string;
  dayOfWeek: number;
  hourOfDay: number;
}

interface BehaviorEventRow {
  sessionKey: string;
  anonId: string;
  userId: number | null;
  ipSubnetHash: string;
  eventType: string;
  rewardWeight: number;
  campusCode: CampusCode;
  pageMode: string;
  sortMode: string;
  targetSuid: string | null;
  groupKey: string;
  listRank: number | null;
  distanceM: number | null;
  pileOnline: number | null;
  availPorts: number | null;
  almostFullPorts: number | null;
  busyPorts: number | null;
  portNumber: number | null;
  channel: string;
  searchKeyword: string;
  dwellMs: number | null;
  candidatesJson: string | null;
  dayOfWeek: number;
  hourOfDay: number;
  minuteOfDay: number;
}

interface SupplySnapshotRow {
  pileSuid: string;
  campusCode: CampusCode;
  groupKey: string;
  online: number;
  portCount: number;
  availPorts: number;
  almostFullPorts: number;
  busyPorts: number;
  totalPowerW: number;
  dayOfWeek: number;
  hourOfDay: number;
  minuteOfDay: number;
}

export interface MlDatasetCountsSnapshot {
  visitSessions: number;
  requestTraces: number;
  behaviorEvents: number;
  miniprogramLaunches: number;
  supplySnapshots: number;
}

function extractBeijingTimeFeatures(date = new Date()): {
  dayOfWeek: number;
  hourOfDay: number;
  minuteOfDay: number;
} {
  const utcMs = date.getTime() + date.getTimezoneOffset() * 60000;
  const bj = new Date(utcMs + 8 * 3600000);
  const jsDay = bj.getDay(); // 0=Sun..6=Sat
  const dayOfWeek = jsDay === 0 ? 7 : jsDay; // 1=Mon..7=Sun
  const hourOfDay = bj.getHours();
  const minuteOfDay = hourOfDay * 60 + bj.getMinutes();
  return { dayOfWeek, hourOfDay, minuteOfDay };
}

function shortSaltedHash(input: string): string {
  if (!input) return '';
  return crypto.createHash('sha256').update(`${HASH_SALT}|${input}`).digest('hex').slice(0, 16);
}

export function hashIpAndSubnet(rawIp: string): { ipHash: string; ipSubnetHash: string } {
  const ip = (rawIp || '').replace(/^::ffff:/, '').trim();
  if (!ip || ip === 'unknown') {
    return { ipHash: '', ipSubnetHash: '' };
  }
  let subnet = ip;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split('.');
    subnet = `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  } else if (ip.includes(':')) {
    const parts = ip.split(':').slice(0, 3);
    subnet = `${parts.join(':')}::/48`;
  }
  return {
    ipHash: shortSaltedHash(ip),
    ipSubnetHash: shortSaltedHash(subnet),
  };
}

export function classifyUserAgent(rawUa: string): {
  clientEnv: 'wechat' | 'alipay' | 'browser';
  deviceType: 'mobile' | 'tablet' | 'desktop';
  osFamily: string;
} {
  const ua = rawUa || '';
  const clientEnv: 'wechat' | 'alipay' | 'browser' = /MicroMessenger/i.test(ua)
    ? 'wechat'
    : /AlipayClient/i.test(ua)
    ? 'alipay'
    : 'browser';

  let osFamily = 'other';
  if (/HarmonyOS|ArkWeb/i.test(ua)) osFamily = 'harmony';
  else if (/iPhone|iPad|iPod|iOS/i.test(ua)) osFamily = 'ios';
  else if (/Android/i.test(ua)) osFamily = 'android';
  else if (/Macintosh|Mac OS X/i.test(ua)) osFamily = 'macos';
  else if (/Windows/i.test(ua)) osFamily = 'windows';
  else if (/Linux/i.test(ua)) osFamily = 'linux';

  let deviceType: 'mobile' | 'tablet' | 'desktop' = 'desktop';
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    deviceType = 'tablet';
  } else if (/Mobile|iPhone|iPod|Android|HarmonyOS/i.test(ua)) {
    deviceType = 'mobile';
  }

  return { clientEnv, deviceType, osFamily };
}

function sanitizeIdToken(raw: unknown, maxLen = 40): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().slice(0, maxLen);
  return /^[a-zA-Z0-9_.-]+$/.test(cleaned) ? cleaned : '';
}

function clampFiniteInt(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function parseCoord(raw: unknown, limit: number): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || Math.abs(n) > limit) return null;
  return Math.round(n * 1e6) / 1e6;
}

function normalizeEndpointPattern(reqPath: string): {
  endpoint: string;
  pathSuid: string | null;
} {
  const qrCardMatch = reqPath.match(/^\/api\/piles\/([0-9A-Za-z_-]+)\/qrcode-card\.png$/);
  if (qrCardMatch) {
    return { endpoint: '/api/piles/:suid/qrcode-card.png', pathSuid: qrCardMatch[1] };
  }
  const qrPngMatch = reqPath.match(/^\/api\/piles\/([0-9A-Za-z_-]+)\/qrcode\.png$/);
  if (qrPngMatch) {
    return { endpoint: '/api/piles/:suid/qrcode.png', pathSuid: qrPngMatch[1] };
  }
  const pinMoveMatch = reqPath.match(/^\/api\/pins\/([0-9A-Za-z_-]+)\/move$/);
  if (pinMoveMatch) {
    return { endpoint: '/api/pins/:suid/move', pathSuid: pinMoveMatch[1] };
  }
  const pinItemMatch = reqPath.match(/^\/api\/pins\/([0-9A-Za-z_-]+)$/);
  if (pinItemMatch) {
    return { endpoint: '/api/pins/:suid', pathSuid: pinItemMatch[1] };
  }
  return { endpoint: reqPath.slice(0, 96), pathSuid: null };
}

const SENSITIVE_PARAM_KEYS = new Set([
  'password',
  'newpassword',
  'currentpassword',
  'code',
  'token',
  'key',
  'email',
]);

function extractSafeRequestParams(
  req: Request,
  fullPath: string,
  pathSuid: string | null
): {
  campusCode: string;
  sortMode: string;
  triggerType: string;
  hasGeo: number;
  userLat: number | null;
  userLng: number | null;
  geoAccuracyM: number | null;
  targetSuids: string[];
  paramsJson: string | null;
} {
  const headerCampus = typeof req.headers['x-campus'] === 'string' ? req.headers['x-campus'] : '';
  const headerSort =
    typeof req.headers['x-sort-mode'] === 'string' ? req.headers['x-sort-mode'] : '';
  const body =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  const query = (req.query || {}) as Record<string, unknown>;

  const rawCampus = String(query.campus || body.campus || headerCampus || '')
    .trim()
    .toLowerCase();
  const campusCode = rawCampus === 'nh' || rawCampus === 'wc' ? rawCampus : '';

  const userLat = parseCoord(query.lat ?? body.userLat, 90);
  const userLng = parseCoord(query.lng ?? body.userLng, 180);
  const geoAccuracyM = clampFiniteInt(query.acc ?? body.geoAccuracyM, 0, 50000);
  const hasGeo = userLat !== null && userLng !== null ? 1 : 0;

  let sortMode = headerSort.trim().slice(0, 20);
  if (!sortMode && fullPath === '/api/piles') {
    sortMode = hasGeo ? 'distance' : 'alphabetical';
  }

  let triggerType = '';
  if (typeof body.trigger === 'string') {
    triggerType = body.trigger.trim().slice(0, 24);
  } else if (typeof body.action === 'string') {
    triggerType = body.action.trim().slice(0, 24);
  } else if (fullPath === '/api/piles') {
    triggerType = 'list_nodes';
  } else if (fullPath.endsWith('.png')) {
    triggerType = 'wechat_qr';
  } else if (fullPath === '/api/telemetry/events') {
    triggerType = 'behavior_batch';
  }

  const suids: string[] = [];
  if (pathSuid && pileRepository.isValidSuid(pathSuid)) {
    suids.push(pathSuid);
  }
  if (typeof body.suid === 'string' && pileRepository.isValidSuid(body.suid.trim())) {
    suids.push(body.suid.trim());
  }
  if (Array.isArray(body.suids)) {
    for (const s of body.suids) {
      if (typeof s === 'string' && pileRepository.isValidSuid(s.trim())) {
        suids.push(s.trim());
        if (suids.length >= 25) break;
      }
    }
  }

  const safeObj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(query)) {
    if (k === 'lat' || k === 'lng' || SENSITIVE_PARAM_KEYS.has(k.toLowerCase())) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      safeObj[k] = typeof v === 'string' ? v.slice(0, 64) : v;
    }
  }

  if (fullPath === '/api/telemetry/events') {
    const evts = Array.isArray(body.events) ? body.events : [];
    safeObj.eventCount = evts.length;
  } else {
    for (const [k, v] of Object.entries(body)) {
      if (
        k === 'suids' ||
        k === 'suid' ||
        k === 'events' ||
        SENSITIVE_PARAM_KEYS.has(k.toLowerCase())
      ) {
        continue;
      }
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        safeObj[k] = typeof v === 'string' ? v.slice(0, 64) : v;
      }
    }
  }

  return {
    campusCode,
    sortMode,
    triggerType,
    hasGeo,
    userLat,
    userLng,
    geoAccuracyM,
    targetSuids: Array.from(new Set(suids)),
    paramsJson: Object.keys(safeObj).length > 0 ? JSON.stringify(safeObj) : null,
  };
}

/**
 * 推荐排序模型数据采集引擎：
 * 采用内存有界队列 + 1.5 秒异步批量多行 INSERT，对前台 API 响应零阻塞延迟。
 */
class MlTelemetryService {
  private sessionMap = new Map<string, SessionUpsertRecord>();
  private requestQueue: RequestTraceRow[] = [];
  private eventQueue: BehaviorEventRow[] = [];
  private supplyQueue: SupplySnapshotRow[] = [];

  private lastSupplySampleMap = new Map<
    string,
    { sampledAt: number; hadAvail: boolean }
  >();

  private flushTimer: NodeJS.Timeout | null = null;
  private flushing = false;

  constructor() {
    this.flushTimer = setInterval(() => {
      void this.flushAll();
    }, FLUSH_INTERVAL_MS);
    this.flushTimer.unref();
  }

  /**
   * 记录每一次真实客户端 HTTP API 请求详细特征（在 res.on('finish') 后零阻塞入队）
   */
  recordHttpRequest(
    req: Request,
    fullPath: string,
    statusCode: number,
    durationMs: number
  ): void {
    if (!database.getPool()) return;
    if (!fullPath.startsWith('/api')) return;
    if (fullPath.startsWith('/api/admin') || fullPath === '/api/health') return;

    const ua = String(req.headers['user-agent'] || '').slice(0, 255);
    const anonId = sanitizeIdToken(req.headers['x-anon-id'], 40);
    const sessionKey = sanitizeIdToken(req.headers['x-session-key'], 40);

    // 过滤未带前端匿名标识的纯命令行脚本探测
    if (!anonId && !sessionKey && /^(curl|wget|python-urllib|go-http-client)/i.test(ua)) {
      return;
    }

    const ctx = getLogContext();
    const userId = ctx?.userId ?? null;
    const rawIp = ctx?.ip || req.ip || req.socket.remoteAddress || '';
    const { ipHash, ipSubnetHash } = hashIpAndSubnet(rawIp);
    const { clientEnv, deviceType, osFamily } = classifyUserAgent(ua);
    const { dayOfWeek, hourOfDay } = extractBeijingTimeFeatures();
    const { endpoint, pathSuid } = normalizeEndpointPattern(fullPath);
    const extracted = extractSafeRequestParams(req, fullPath, pathSuid);

    const rawPageMode =
      typeof req.headers['x-page-mode'] === 'string'
        ? req.headers['x-page-mode'].trim().slice(0, 16)
        : '';
    const pageMode =
      rawPageMode === 'map' || rawPageMode === 'help' || rawPageMode === 'home'
        ? rawPageMode
        : '';

    if (sessionKey) {
      this.mergeSessionUpsert({
        sessionKey,
        anonId,
        userId,
        ipHash,
        ipSubnetHash,
        campusCode: extracted.campusCode === 'wc' ? 'wc' : 'nh',
        entryPage: pageMode === 'map' ? 'map' : 'home',
        initialSortMode: extracted.sortMode || 'alphabetical',
        hasGeo: extracted.hasGeo,
        userLat: extracted.userLat,
        userLng: extracted.userLng,
        geoAccuracyM: extracted.geoAccuracyM,
        deviceType,
        containerEnv: clientEnv,
        osFamily,
        viewportW: null,
        viewportH: null,
        dayOfWeek,
        hourOfDay,
        requestDelta: 1,
        eventDelta: 0,
      });
    }

    if (this.requestQueue.length < MAX_QUEUE_SIZE) {
      this.requestQueue.push({
        reqId: ctx?.reqId || '',
        sessionKey,
        anonId,
        userId,
        ipHash,
        ipSubnetHash,
        httpMethod: req.method.slice(0, 10),
        endpoint,
        statusCode,
        durationMs: Math.max(0, Math.round(durationMs)),
        campusCode: extracted.campusCode,
        pageMode,
        sortMode: extracted.sortMode,
        triggerType: extracted.triggerType,
        hasGeo: extracted.hasGeo,
        userLat: extracted.userLat,
        userLng: extracted.userLng,
        geoAccuracyM: extracted.geoAccuracyM,
        targetSuidCount: extracted.targetSuids.length,
        targetSuidsCsv: extracted.targetSuids.join(',').slice(0, 512),
        requestParamsJson: extracted.paramsJson,
        clientEnv,
        deviceType,
        osFamily,
        userAgent: ua,
        dayOfWeek,
        hourOfDay,
      });
    }

    if (this.requestQueue.length >= BATCH_CHUNK_SIZE) {
      void this.flushAll();
    }
  }

  /**
   * 批量记录前端上报的细粒度交互行为事件（含小程序跳转 5.0 权重、停留时长、列表曝光位次与同屏候选负样本）
   */
  recordClientBehaviorEvents(
    req: Request,
    userId: number | null,
    events: ClientBehaviorEventInput[]
  ): number {
    if (!database.getPool() || !Array.isArray(events) || events.length === 0) return 0;

    const ua = String(req.headers['user-agent'] || '').slice(0, 255);
    const anonId = sanitizeIdToken(req.headers['x-anon-id'], 40);
    const sessionKey = sanitizeIdToken(req.headers['x-session-key'], 40);
    const rawIp = getLogContext()?.ip || req.ip || req.socket.remoteAddress || '';
    const { ipHash, ipSubnetHash } = hashIpAndSubnet(rawIp);
    const { clientEnv, deviceType, osFamily } = classifyUserAgent(ua);
    const { dayOfWeek, hourOfDay, minuteOfDay } = extractBeijingTimeFeatures();

    let accepted = 0;

    for (const raw of events.slice(0, 25)) {
      if (!raw || typeof raw.eventType !== 'string') continue;
      const eventType = raw.eventType.trim().slice(0, 32);
      if (!/^[a-z0-9_]+$/.test(eventType)) continue;

      const campusCode: CampusCode = raw.campus === 'wc' ? 'wc' : 'nh';
      const pageMode =
        raw.pageMode === 'map' || raw.pageMode === 'help' ? raw.pageMode : 'home';
      const sortMode = typeof raw.sortMode === 'string' ? raw.sortMode.trim().slice(0, 20) : '';

      const cleanSuid =
        typeof raw.targetSuid === 'string' && pileRepository.isValidSuid(raw.targetSuid.trim())
          ? raw.targetSuid.trim()
          : null;
      const groupKey = cleanSuid ? pileRepository.getGroupKeyBySuid(cleanSuid) : '';
      const rewardWeight = ML_DEFAULT_WEIGHTS[eventType] ?? 0;

      let candidatesJson: string | null = null;
      if (Array.isArray(raw.candidates) && raw.candidates.length > 0) {
        const cleanCands = raw.candidates
          .filter(
            (c) =>
              c &&
              typeof c.suid === 'string' &&
              pileRepository.isValidSuid(c.suid.trim())
          )
          .slice(0, 16)
          .map((c) => ({
            s: c.suid.trim(),
            r: clampFiniteInt(c.rank, 0, 200),
            a: clampFiniteInt(c.avail, 0, 24),
            f: clampFiniteInt(c.almost, 0, 24),
            d: clampFiniteInt(c.dist, 0, 50000),
          }));
        if (cleanCands.length > 0) {
          candidatesJson = JSON.stringify(cleanCands);
        }
      }

      if (this.eventQueue.length < MAX_QUEUE_SIZE) {
        this.eventQueue.push({
          sessionKey,
          anonId,
          userId,
          ipSubnetHash,
          eventType,
          rewardWeight,
          campusCode,
          pageMode,
          sortMode,
          targetSuid: cleanSuid,
          groupKey,
          listRank: clampFiniteInt(raw.listRank, 0, 300),
          distanceM: clampFiniteInt(raw.distanceM, 0, 100000),
          pileOnline:
            typeof raw.pileOnline === 'boolean' ? (raw.pileOnline ? 1 : 0) : null,
          availPorts: clampFiniteInt(raw.availPorts, 0, 24),
          almostFullPorts: clampFiniteInt(raw.almostFullPorts, 0, 24),
          busyPorts: clampFiniteInt(raw.busyPorts, 0, 24),
          portNumber: clampFiniteInt(raw.portNumber, 1, 24),
          channel: typeof raw.channel === 'string' ? raw.channel.trim().slice(0, 24) : '',
          searchKeyword:
            typeof raw.searchKeyword === 'string' ? raw.searchKeyword.trim().slice(0, 64) : '',
          dwellMs: clampFiniteInt(raw.dwellMs, 0, 3600000),
          candidatesJson,
          dayOfWeek,
          hourOfDay,
          minuteOfDay,
        });
        accepted += 1;
      }

      if (sessionKey) {
        const userLat = parseCoord(raw.userLat, 90);
        const userLng = parseCoord(raw.userLng, 180);
        this.mergeSessionUpsert({
          sessionKey,
          anonId,
          userId,
          ipHash,
          ipSubnetHash,
          campusCode,
          entryPage: pageMode === 'map' ? 'map' : 'home',
          initialSortMode: sortMode || 'alphabetical',
          hasGeo: userLat !== null && userLng !== null ? 1 : 0,
          userLat,
          userLng,
          geoAccuracyM: clampFiniteInt(raw.geoAccuracyM, 0, 50000),
          deviceType,
          containerEnv: clientEnv,
          osFamily,
          viewportW: clampFiniteInt(raw.viewportW, 200, 10000),
          viewportH: clampFiniteInt(raw.viewportH, 200, 10000),
          dayOfWeek,
          hourOfDay,
          requestDelta: 0,
          eventDelta: 1,
        });
      }
    }

    if (this.eventQueue.length >= BATCH_CHUNK_SIZE) {
      void this.flushAll();
    }
    return accepted;
  }

  /**
   * 采样单座充电桩实时供需态势快照（单桩 5 分钟节流 + 满桩/空出状态翻转 1 分钟灵敏捕获）
   */
  recordPileSupplySnapshot(status: PileLiveStatus): void {
    if (!database.getPool()) return;
    const campusCode = pileRepository.getCampusBySuid(status.suid);
    if (!campusCode) return;

    const now = Date.now();
    const hadAvail = status.online && status.availableCount > 0;
    const prev = this.lastSupplySampleMap.get(status.suid);
    if (prev) {
      const elapsed = now - prev.sampledAt;
      const availabilityFlipped = prev.hadAvail !== hadAvail;
      if (
        elapsed < SUPPLY_SAMPLE_INTERVAL_MS &&
        (!availabilityFlipped || elapsed < SUPPLY_STATE_FLIP_MIN_MS)
      ) {
        return;
      }
    }
    this.lastSupplySampleMap.set(status.suid, { sampledAt: now, hadAvail });

    let totalPowerW = 0;
    for (const p of status.ports) {
      if (p.powerW !== null && p.powerW > 0 && p.barState !== 'available') {
        totalPowerW += p.powerW;
      }
    }

    const { dayOfWeek, hourOfDay, minuteOfDay } = extractBeijingTimeFeatures();
    if (this.supplyQueue.length < MAX_QUEUE_SIZE) {
      this.supplyQueue.push({
        pileSuid: status.suid,
        campusCode,
        groupKey: pileRepository.getGroupKeyBySuid(status.suid),
        online: status.online ? 1 : 0,
        portCount: status.portCount,
        availPorts: status.availableCount,
        almostFullPorts: status.almostFullCount,
        busyPorts: status.unavailableCount,
        totalPowerW: Math.round(totalPowerW),
        dayOfWeek,
        hourOfDay,
        minuteOfDay,
      });
    }
  }

  private mergeSessionUpsert(incoming: SessionUpsertRecord): void {
    const existing = this.sessionMap.get(incoming.sessionKey);
    if (!existing) {
      if (this.sessionMap.size < MAX_QUEUE_SIZE) {
        this.sessionMap.set(incoming.sessionKey, { ...incoming });
      }
      return;
    }

    existing.requestDelta += incoming.requestDelta;
    existing.eventDelta += incoming.eventDelta;
    if (incoming.anonId && !existing.anonId) existing.anonId = incoming.anonId;
    if (incoming.userId !== null) existing.userId = incoming.userId;
    if (incoming.hasGeo) {
      existing.hasGeo = 1;
      existing.userLat = incoming.userLat;
      existing.userLng = incoming.userLng;
      existing.geoAccuracyM = incoming.geoAccuracyM;
    }
    if (incoming.viewportW !== null) existing.viewportW = incoming.viewportW;
    if (incoming.viewportH !== null) existing.viewportH = incoming.viewportH;
  }

  async flushAll(): Promise<void> {
    if (this.flushing) return;
    const pool = database.getPool();
    if (!pool) return;
    if (
      this.sessionMap.size === 0 &&
      this.requestQueue.length === 0 &&
      this.eventQueue.length === 0 &&
      this.supplyQueue.length === 0
    ) {
      return;
    }

    this.flushing = true;
    try {
      // 1. 批量写入访问会话表
      if (this.sessionMap.size > 0) {
        const sessions = Array.from(this.sessionMap.values());
        this.sessionMap.clear();
        for (let i = 0; i < sessions.length; i += BATCH_CHUNK_SIZE) {
          const chunk = sessions.slice(i, i + BATCH_CHUNK_SIZE);
          const placeholders = chunk
            .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .join(', ');
          const params: Array<string | number | null> = [];
          for (const s of chunk) {
            params.push(
              s.sessionKey,
              s.anonId,
              s.userId,
              s.ipHash,
              s.ipSubnetHash,
              s.campusCode,
              s.entryPage,
              s.initialSortMode,
              s.hasGeo,
              s.userLat,
              s.userLng,
              s.geoAccuracyM,
              s.deviceType,
              s.containerEnv,
              s.osFamily,
              s.viewportW,
              s.viewportH,
              s.dayOfWeek,
              s.hourOfDay,
              s.requestDelta,
              s.eventDelta
            );
          }
          await pool.query(
            `INSERT INTO ml_visit_sessions (
              session_key, anon_id, user_id, ip_hash, ip_subnet_hash,
              campus_code, entry_page, initial_sort_mode,
              has_geo, user_lat, user_lng, geo_accuracy_m,
              device_type, container_env, os_family, viewport_w, viewport_h,
              day_of_week, hour_of_day, request_count, event_count
            ) VALUES ${placeholders}
            ON DUPLICATE KEY UPDATE
              anon_id = IF(anon_id = '', VALUES(anon_id), anon_id),
              user_id = COALESCE(VALUES(user_id), user_id),
              has_geo = GREATEST(has_geo, VALUES(has_geo)),
              user_lat = COALESCE(VALUES(user_lat), user_lat),
              user_lng = COALESCE(VALUES(user_lng), user_lng),
              geo_accuracy_m = COALESCE(VALUES(geo_accuracy_m), geo_accuracy_m),
              viewport_w = COALESCE(VALUES(viewport_w), viewport_w),
              viewport_h = COALESCE(VALUES(viewport_h), viewport_h),
              request_count = request_count + VALUES(request_count),
              event_count = event_count + VALUES(event_count),
              last_active_at = CURRENT_TIMESTAMP(3)`,
            params
          );
        }
      }

      // 2. 批量写入全量 API 请求详细数据表
      if (this.requestQueue.length > 0) {
        const reqRows = this.requestQueue.splice(0, this.requestQueue.length);
        for (let i = 0; i < reqRows.length; i += BATCH_CHUNK_SIZE) {
          const chunk = reqRows.slice(i, i + BATCH_CHUNK_SIZE);
          const placeholders = chunk
            .map(
              () =>
                '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )
            .join(', ');
          const params: Array<string | number | null> = [];
          for (const r of chunk) {
            params.push(
              r.reqId,
              r.sessionKey,
              r.anonId,
              r.userId,
              r.ipHash,
              r.ipSubnetHash,
              r.httpMethod,
              r.endpoint,
              r.statusCode,
              r.durationMs,
              r.campusCode,
              r.pageMode,
              r.sortMode,
              r.triggerType,
              r.hasGeo,
              r.userLat,
              r.userLng,
              r.geoAccuracyM,
              r.targetSuidCount,
              r.targetSuidsCsv,
              r.requestParamsJson,
              r.clientEnv,
              r.deviceType,
              r.osFamily,
              r.userAgent,
              r.dayOfWeek,
              r.hourOfDay
            );
          }
          await pool.query(
            `INSERT INTO ml_request_traces (
              req_id, session_key, anon_id, user_id, ip_hash, ip_subnet_hash,
              http_method, endpoint, status_code, duration_ms,
              campus_code, page_mode, sort_mode, trigger_type,
              has_geo, user_lat, user_lng, geo_accuracy_m,
              target_suid_count, target_suids_csv, request_params_json,
              client_env, device_type, os_family, user_agent,
              day_of_week, hour_of_day
            ) VALUES ${placeholders}`,
            params
          );
        }
      }

      // 3. 批量写入用户交互行为样本表
      if (this.eventQueue.length > 0) {
        const evtRows = this.eventQueue.splice(0, this.eventQueue.length);
        for (let i = 0; i < evtRows.length; i += BATCH_CHUNK_SIZE) {
          const chunk = evtRows.slice(i, i + BATCH_CHUNK_SIZE);
          const placeholders = chunk
            .map(
              () => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )
            .join(', ');
          const params: Array<string | number | null> = [];
          for (const e of chunk) {
            params.push(
              e.sessionKey,
              e.anonId,
              e.userId,
              e.ipSubnetHash,
              e.eventType,
              e.rewardWeight,
              e.campusCode,
              e.pageMode,
              e.sortMode,
              e.targetSuid,
              e.groupKey,
              e.listRank,
              e.distanceM,
              e.pileOnline,
              e.availPorts,
              e.almostFullPorts,
              e.busyPorts,
              e.portNumber,
              e.channel,
              e.searchKeyword,
              e.dwellMs,
              e.candidatesJson,
              e.dayOfWeek,
              e.hourOfDay,
              e.minuteOfDay
            );
          }
          await pool.query(
            `INSERT INTO ml_behavior_events (
              session_key, anon_id, user_id, ip_subnet_hash,
              event_type, reward_weight, campus_code, page_mode, sort_mode,
              target_suid, group_key, list_rank, distance_m,
              pile_online, avail_ports, almost_full_ports, busy_ports, port_number,
              channel, search_keyword, dwell_ms, candidates_json,
              day_of_week, hour_of_day, minute_of_day
            ) VALUES ${placeholders}`,
            params
          );
        }
      }

      // 4. 批量写入充电桩实时供需态势快照表
      if (this.supplyQueue.length > 0) {
        const supRows = this.supplyQueue.splice(0, this.supplyQueue.length);
        for (let i = 0; i < supRows.length; i += BATCH_CHUNK_SIZE) {
          const chunk = supRows.slice(i, i + BATCH_CHUNK_SIZE);
          const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
          const params: Array<string | number | null> = [];
          for (const s of chunk) {
            params.push(
              s.pileSuid,
              s.campusCode,
              s.groupKey,
              s.online,
              s.portCount,
              s.availPorts,
              s.almostFullPorts,
              s.busyPorts,
              s.totalPowerW,
              s.dayOfWeek,
              s.hourOfDay,
              s.minuteOfDay
            );
          }
          await pool.query(
            `INSERT INTO ml_pile_supply_snapshots (
              pile_suid, campus_code, group_key, online, port_count,
              avail_ports, almost_full_ports, busy_ports, total_power_w,
              day_of_week, hour_of_day, minute_of_day
            ) VALUES ${placeholders}`,
            params
          );
        }
      }
    } catch (err) {
      log.warn('批量刷写推荐模型训练数据异常', { err });
    } finally {
      this.flushing = false;
    }
  }

  getPendingQueueStatus(): {
    pendingSessions: number;
    pendingRequests: number;
    pendingEvents: number;
    pendingSupply: number;
  } {
    return {
      pendingSessions: this.sessionMap.size,
      pendingRequests: this.requestQueue.length,
      pendingEvents: this.eventQueue.length,
      pendingSupply: this.supplyQueue.length,
    };
  }

  async getDatasetCounts(): Promise<MlDatasetCountsSnapshot> {
    await this.flushAll();
    const pool = database.getPool();
    if (!pool) {
      return {
        visitSessions: 0,
        requestTraces: 0,
        behaviorEvents: 0,
        miniprogramLaunches: 0,
        supplySnapshots: 0,
      };
    }

    const [[sessRow], [reqRow], [evtRow], [mpRow], [supRow]] = await Promise.all([
      pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM ml_visit_sessions'),
      pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM ml_request_traces'),
      pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM ml_behavior_events'),
      pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS cnt FROM ml_behavior_events WHERE event_type = 'launch_miniprogram'"
      ),
      pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM ml_pile_supply_snapshots'),
    ]);

    return {
      visitSessions: Number(sessRow[0]?.cnt ?? 0),
      requestTraces: Number(reqRow[0]?.cnt ?? 0),
      behaviorEvents: Number(evtRow[0]?.cnt ?? 0),
      miniprogramLaunches: Number(mpRow[0]?.cnt ?? 0),
      supplySnapshots: Number(supRow[0]?.cnt ?? 0),
    };
  }

  async flushAndStop(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flushAll();
  }
}

export const mlTelemetryService = new MlTelemetryService();
