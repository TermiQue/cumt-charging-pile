import { config } from '../config';
import { pileRepository } from '../db/pileRepository';
import { createLogger } from '../logger';
import { PileLiveStatus, PortBarState, PortLiveDetail, PortStatusLabel } from '../types';
import { AsyncSemaphore, SemaphoreQueueFullError } from './semaphore';

const log = createLogger('Powerliber');

interface RawPort {
  port_index?: number;
  online?: number;
  charge_status?: number;
  power?: number;
  time_consumed?: number;
  last_active_time?: number;
  flag_over_load?: number;
  flag_over_current?: number;
  flag_over_temperature?: number;
}

interface RawDeviceResponse {
  code?: number;
  data?: {
    device?: {
      online_status?: number;
      port_count?: number;
      last_active_time?: number;
      port_list?: string | RawPort[];
    };
  };
}

interface PileBufferRecord {
  fetchedAt: number;
  expiresAt: number;
  isFallbackError: boolean;
  status: PileLiveStatus;
  overlayVersion: number;
  overlaidStatus: PileLiveStatus;
}

export interface UpstreamServiceMetrics {
  activeUpstream: number;
  queuedUpstream: number;
  bufferedPiles: number;
  inflightPiles: number;
  bufferWindowMs: number;
  totalBufferHits: number;
  totalInflightCoalesced: number;
  totalUpstreamRequests: number;
  totalUpstreamErrors: number;
}

export function sumOccupiedPowerW(ports: PortLiveDetail[]): number {
  let total = 0;
  for (const p of ports) {
    if (p.powerW !== null && p.powerW > 0 && p.barState !== 'available') {
      total += p.powerW;
    }
  }
  return total;
}

export function computeUpstreamSavedPct(metrics: {
  totalBufferHits: number;
  totalInflightCoalesced: number;
  totalUpstreamRequests: number;
}): { totalQueries: number; savedPct: number } {
  const totalQueries =
    metrics.totalBufferHits + metrics.totalInflightCoalesced + metrics.totalUpstreamRequests;
  const savedQueries = metrics.totalBufferHits + metrics.totalInflightCoalesced;
  const savedPct = totalQueries > 0 ? Math.round((savedQueries / totalQueries) * 1000) / 10 : 0;
  return { totalQueries, savedPct };
}

/**
 * 多用户并发充电桩实时状态缓冲与合并查询服务：
 * 1. 单桩 5 秒硬缓冲 + 损坏口版本缓存（O(1) 零分配命中）；
 * 2. Singleflight 在途请求合并；
 * 3. 前台用户与后台巡检隔离双信号量（杜绝后台全校巡检饿死前台查询）；
 * 4. 强制巡检保留 previousRecord 以维持 Last-Known-Good 故障兜底能力。
 */
class PowerliberService {
  private readonly userSemaphore = new AsyncSemaphore(
    config.upstream.maxConcurrency,
    config.upstream.maxQueueSize
  );
  private readonly adminSemaphore = new AsyncSemaphore(
    config.upstream.adminMaxConcurrency,
    config.upstream.maxQueueSize
  );
  private readonly buffer = new Map<string, PileBufferRecord>();
  private readonly inflight = new Map<string, Promise<PileLiveStatus>>();
  private freshStatusListener: ((status: PileLiveStatus) => void) | null = null;

  private totalBufferHits = 0;
  private totalInflightCoalesced = 0;
  private totalUpstreamRequests = 0;
  private totalUpstreamErrors = 0;

  setOnFreshStatusListener(listener: (status: PileLiveStatus) => void): void {
    this.freshStatusListener = listener;
  }

  getMetrics(): UpstreamServiceMetrics {
    return {
      activeUpstream: this.userSemaphore.active + this.adminSemaphore.active,
      queuedUpstream: this.userSemaphore.queued + this.adminSemaphore.queued,
      bufferedPiles: this.buffer.size,
      inflightPiles: this.inflight.size,
      bufferWindowMs: config.upstream.pileBufferMs,
      totalBufferHits: this.totalBufferHits,
      totalInflightCoalesced: this.totalInflightCoalesced,
      totalUpstreamRequests: this.totalUpstreamRequests,
      totalUpstreamErrors: this.totalUpstreamErrors,
    };
  }

  private applyBrokenPortsOverlay(rawStatus: PileLiveStatus): PileLiveStatus {
    const brokenSet = pileRepository.getBrokenPortsSet(rawStatus.suid);
    if (brokenSet.size === 0) {
      return rawStatus;
    }

    let availableCount = 0;
    let almostFullCount = 0;

    const ports: PortLiveDetail[] = rawStatus.ports.map((p) => {
      if (brokenSet.has(p.port)) {
        return {
          ...p,
          barState: 'unavailable',
          statusText: '损坏',
          powerW: null,
          durationMinutes: null,
        };
      }
      if (p.barState === 'available') {
        availableCount += 1;
      } else if (p.barState === 'almost_full') {
        almostFullCount += 1;
      }
      return p;
    });

    return {
      ...rawStatus,
      availableCount,
      almostFullCount,
      unavailableCount: ports.length - availableCount - almostFullCount,
      ports,
    };
  }

