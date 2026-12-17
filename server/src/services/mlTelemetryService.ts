import { Request } from 'express';
import { Pool, RowDataPacket } from 'mysql2/promise';
import { database } from '../db/database';
import { pileRepository } from '../db/pileRepository';
import { createLogger, getLogContext } from '../logger';
import { CampusCode, PileLiveStatus } from '../types';
import { CLI_PROBE_UA_RE, extractClientIp } from '../utils/http';
import { extractBeijingTimeFeatures } from '../utils/time';
import {
  clampFiniteInt,
  classifyUserAgent,
  extractSafeRequestParams,
  hashIpAndSubnet,
  ML_DEFAULT_WEIGHTS,
  normalizeEndpointPattern,
  parseCoord,
  sanitizeIdToken,
} from './mlFeatureExtractor';
import { sumOccupiedPowerW } from './powerliberService';

const log = createLogger('MLTelemetry');

const FLUSH_INTERVAL_MS = 1500;
const MAX_QUEUE_SIZE = 3000;
const BATCH_CHUNK_SIZE = 80;

const SUPPLY_SAMPLE_INTERVAL_MS = 5 * 60 * 1000;
const SUPPLY_STATE_FLIP_MIN_MS = 60 * 1000;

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

async function flushChunkedRows<T>(
  pool: Pool,
  rows: T[],
  colCount: number,
  buildSql: (placeholders: string) => string,
  rowToParams: (row: T) => Array<string | number | null>
): Promise<void> {
  const rowPlaceholder = `(${new Array(colCount).fill('?').join(', ')})`;
  for (let i = 0; i < rows.length; i += BATCH_CHUNK_SIZE) {
    const chunk = rows.slice(i, i + BATCH_CHUNK_SIZE);
    const placeholders = chunk.map(() => rowPlaceholder).join(', ');
    const params: Array<string | number | null> = [];
    for (const row of chunk) {
      params.push(...rowToParams(row));
    }
    await pool.query(buildSql(placeholders), params);
  }
}

/**
 * 推荐排序模型数据采集引擎：
 * 内存有界队列 + 1.5s 并行微批落库 + 故障安全回队 + 优雅退出无竞态等待。
 */
class MlTelemetryService {
  private sessionMap = new Map<string, SessionUpsertRecord>();
  private requestQueue: RequestTraceRow[] = [];
  private eventQueue: BehaviorEventRow[] = [];
  private supplyQueue: SupplySnapshotRow[] = [];

  private readonly lastSupplySampleMap = new Map<
    string,
    { sampledAt: number; hadAvail: boolean }
  >();

  private flushTimer: NodeJS.Timeout | null = null;
  private activeFlushPromise: Promise<void> | null = null;

  constructor() {
    this.flushTimer = setInterval(() => {
      void this.flushAll();
    }, FLUSH_INTERVAL_MS);
    this.flushTimer.unref();
  }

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

    if (!anonId && !sessionKey && CLI_PROBE_UA_RE.test(ua)) {
      return;
    }

    const ctx = getLogContext();
    const userId = ctx?.userId ?? null;
    const rawIp = ctx?.ip || extractClientIp(req);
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
        reqId: (ctx?.reqId || '').slice(0, 40),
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

