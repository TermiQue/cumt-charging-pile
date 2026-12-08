import { config } from '../config';
import { createLogger } from '../logger';
import { PileLiveStatus, PortBarState, PortLiveDetail, PortStatusLabel } from '../types';
import { AsyncSemaphore } from './semaphore';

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

/**
 * 按需触发、并发受限的充电桩实时状态查询服务。
 * 严格遵循 design.md 3.1：
 * - 无后台定时轮询：服务器无用户请求时绝不发起上游刷新
 * - 并发上限控制：通过 AsyncSemaphore 限制上游并发数
 * - 在途请求合并 + 短时按需缓存：保护上游带宽同时保证秒级响应
 */
export class PowerliberService {
  private readonly semaphore = new AsyncSemaphore(config.upstream.maxConcurrency);
  private readonly cache = new Map<string, { fetchedAt: number; status: PileLiveStatus }>();
  private readonly inflight = new Map<string, Promise<PileLiveStatus>>();

  getMetrics(): { activeUpstream: number; queuedUpstream: number; cachedItems: number } {
    return {
      activeUpstream: this.semaphore.active,
      queuedUpstream: this.semaphore.queued,
      cachedItems: this.cache.size,
    };
  }

  async queryBatch(suids: string[], force = false): Promise<Record<string, PileLiveStatus>> {
    const unique = Array.from(new Set(suids)).slice(0, config.upstream.maxLazyBatchSize);
    const startMs = Date.now();
    log.debug('收到懒加载批次状态查询', {
      requested: suids.length,
      accepted: unique.length,
      force,
      activeUpstream: this.semaphore.active,
    });

    const entries = await Promise.all(
      unique.map(async (suid) => {
        const status = await this.queryOne(suid, force);
        return [suid, status] as const;
      })
    );

    log.trace('懒加载批次查询完成', {
      count: entries.length,
      elapsedMs: Date.now() - startMs,
    });

    return Object.fromEntries(entries);
  }

  private async queryOne(suid: string, force: boolean): Promise<PileLiveStatus> {
    const now = Date.now();
    const ttl = force ? config.upstream.minManualRefreshMs : config.upstream.cacheTtlMs;
    const cached = this.cache.get(suid);
    if (cached && now - cached.fetchedAt <= ttl) {
      log.trace('命中短时按需缓存', { suid, ageMs: now - cached.fetchedAt });
      return cached.status;
    }

    const existingPromise = this.inflight.get(suid);
    if (existingPromise) {
      log.trace('合并相同 suid 的并发在途请求', { suid });
      return existingPromise;
    }

    const task = this.semaphore
      .run(() => this.fetchUpstream(suid))
      .then((status) => {
        this.cache.set(suid, { fetchedAt: Date.now(), status });
        return status;
      })
      .finally(() => {
        this.inflight.delete(suid);
      });

    this.inflight.set(suid, task);
    return task;
  }

  private async fetchUpstream(suid: string): Promise<PileLiveStatus> {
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
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error('请求上游充电桩详情失败', { suid, error: msg });
      return this.buildOfflineStatus(suid);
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

    const ports: PortLiveDetail[] = sorted.map((p, i) => {
      const portNum = (p.port_index ?? i) + 1;
      const portOnline = devOnline && Number(p.online) === 1;
      const hasFault = Boolean(p.flag_over_load || p.flag_over_current || p.flag_over_temperature);
      const powerW = p.power != null ? Math.round(Number(p.power) * 10) / 10 : null;
      const isCharging = Number(p.charge_status) === 1;
      const durationMinutes = isCharging && p.time_consumed != null ? Number(p.time_consumed) : null;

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
      } else if (isCharging) {
        const isTrickle =
          powerW !== null && powerW < 35 && ((durationMinutes !== null && durationMinutes >= 30) || powerW < 15);
        if (isTrickle) {
          barState = 'almost_full';
          statusText = '将满';
        } else {
          barState = 'unavailable';
          statusText = '充电中';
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

    const availableCount = ports.filter((p) => p.barState === 'available').length;
    const almostFullCount = ports.filter((p) => p.barState === 'almost_full').length;
    const unavailableCount = ports.length - availableCount - almostFullCount;

    return {
      suid,
      online: devOnline,
      portCount: ports.length,
      availableCount,
      almostFullCount,
      unavailableCount,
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