  private getOverlaidFromRecord(record: PileBufferRecord): PileLiveStatus {
    const currentVer = pileRepository.getBrokenPortsVersion();
    if (record.overlayVersion !== currentVer) {
      record.overlaidStatus = this.applyBrokenPortsOverlay(record.status);
      record.overlayVersion = currentVer;
    }
    return record.overlaidStatus;
  }

  private storeBufferRecord(
    suid: string,
    fetchedAt: number,
    expiresAt: number,
    isFallbackError: boolean,
    rawStatus: PileLiveStatus
  ): PileLiveStatus {
    const ver = pileRepository.getBrokenPortsVersion();
    const overlaid = this.applyBrokenPortsOverlay(rawStatus);
    this.buffer.set(suid, {
      fetchedAt,
      expiresAt,
      isFallbackError,
      status: rawStatus,
      overlayVersion: ver,
      overlaidStatus: overlaid,
    });
    return overlaid;
  }

  getBufferedStatuses(): Record<string, PileLiveStatus> {
    const now = Date.now();
    const maxAge = config.upstream.staleFallbackMs * 2;
    const out: Record<string, PileLiveStatus> = {};
    for (const [suid, rec] of this.buffer.entries()) {
      if (now - rec.fetchedAt <= maxAge) {
        out[suid] = this.getOverlaidFromRecord(rec);
      }
    }
    return out;
  }

  getBufferedStatusForPile(suid: string): PileLiveStatus | null {
    const rec = this.buffer.get(suid);
    if (!rec) return null;
    if (Date.now() - rec.fetchedAt > config.upstream.staleFallbackMs * 2) {
      return null;
    }
    return this.getOverlaidFromRecord(rec);
  }

  /**
   * 管理员专用全校/单校区实时设备巡检：
   * 使用独立后台信号量（不阻塞前台用户），且 force=true 时保留旧快照以维持异常回退保护。
   */
  async inspectAllPiles(
    suids: string[],
    force = false
  ): Promise<Record<string, PileLiveStatus>> {
    const unique = Array.from(new Set(suids)).slice(0, 200);
    if (unique.length === 0) return {};

    const out: Record<string, PileLiveStatus> = {};
    await Promise.all(
      unique.map(async (suid) => {
        out[suid] = await this.queryOne(suid, this.adminSemaphore, force);
      })
    );
    return out;
  }

  async queryBatch(suids: string[]): Promise<Record<string, PileLiveStatus>> {
    const unique = Array.from(new Set(suids)).slice(0, config.upstream.maxLazyBatchSize);
    if (unique.length === 0) return {};

    const startMs = Date.now();
    log.debug('收到多用户按需批次状态查询', {
      requested: suids.length,
      accepted: unique.length,
      activeUpstream: this.userSemaphore.active,
      queuedUpstream: this.userSemaphore.queued,
    });

    const out: Record<string, PileLiveStatus> = {};
    await Promise.all(
      unique.map(async (suid) => {
        out[suid] = await this.queryOne(suid, this.userSemaphore, false);
      })
    );

    log.trace('批次状态查询完成', {
      count: unique.length,
      elapsedMs: Date.now() - startMs,
    });

    return out;
  }

  private async queryOne(
    suid: string,
    semaphore: AsyncSemaphore,
    bypassBuffer: boolean
  ): Promise<PileLiveStatus> {
    const now = Date.now();
    const record = this.buffer.get(suid);

    // 5 秒单桩硬缓冲窗口（或故障短冷却期内）直接 O(1) 返回缓存叠加结果
    if (!bypassBuffer && record && now < record.expiresAt) {
      this.totalBufferHits += 1;
      log.trace('命中单桩 5s 并发缓冲', { suid, ageMs: now - record.fetchedAt });
      return this.getOverlaidFromRecord(record);
    }

    const existingInflight = this.inflight.get(suid);
    if (existingInflight) {
      this.totalInflightCoalesced += 1;
      log.trace('合并多用户相同 suid 在途请求', { suid });
      return existingInflight;
    }

    const task = this.executeBufferedFetch(suid, record, semaphore).finally(() => {
      this.inflight.delete(suid);
    });

    this.inflight.set(suid, task);
    return task;
  }

  private async executeBufferedFetch(
    suid: string,
    previousRecord: PileBufferRecord | undefined,
    semaphore: AsyncSemaphore
  ): Promise<PileLiveStatus> {
    try {
      const freshStatus = await semaphore.run(() => this.fetchUpstreamStrict(suid));
      const completedAt = Date.now();
      this.pruneBufferIfNeeded(completedAt);
      const overlaid = this.storeBufferRecord(
        suid,
        completedAt,
        completedAt + config.upstream.pileBufferMs,
        false,
        freshStatus
      );
      this.freshStatusListener?.(overlaid);
      return overlaid;
    } catch (err) {
      this.totalUpstreamErrors += 1;
      const now = Date.now();
      const isQueueFull = err instanceof SemaphoreQueueFullError;
      const msg = err instanceof Error ? err.message : String(err);

      if (
        previousRecord &&
        !previousRecord.isFallbackError &&
        now - previousRecord.fetchedAt <= config.upstream.staleFallbackMs
      ) {
        log.warn('上游查询异常或拥塞，回退最近有效状态', {
          suid,
          queueFull: isQueueFull,
          error: msg,
        });
        return this.storeBufferRecord(
          suid,
          previousRecord.fetchedAt,
          now + config.upstream.errorCooldownMs,
          false,
          previousRecord.status
        );
      }

      log.error('请求上游充电桩详情失败，返回短时降级离线态', { suid, error: msg });
      const offline = this.buildOfflineStatus(suid);
      return this.storeBufferRecord(
        suid,
        now,
        now + config.upstream.errorCooldownMs,
        true,
        offline
      );
    }
  }