  recordClientBehaviorEvents(
    req: Request,
    userId: number | null,
    events: ClientBehaviorEventInput[],
    overrides?: { anonId?: string; sessionKey?: string }
  ): number {
    if (!database.getPool() || !Array.isArray(events) || events.length === 0) return 0;

    const ua = String(req.headers['user-agent'] || '').slice(0, 255);
    const anonId = sanitizeIdToken(req.headers['x-anon-id'] || overrides?.anonId, 40);
    const sessionKey = sanitizeIdToken(req.headers['x-session-key'] || overrides?.sessionKey, 40);
    const rawIp = getLogContext()?.ip || extractClientIp(req);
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

    const totalPowerW = Math.round(sumOccupiedPowerW(status.ports));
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
        totalPowerW,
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
    if (this.activeFlushPromise) {
      return this.activeFlushPromise;
    }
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

    const sessions = Array.from(this.sessionMap.values());
    this.sessionMap.clear();
    const reqRows = this.requestQueue.splice(0, this.requestQueue.length);
    const evtRows = this.eventQueue.splice(0, this.eventQueue.length);
    const supRows = this.supplyQueue.splice(0, this.supplyQueue.length);

    const run = async () => {
      const jobs: Array<Promise<void>> = [];

      if (sessions.length > 0) {
        jobs.push(
          flushChunkedRows(
            pool,
            sessions,
            21,
            (placeholders) => `INSERT INTO ml_visit_sessions (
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
            (s) => [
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
              s.eventDelta,
            ]
          ).catch((err) => {
            log.warn('刷写 ml_visit_sessions 异常', { err, count: sessions.length });
          })
        );
      }

      if (reqRows.length > 0) {
        jobs.push(
          flushChunkedRows(
            pool,
            reqRows,
            27,
            (placeholders) => `INSERT INTO ml_request_traces (
              req_id, session_key, anon_id, user_id, ip_hash, ip_subnet_hash,
              http_method, endpoint, status_code, duration_ms,
              campus_code, page_mode, sort_mode, trigger_type,
              has_geo, user_lat, user_lng, geo_accuracy_m,
              target_suid_count, target_suids_csv, request_params_json,
              client_env, device_type, os_family, user_agent,
              day_of_week, hour_of_day
            ) VALUES ${placeholders}`,
            (r) => [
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
              r.hourOfDay,
            ]
          ).catch((err) => {
            log.warn('刷写 ml_request_traces 异常', { err, count: reqRows.length });
          })
        );
      }

      if (evtRows.length > 0) {
        jobs.push(
          flushChunkedRows(
            pool,
            evtRows,
            25,
            (placeholders) => `INSERT INTO ml_behavior_events (
              session_key, anon_id, user_id, ip_subnet_hash,
              event_type, reward_weight, campus_code, page_mode, sort_mode,
              target_suid, group_key, list_rank, distance_m,
              pile_online, avail_ports, almost_full_ports, busy_ports, port_number,
              channel, search_keyword, dwell_ms, candidates_json,
              day_of_week, hour_of_day, minute_of_day
            ) VALUES ${placeholders}`,
            (e) => [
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
              e.minuteOfDay,
            ]
          ).catch((err) => {
            log.warn('刷写 ml_behavior_events 异常', { err, count: evtRows.length });
          })
        );
      }

      if (supRows.length > 0) {
        jobs.push(
          flushChunkedRows(
            pool,
            supRows,
            12,
            (placeholders) => `INSERT INTO ml_pile_supply_snapshots (
              pile_suid, campus_code, group_key, online, port_count,
              avail_ports, almost_full_ports, busy_ports, total_power_w,
              day_of_week, hour_of_day, minute_of_day
            ) VALUES ${placeholders}`,
            (s) => [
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
              s.minuteOfDay,
            ]
          ).catch((err) => {
            log.warn('刷写 ml_pile_supply_snapshots 异常', { err, count: supRows.length });
          })
        );
      }

      await Promise.all(jobs);
    };

    const p = run().finally(() => {
      this.activeFlushPromise = null;
    });
    this.activeFlushPromise = p;
    return p;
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

  async getDatasetCounts(skipFlush = false): Promise<MlDatasetCountsSnapshot> {
    if (!skipFlush) {
      await this.flushAll();
    }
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
    // 先等待在途刷写结束，再将残留数据全部落库，避免关闭连接池时丢数
    if (this.activeFlushPromise) {
      await this.activeFlushPromise;
    }
    await this.flushAll();
  }
}

export const mlTelemetryService = new MlTelemetryService();
