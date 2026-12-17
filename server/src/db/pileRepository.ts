import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { RowDataPacket } from 'mysql2/promise';
import {
  derivePileGroupKey,
  haversineMetersPrecomputed,
  PrecomputedGeoPoint,
  toPrecomputedGeoPoint,
} from '../domain/geoGroup';
import { createLogger } from '../logger';
import {
  AdminPilePatchInput,
  AdminPileRecord,
  CampusCode,
  ChargingPileListItem,
  ChargingPileRecord,
  PileCatalogBrief,
} from '../types';
import { parseBrokenPorts } from '../utils/validation';
import { database } from './database';

const log = createLogger('PileRepo');

interface IndexedPileEntry {
  record: ChargingPileRecord;
  groupKey: string;
  alphaItem: ChargingPileListItem;
  geoPoint: PrecomputedGeoPoint;
}

interface SerializedPayload {
  body: Buffer;
  etag: string;
}

interface CampusMemorySnapshot {
  entries: IndexedPileEntry[];
  alphaList: ChargingPileListItem[];
  groupCenters: Map<string, PrecomputedGeoPoint>;
  serializedAlphaList: SerializedPayload;
}

const EMPTY_BROKEN_SET: ReadonlySet<number> = new Set<number>();

function buildSerializedPayload(data: unknown): SerializedPayload {
  const body = Buffer.from(JSON.stringify(data), 'utf-8');
  const hash = crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16);
  return {
    body,
    etag: `W/"${body.length}-${hash}"`,
  };
}

class PileRepository {
  private validSuidSet = new Set<string>();
  private suidCampusMap = new Map<string, CampusCode>();
  private suidGroupKeyMap = new Map<string, string>();
  private suidBrokenPortsMap = new Map<string, Set<number>>();
  private suidBriefMap = new Map<string, PileCatalogBrief>();
  private suidAdminMap = new Map<string, AdminPileRecord>();
  private catalogBriefs: PileCatalogBrief[] = [];
  private serializedCatalog: SerializedPayload = buildSerializedPayload({ items: [] });
  private allAdminRecords: AdminPileRecord[] = [];
  private brokenPortsVersion = 1;
  private campusSnapshots: Record<CampusCode, CampusMemorySnapshot> = {
    nh: {
      entries: [],
      alphaList: [],
      groupCenters: new Map(),
      serializedAlphaList: buildSerializedPayload({}),
    },
    wc: {
      entries: [],
      alphaList: [],
      groupCenters: new Map(),
      serializedAlphaList: buildSerializedPayload({}),
    },
  };

  private loadSeedFile(): ChargingPileRecord[] {
    const seedPath = path.resolve(__dirname, '../../data/piles_seed.json');
    const raw = fs.readFileSync(seedPath, 'utf-8');
    return JSON.parse(raw) as ChargingPileRecord[];
  }

  async init(): Promise<void> {
    const seedRecords = this.loadSeedFile();
    const pool = database.getPool();

    if (pool && database.getStorageMode() === 'mysql') {
      await this.syncSeedToMysql(seedRecords);
      await this.reloadFromStorage();
      log.info('充电桩目录已同步并构建内存索引快照', {
        activePiles: this.catalogBriefs.length,
        totalPiles: this.allAdminRecords.length,
      });
      return;
    }

    const memAll: AdminPileRecord[] = seedRecords.map((r) => ({
      ...r,
      group_key: derivePileGroupKey(r),
      broken_ports: [],
      is_active: 1,
    }));
    this.setAdminRecords(memAll);
    this.buildMemorySnapshots(seedRecords);
    log.info('充电桩种子目录已构建内存索引快照', { totalPiles: seedRecords.length });
  }

  private setAdminRecords(records: AdminPileRecord[]): void {
    this.allAdminRecords = records;
    const nextAdminMap = new Map<string, AdminPileRecord>();
    const nextBrokenMap = new Map<string, Set<number>>();
    for (const r of records) {
      nextAdminMap.set(r.suid, r);
      if (r.broken_ports.length > 0) {
        nextBrokenMap.set(r.suid, new Set(r.broken_ports));
      }
    }
    this.suidAdminMap = nextAdminMap;
    this.suidBrokenPortsMap = nextBrokenMap;
    this.brokenPortsVersion += 1;
  }