  private pruneBufferIfNeeded(now: number): void {
    if (this.buffer.size <= 160) return;
    const maxAge = config.upstream.staleFallbackMs * 2;
    for (const [k, rec] of this.buffer.entries()) {
      if (now - rec.fetchedAt > maxAge) {
        this.buffer.delete(k);
      }
    }
  }

  private async fetchUpstreamStrict(suid: string): Promise<PileLiveStatus> {
    this.totalUpstreamRequests += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.upstream.timeoutMs);
    const body = `client_id=1&app_id=dd&base_app_uid=dd&suid=${encodeURIComponent(suid)}`;

    try {
      log.trace('向上游接口发起单桩查询', { suid, active: this.userSemaphore.active });
      const res = await fetch(config.upstream.apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body,
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const payload = (await res.json()) as RawDeviceResponse;
      if (payload.code !== 0 || !payload.data?.device) {
        log.warn('上游接口返回非成功业务码', { suid, code: payload.code });
        return this.buildOfflineStatus(suid);
      }

      return this.normalizeDevice(suid, payload.data.device);
    } finally {
      clearTimeout(timer);
    }
  }

  private normalizeDevice(
    suid: string,
    dev: NonNullable<NonNullable<RawDeviceResponse['data']>['device']>
  ): PileLiveStatus {
    let rawPorts: RawPort[] = [];
    if (typeof dev.port_list === 'string') {
      try {
        rawPorts = JSON.parse(dev.port_list) as RawPort[];
      } catch {
        rawPorts = [];
      }
    } else if (Array.isArray(dev.port_list)) {
      rawPorts = dev.port_list;
    }

    const devOnline = Number(dev.online_status) === 1;
    const sorted = rawPorts.slice().sort((a, b) => (a.port_index ?? 0) - (b.port_index ?? 0));

    let availableCount = 0;
    let almostFullCount = 0;

    const ports: PortLiveDetail[] = sorted.map((p, i) => {
      const portNum = (p.port_index ?? i) + 1;
      const portOnline = devOnline && Number(p.online) === 1;
      const hasFault = Boolean(
        p.flag_over_load || p.flag_over_current || p.flag_over_temperature
      );
      const powerW = p.power != null ? Math.round(Number(p.power) * 10) / 10 : null;
      const isCharging = Number(p.charge_status) === 1;
      const durationMinutes =
        isCharging && p.time_consumed != null ? Number(p.time_consumed) : null;

      let barState: PortBarState = 'unavailable';
      let statusText: PortStatusLabel = '离线';

      if (!portOnline) {
        barState = 'unavailable';
        statusText = '离线';
      } else if (hasFault) {
        barState = 'unavailable';
        statusText = '故障';
      } else if (Number(p.charge_status) === 0) {
        barState = 'available';
        statusText = '可用';
        availableCount += 1;
      } else if (isCharging) {
        const isTrickle =
          powerW !== null &&
          powerW < 35 &&
          ((durationMinutes !== null && durationMinutes >= 30) || powerW < 15);
        if (isTrickle) {
          barState = 'almost_full';
          statusText = '将满';
          almostFullCount += 1;
        } else {
          barState = 'unavailable';
          statusText = '占用';
        }
      }

      return {
        port: portNum,
        barState,
        statusText,
        powerW,
        durationMinutes,
        lastReportedAt: p.last_active_time ?? dev.last_active_time ?? null,
      };
    });

    if (ports.length === 0) {
      return this.buildOfflineStatus(suid, dev.port_count || 12);
    }

    return {
      suid,
      online: devOnline,
      portCount: ports.length,
      availableCount,
      almostFullCount,
      unavailableCount: ports.length - availableCount - almostFullCount,
      ports,
      updatedAt: Date.now(),
    };
  }

  private buildOfflineStatus(suid: string, portCount = 12): PileLiveStatus {
    const ports: PortLiveDetail[] = Array.from({ length: portCount }, (_, idx) => ({
      port: idx + 1,
      barState: 'unavailable',
      statusText: '离线',
      powerW: null,
      durationMinutes: null,
      lastReportedAt: null,
    }));
    return {
      suid,
      online: false,
      portCount,
      availableCount: 0,
      almostFullCount: 0,
      unavailableCount: portCount,
      ports,
      updatedAt: Date.now(),
    };
  }
}

export const powerliberService = new PowerliberService();
