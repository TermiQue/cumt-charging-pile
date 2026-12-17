import { config } from '../config';
import { pileRepository } from '../db/pileRepository';
import { createLogger } from '../logger';
import { PileLiveStatus, PortBarState, PortLiveDetail, PortStatusLabel } from '../types';
import { mlTelemetryService } from './mlTelemetryService';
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

/**
 * 多用户并发充电桩实时状态缓冲与合并查询服务：
 * 1. 单桩缓冲窗口（默认 5000ms）：单座充电桩在 5 秒缓冲期内的所有用户并发查询（含懒加载、心跳、手动刷新）
 *    均直接返回同一缓冲结果，绝不重复向上游发起请求；
 * 2. 在途请求合并（Singleflight）：同一时刻多用户命中缓冲过期的同一充电桩时，共享同一个在途 Promise；
 * 3. 上游并发上限与有界等待队列（AsyncSemaphore）+ 瞬时故障旧值兜底（Last-Known-Good Fallback）：
 *    避免上游抖动导致多用户雪崩阻塞或误报全离线。
 */
export class PowerliberService {
  private readonly semaphore = new AsyncSemaphore(
    config.upstream.maxConcurrency,
    config.upstream.maxQueueSize
  );
  private readonly buffer = new Map<string, PileBufferRecord>();
  private readonly inflight = new Map<string, Promise<PileLiveStatus>>();

  private totalBufferHits = 0;
  private totalInflightCoalesced = 0;
  private totalUpstreamRequests = 0;
  private totalUpstreamErrors = 0;

  getMetrics(): UpstreamServiceMetrics {
    return {
      activeUpstream: this.semaphore.active,
      queuedUpstream: this.semaphore.queued,
      bufferedPiles: this.buffer.size,
      inflightPiles: this.inflight.size,
      bufferWindowMs: config.upstream.pileBufferMs,
      totalBufferHits: this.totalBufferHits,
      totalInflightCoalesced: this.totalInflightCoalesced,
      totalUpstreamRequests: this.totalUpstreamRequests,
      totalUpstreamErrors: this.totalUpstreamErrors,
    };
  }

  /**
   * 叠加管理员人工标注的「损坏」端口覆盖层：
   * - 前端色条归为 unavailable（红色占用状态），不计入可用/将满数；
   * - 点击端口或查看详情时 statusText 显示「损坏」，不显示无效功率与时长；
   * - 内存缓冲始终保留上游原始快照，管理员在后台勾选或取消损坏后 0ms 即时生效。
   */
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

  /**
   * 零网络开销读取当前内存缓冲中所有已知充电桩状态（供管理员看板与设备台账首屏瞬时渲染）
   */
  getBufferedStatuses(): Record<string, PileLiveStatus> {
    const now = Date.now();
    const maxAge = config.upstream.staleFallbackMs * 2;
    const out: Record<string, PileLiveStatus> = {};
    for (const [suid, rec] of this.buffer.entries()) {
      if (now - rec.fetchedAt <= maxAge) {
        out[suid] = this.applyBrokenPortsOverlay(rec.status);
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
    return this.applyBrokenPortsOverlay(rec.status);
  }

  /**
   * 管理员专用全校/单校区实时设备巡检（受同一上游信号量并发保护，不阻塞普通用户查询）
   */
  async inspectAllPiles(
    suids: string[],
    force = false
  ): Promise<Record<string, PileLiveStatus>> {
    const unique = Array.from(new Set(suids)).slice(0, 200);
    if (unique.length === 0) return {};

    if (force) {
      for (const s of unique) {
        this.buffer.delete(s);
      }
    }

    const out: Record<string, PileLiveStatus> = {};
    await Promise.all(
      unique.map(async (suid) => {
        out[suid] = await this.queryOne(suid);
      })
    );
    return out;
  }

  async queryBatch(suids: string[], force = false): Promise<Record<string, PileLiveStatus>> {
    const unique = Array.from(new Set(suids)).slice(0, config.upstream.maxLazyBatchSize);
    if (unique.length === 0) return {};

    const startMs = Date.now();
    log.debug('收到多用户按需批次状态查询', {
      requested: suids.length,
      accepted: unique.length,
      force,
      activeUpstream: this.semaphore.active,
      queuedUpstream: this.semaphore.queued,
    });

    const out: Record<string, PileLiveStatus> = {};
    await Promise.all(
      unique.map(async (suid) => {
        out[suid] = await this.queryOne(suid);
      })
    );

    log.trace('批次状态查询完成', {
      count: unique.length,
      elapsedMs: Date.now() - startMs,
    });

    return out;
  }

  private async queryOne(suid: string): Promise<PileLiveStatus> {
    const now = Date.now();
    const record = this.buffer.get(suid);

    // 5 秒单桩硬缓冲窗口（或故障短冷却期内）直接 O(1) 返回缓冲结果，不占信号量、不查上游
    if (record && now < record.expiresAt) {
      this.totalBufferHits += 1;
      log.trace('命中单桩 5s 并发缓冲', { suid, ageMs: now - record.fetchedAt });
      return this.applyBrokenPortsOverlay(record.status);
    }

    // 在途请求合并（Singleflight）：并发多用户共享同一次上游查询
    const existingInflight = this.inflight.get(suid);
    if (existingInflight) {
      this.totalInflightCoalesced += 1;
      log.trace('合并多用户相同 suid 在途请求', { suid });
      return existingInflight;
    }

    const task = this.executeBufferedFetch(suid, record).finally(() => {
      this.inflight.delete(suid);
    });

    this.inflight.set(suid, task);
    return task;
  }

  private async executeBufferedFetch(
    suid: string,
    previousRecord: PileBufferRecord | undefined
  ): Promise<PileLiveStatus> {
    try {
      const freshStatus = await this.semaphore.run(() => this.fetchUpstreamStrict(suid));
      const completedAt = Date.now();
      this.pruneBufferIfNeeded(completedAt);
      this.buffer.set(suid, {
        fetchedAt: completedAt,
        expiresAt: completedAt + config.upstream.pileBufferMs,
        isFallbackError: false,
        status: freshStatus,
      });
      const overlaid = this.applyBrokenPortsOverlay(freshStatus);
      mlTelemetryService.recordPileSupplySnapshot(overlaid);
      return overlaid;
    } catch (err) {
      this.totalUpstreamErrors += 1;
      const now = Date.now();
      const isQueueFull = err instanceof SemaphoreQueueFullError;
      const msg = err instanceof Error ? err.message : String(err);

      // 若存在最近有效缓存数据，优先返回上次已知状态并设置短退避窗口，防止瞬时抖动误报离线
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
        this.buffer.set(suid, {
          fetchedAt: previousRecord.fetchedAt,
          expiresAt: now + config.upstream.errorCooldownMs,
          isFallbackError: false,
          status: previousRecord.status,
        });
        return this.applyBrokenPortsOverlay(previousRecord.status);
      }

      log.error('请求上游充电桩详情失败，返回短时降级离线态', { suid, error: msg });
      const offline = this.buildOfflineStatus(suid);
      this.buffer.set(suid, {
        fetchedAt: now,
        expiresAt: now + config.upstream.errorCooldownMs,
        isFallbackError: true,
        status: offline,
      });
      return this.applyBrokenPortsOverlay(offline);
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
    const body = new URLSearchParams({
      client_id: '1',
      app_id: 'dd',
      base_app_uid: 'dd',
      suid,
    });

    try {
      log.trace('向上游接口发起单桩查询', { suid, active: this.semaphore.active });
      const res = await fetch(config.upstream.apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Connection: 'keep-alive',
        },
        body: body.toString(),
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