  private async reloadFromStorage(): Promise<void> {
    const pool = database.getPool();
    if (!pool || database.getStorageMode() !== 'mysql') {
      this.setAdminRecords(this.allAdminRecords);
      const activeOnly = this.allAdminRecords.filter((r) => r.is_active === 1);
      this.buildMemorySnapshots(activeOnly);
      return;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT suid, device_id, uid, campus_code, campus_name, region_name, group_key,
              display_name, backend_name, pinyin_sort_key, node_index,
              station_id, station_device_count, port_count, broken_ports,
              longitude, latitude, map_x, map_y, model_code, org_name, is_active,
              DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at_str
       FROM charging_piles
       ORDER BY campus_code ASC, pinyin_sort_key ASC`
    );

    const allLoaded: AdminPileRecord[] = rows.map((r) => {
      const portCount = Number(r.port_count) || 12;
      const base: ChargingPileRecord = {
        suid: String(r.suid),
        device_id: Number(r.device_id),
        uid: r.uid ? String(r.uid) : null,
        campus_code: r.campus_code as CampusCode,
        campus_name: String(r.campus_name),
        region_name: String(r.region_name),
        display_name: String(r.display_name),
        backend_name: String(r.backend_name),
        pinyin_sort_key: String(r.pinyin_sort_key),
        node_index: Number(r.node_index),
        station_id: r.station_id != null ? Number(r.station_id) : null,
        station_device_count: Number(r.station_device_count),
        port_count: portCount,
        longitude: Number(r.longitude),
        latitude: Number(r.latitude),
        map_x: Number(r.map_x),
        map_y: Number(r.map_y),
        model_code: String(r.model_code),
        org_name: String(r.org_name),
      };
      return {
        ...base,
        group_key: String(r.group_key || derivePileGroupKey(base)),
        broken_ports: parseBrokenPorts(r.broken_ports, portCount),
        is_active: Number(r.is_active ?? 1) ? 1 : 0,
        updated_at: r.updated_at_str ? String(r.updated_at_str) : undefined,
      };
    });

    this.setAdminRecords(allLoaded);
    const activeLoaded = allLoaded.filter((r) => r.is_active === 1);
    this.buildMemorySnapshots(activeLoaded);
  }

  private async syncSeedToMysql(seedRecords: ChargingPileRecord[]): Promise<void> {
    const pool = database.getPool();
    if (!pool || seedRecords.length === 0) return;

    // 仅补充缺失种子桩并修复空 group_key，绝不覆盖管理员在后台修改过的名称、坐标或停用状态
    const sql = `
      INSERT INTO charging_piles (
        suid, device_id, uid, campus_code, campus_name, region_name, group_key,
        display_name, backend_name, pinyin_sort_key, node_index,
        station_id, station_device_count, port_count,
        longitude, latitude, map_x, map_y, model_code, org_name, is_active
      ) VALUES ?
      ON DUPLICATE KEY UPDATE
        group_key = IF(group_key = '', VALUES(group_key), group_key);
    `;

    const values = seedRecords.map((r) => [
      r.suid,
      r.device_id,
      r.uid,
      r.campus_code,
      r.campus_name,
      r.region_name,
      derivePileGroupKey(r),
      r.display_name,
      r.backend_name,
      r.pinyin_sort_key,
      r.node_index,
      r.station_id,
      r.station_device_count,
      r.port_count,
      r.longitude,
      r.latitude,
      r.map_x,
      r.map_y,
      r.model_code,
      r.org_name,
      1,
    ]);

    await pool.query(sql, [values]);
  }

  private buildMemorySnapshots(records: ChargingPileRecord[]): void {
    const nextValid = new Set<string>();
    const nextCampusMap = new Map<string, CampusCode>();
    const nextGroupKeyMap = new Map<string, string>();
    const nextBriefMap = new Map<string, PileCatalogBrief>();
    const nextBriefs: PileCatalogBrief[] = [];

    const byCampus: Record<CampusCode, ChargingPileRecord[]> = { nh: [], wc: [] };
    for (const r of records) {
      const groupKey = derivePileGroupKey(r);
      nextValid.add(r.suid);
      nextCampusMap.set(r.suid, r.campus_code);
      nextGroupKeyMap.set(r.suid, groupKey);
      const brief: PileCatalogBrief = {
        suid: r.suid,
        name: r.display_name,
        campusCode: r.campus_code,
      };
      nextBriefMap.set(r.suid, brief);
      nextBriefs.push(brief);
      byCampus[r.campus_code].push(r);
    }

    const buildForCampus = (campus: CampusCode): CampusMemorySnapshot => {
      const sorted = byCampus[campus]
        .slice()
        .sort((a, b) => a.pinyin_sort_key.localeCompare(b.pinyin_sort_key));

      const groupAccum = new Map<string, { sumLat: number; sumLng: number; count: number }>();
      const entries: IndexedPileEntry[] = sorted.map((r, idx) => {
        const groupKey = nextGroupKeyMap.get(r.suid) ?? derivePileGroupKey(r);
        const acc = groupAccum.get(groupKey);
        if (acc) {
          acc.sumLat += r.latitude;
          acc.sumLng += r.longitude;
          acc.count += 1;
        } else {
          groupAccum.set(groupKey, { sumLat: r.latitude, sumLng: r.longitude, count: 1 });
        }

        const alphaItem: ChargingPileListItem = {
          suid: r.suid,
          deviceId: r.device_id,
          campusCode: r.campus_code,
          campusName: r.campus_name,
          regionName: r.region_name,
          name: r.display_name,
          backendName: r.backend_name,
          portCount: r.port_count,
          longitude: r.longitude,
          latitude: r.latitude,
          mapX: r.map_x,
          mapY: r.map_y,
          alphaRank: idx,
          distanceMeters: null,
        };

        return {
          record: r,
          groupKey,
          alphaItem,
          geoPoint: toPrecomputedGeoPoint(r.latitude, r.longitude),
        };
      });

      const groupCenters = new Map<string, PrecomputedGeoPoint>();
      groupAccum.forEach((acc, gk) => {
        groupCenters.set(
          gk,
          toPrecomputedGeoPoint(acc.sumLat / acc.count, acc.sumLng / acc.count)
        );
      });

      const alphaList = entries.map((e) => e.alphaItem);
      const serializedAlphaList = buildSerializedPayload({
        campus,
        recommendedCampus: 'nh',
        sortBy: 'alphabetical',
        count: alphaList.length,
        piles: alphaList,
      });

      return {
        entries,
        alphaList,
        groupCenters,
        serializedAlphaList,
      };
    };

    this.validSuidSet = nextValid;
    this.suidCampusMap = nextCampusMap;
    this.suidGroupKeyMap = nextGroupKeyMap;
    this.suidBriefMap = nextBriefMap;
    this.catalogBriefs = nextBriefs;
    this.serializedCatalog = buildSerializedPayload({ items: nextBriefs });
    this.campusSnapshots = {
      nh: buildForCampus('nh'),
      wc: buildForCampus('wc'),
    };
  }

  isValidSuid(suid: string): boolean {
    return this.validSuidSet.has(suid);
  }

  getCampusBySuid(suid: string): CampusCode | null {
    return this.suidCampusMap.get(suid) ?? null;
  }

  getBriefBySuid(suid: string): PileCatalogBrief | null {
    return this.suidBriefMap.get(suid) ?? null;
  }

  getGroupKeyBySuid(suid: string): string {
    return this.suidGroupKeyMap.get(suid) ?? '';
  }

  getBrokenPortsSet(suid: string): ReadonlySet<number> {
    return this.suidBrokenPortsMap.get(suid) ?? EMPTY_BROKEN_SET;
  }

  getBrokenPortsVersion(): number {
    return this.brokenPortsVersion;
  }

  getCatalogBriefs(): PileCatalogBrief[] {
    return this.catalogBriefs;
  }

  getSerializedCatalog(): SerializedPayload {
    return this.serializedCatalog;
  }

  getSerializedAlphaList(campus: CampusCode): SerializedPayload {
    return this.campusSnapshots[campus].serializedAlphaList;
  }

  listAllPilesForAdmin(): AdminPileRecord[] {
    return this.allAdminRecords.slice();
  }

  findAdminPileBySuid(suid: string): AdminPileRecord | null {
    return this.suidAdminMap.get(suid) ?? null;
  }

  async updatePileFromAdmin(
    suid: string,
    patch: AdminPilePatchInput
  ): Promise<AdminPileRecord | null> {
    const existing = this.findAdminPileBySuid(suid);
    if (!existing) return null;

    const nextDisplayName =
      typeof patch.displayName === 'string' && patch.displayName.trim()
        ? patch.displayName.trim().slice(0, 64)
        : existing.display_name;
    const nextRegionName =
      typeof patch.regionName === 'string' && patch.regionName.trim()
        ? patch.regionName.trim().slice(0, 32)
        : existing.region_name;
    const nextCampusCode: CampusCode =
      patch.campusCode === 'nh' || patch.campusCode === 'wc'
        ? patch.campusCode
        : existing.campus_code;
    const nextCampusName = nextCampusCode === 'wc' ? '文昌校区' : '南湖校区';
    const nextLongitude =
      typeof patch.longitude === 'number' &&
      Number.isFinite(patch.longitude) &&
      Math.abs(patch.longitude) <= 180
        ? Math.round(patch.longitude * 1e6) / 1e6
        : existing.longitude;
    const nextLatitude =
      typeof patch.latitude === 'number' &&
      Number.isFinite(patch.latitude) &&
      Math.abs(patch.latitude) <= 90
        ? Math.round(patch.latitude * 1e6) / 1e6
        : existing.latitude;
    const nextMapX =
      typeof patch.mapX === 'number' && Number.isFinite(patch.mapX)
        ? Math.round(patch.mapX * 10) / 10
        : existing.map_x;
    const nextMapY =
      typeof patch.mapY === 'number' && Number.isFinite(patch.mapY)
        ? Math.round(patch.mapY * 10) / 10
        : existing.map_y;
    const nextIsActive =
      typeof patch.isActive === 'boolean' ? (patch.isActive ? 1 : 0) : existing.is_active;
    const nextBrokenPorts =
      patch.brokenPorts !== undefined
        ? parseBrokenPorts(patch.brokenPorts, existing.port_count || 12)
        : existing.broken_ports;

    const nextGroupKey = derivePileGroupKey({
      campus_code: nextCampusCode,
      display_name: nextDisplayName,
    });
    const updatedRecord: AdminPileRecord = {
      ...existing,
      campus_code: nextCampusCode,
      campus_name: nextCampusName,
      region_name: nextRegionName,
      display_name: nextDisplayName,
      longitude: nextLongitude,
      latitude: nextLatitude,
      map_x: nextMapX,
      map_y: nextMapY,
      broken_ports: nextBrokenPorts,
      is_active: nextIsActive,
      group_key: nextGroupKey,
    };
    const brokenCsv = updatedRecord.broken_ports.join(',');

    const pool = database.getPool();
    if (pool && database.getStorageMode() === 'mysql') {
      await pool.query(
        `UPDATE charging_piles
         SET campus_code = ?, campus_name = ?, region_name = ?, group_key = ?,
             display_name = ?, broken_ports = ?, longitude = ?, latitude = ?, map_x = ?, map_y = ?, is_active = ?
         WHERE suid = ?`,
        [
          updatedRecord.campus_code,
          updatedRecord.campus_name,
          updatedRecord.region_name,
          updatedRecord.group_key,
          updatedRecord.display_name,
          brokenCsv,
          updatedRecord.longitude,
          updatedRecord.latitude,
          updatedRecord.map_x,
          updatedRecord.map_y,
          updatedRecord.is_active,
          suid,
        ]
      );
      await this.reloadFromStorage();
      return this.findAdminPileBySuid(suid);
    }

    const idx = this.allAdminRecords.findIndex((r) => r.suid === suid);
    if (idx !== -1) {
      this.allAdminRecords[idx] = updatedRecord;
    }
    await this.reloadFromStorage();
    return updatedRecord;
  }

  /**
   * 零数据库往返的内存快照读取与预计算弧度高速距离排序（单次耗时 < 0.03ms）
   */
  listPiles(campus: CampusCode, userLat?: number, userLng?: number): ChargingPileListItem[] {
    const snap = this.campusSnapshots[campus];
    const hasGeo =
      typeof userLat === 'number' &&
      typeof userLng === 'number' &&
      Number.isFinite(userLat) &&
      Number.isFinite(userLng);

    if (!hasGeo) {
      return snap.alphaList;
    }

    const userPt = toPrecomputedGeoPoint(userLat!, userLng!);
    const groupCenterDistanceMap = new Map<string, number>();
    snap.groupCenters.forEach((centerPt, gk) => {
      groupCenterDistanceMap.set(gk, haversineMetersPrecomputed(userPt, centerPt));
    });

    const enriched = snap.entries.map(({ record, groupKey, alphaItem, geoPoint }) => {
      const exactDist = haversineMetersPrecomputed(userPt, geoPoint);
      return {
        item: {
          ...alphaItem,
          distanceMeters: Math.round(exactDist),
        },
        groupKey,
        groupCenterDist: groupCenterDistanceMap.get(groupKey) ?? exactDist,
        exactDist,
        pinyinKey: record.pinyin_sort_key,
      };
    });

    enriched.sort((a, b) => {
      if (a.groupKey !== b.groupKey) {
        const diff = a.groupCenterDist - b.groupCenterDist;
        if (diff !== 0) return diff;
        return a.groupKey.localeCompare(b.groupKey);
      }
      const singleDiff = a.exactDist - b.exactDist;
      if (singleDiff !== 0) return singleDiff;
      return a.pinyinKey.localeCompare(b.pinyinKey);
    });

    return enriched.map((e) => e.item);
  }
}

export const pileRepository = new PileRepository();
