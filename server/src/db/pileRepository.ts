import fs from 'fs';
import path from 'path';
import mysql, { Pool, RowDataPacket } from 'mysql2/promise';
import { config } from '../config';
import { createLogger } from '../logger';
import { CampusCode, ChargingPileListItem, ChargingPileRecord } from '../types';

const log = createLogger('Database');

const CAMPUS_CENTERS: Record<CampusCode, { lat: number; lng: number }> = {
  nh: { lat: 34.2152, lng: 117.1392 },
  wc: { lat: 34.2206, lng: 117.1945 },
};

export function haversineMetersExact(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  return Math.round(haversineMetersExact(lat1, lng1, lat2, lng2));
}

/**
 * 提取同一物理站点/组团的聚合键（例如“兰3北（西/中西/中东/东）”同属“nh:兰3北”），
 * 用于按组团中心排序以避免同组充电桩之间穿插其他组充电桩。
 */
export function derivePileGroupKey(record: Pick<ChargingPileRecord, 'campus_code' | 'display_name'>): string {
  let base = record.display_name.replace(/（[^）]+）$/, '').trim();
  if (base.startsWith('机电学院')) {
    base = '机电学院';
  } else if (base.startsWith('学15')) {
    base = '学15';
  }
  return `${record.campus_code}:${base}`;
}

export function detectNearestCampus(lat: number, lng: number): CampusCode {
  const distNh = haversineMeters(lat, lng, CAMPUS_CENTERS.nh.lat, CAMPUS_CENTERS.nh.lng);
  const distWc = haversineMeters(lat, lng, CAMPUS_CENTERS.wc.lat, CAMPUS_CENTERS.wc.lng);
  return distWc < distNh ? 'wc' : 'nh';
}

export class PileRepository {
  private pool: Pool | null = null;
  private storageMode: 'mysql' | 'seed_fallback' = 'seed_fallback';
  private seedRecords: ChargingPileRecord[] = [];
  private validSuidSet: Set<string> = new Set();
  private suidCampusMap: Map<string, CampusCode> = new Map();

  private loadSeedFile(): ChargingPileRecord[] {
    const seedPath = path.resolve(__dirname, '../../data/piles_seed.json');
    const raw = fs.readFileSync(seedPath, 'utf-8');
    return JSON.parse(raw) as ChargingPileRecord[];
  }

  private readSchemaSql(): string {
    const candidates = [
      path.resolve(__dirname, 'schema.sql'),
      path.resolve(__dirname, '../../src/db/schema.sql'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        return fs.readFileSync(p, 'utf-8');
      }
    }
    throw new Error('schema.sql not found');
  }

  async init(): Promise<void> {
    this.seedRecords = this.loadSeedFile();
    this.validSuidSet = new Set(this.seedRecords.map((r) => r.suid));
    this.suidCampusMap = new Map(this.seedRecords.map((r) => [r.suid, r.campus_code]));

    try {
      const bootstrapConn = await mysql.createConnection({
        host: config.db.host,
        port: config.db.port,
        user: config.db.user,
        password: config.db.password,
        connectTimeout: 4000,
        allowPublicKeyRetrieval: true,
      });
      await bootstrapConn.query(
        `CREATE DATABASE IF NOT EXISTS \`${config.db.database}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
      );
      await bootstrapConn.end();

      this.pool = mysql.createPool({
        host: config.db.host,
        port: config.db.port,
        user: config.db.user,
        password: config.db.password,
        database: config.db.database,
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        multipleStatements: true,
        allowPublicKeyRetrieval: true,
      });

      const ddl = this.readSchemaSql();
      await this.pool.query(ddl);
      const [defaultPageCols] = await this.pool.query<RowDataPacket[]>(
        "SHOW COLUMNS FROM users LIKE 'default_page'"
      );
      if (defaultPageCols.length === 0) {
        await this.pool.query(
          "ALTER TABLE users ADD COLUMN default_page ENUM('home', 'map') NOT NULL DEFAULT 'home' AFTER status"
        );
      }
      await this.seedIntoMysql();
      this.storageMode = 'mysql';
      log.info('MySQL 数据库初始化与充电桩种子同步完成', {
        database: config.db.database,
        pileCount: this.seedRecords.length,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (config.db.allowSeedFallback) {
        this.pool = null;
        this.storageMode = 'seed_fallback';
        log.warn('MySQL 暂不可达，已启用本地校准种子库内存降级模式', { error: msg });
      } else {
        log.fatal('生产模式下 MySQL 数据库初始化失败，进程终止', { error: msg });
        throw err;
      }
    }
  }

  private async seedIntoMysql(): Promise<void> {
    if (!this.pool || this.seedRecords.length === 0) return;
    const sql = `
      INSERT INTO charging_piles (
        suid, device_id, uid, campus_code, campus_name, region_name,
        display_name, backend_name, pinyin_sort_key, node_index,
        station_id, station_device_count, port_count,
        longitude, latitude, map_x, map_y, model_code, org_name, is_active
      ) VALUES ?
      ON DUPLICATE KEY UPDATE
        device_id = VALUES(device_id),
        uid = VALUES(uid),
        campus_code = VALUES(campus_code),
        campus_name = VALUES(campus_name),
        region_name = VALUES(region_name),
        display_name = VALUES(display_name),
        backend_name = VALUES(backend_name),
        pinyin_sort_key = VALUES(pinyin_sort_key),
        node_index = VALUES(node_index),
        station_id = VALUES(station_id),
        station_device_count = VALUES(station_device_count),
        port_count = VALUES(port_count),
        longitude = VALUES(longitude),
        latitude = VALUES(latitude),
        map_x = VALUES(map_x),
        map_y = VALUES(map_y),
        model_code = VALUES(model_code),
        org_name = VALUES(org_name),
        is_active = 1;
    `;
    const values = this.seedRecords.map((r) => [
      r.suid,
      r.device_id,
      r.uid,
      r.campus_code,
      r.campus_name,
      r.region_name,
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
    await this.pool.query(sql, [values]);

    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT suid, campus_code FROM charging_piles WHERE is_active = 1'
    );
    this.validSuidSet = new Set(rows.map((row) => String(row.suid)));
    this.suidCampusMap = new Map(
      rows.map((row) => [String(row.suid), String(row.campus_code) as CampusCode])
    );
  }

  getPool(): Pool | null {
    return this.pool;
  }

  getCampusBySuid(suid: string): CampusCode | null {
    return this.suidCampusMap.get(suid) ?? null;
  }

  getStorageMode(): 'mysql' | 'seed_fallback' {
    return this.storageMode;
  }

  isValidSuid(suid: string): boolean {
    return this.validSuidSet.has(suid);
  }

  async listPiles(campus: CampusCode, userLat?: number, userLng?: number): Promise<ChargingPileListItem[]> {
    let records: ChargingPileRecord[];
    if (this.pool && this.storageMode === 'mysql') {
      log.trace('从 MySQL 读取校区充电桩列表', { campus });
      const [rows] = await this.pool.query<RowDataPacket[]>(
        `SELECT suid, device_id, uid, campus_code, campus_name, region_name,
                display_name, backend_name, pinyin_sort_key, node_index,
                station_id, station_device_count, port_count,
                longitude, latitude, map_x, map_y, model_code, org_name
         FROM charging_piles
         WHERE campus_code = ? AND is_active = 1
         ORDER BY pinyin_sort_key ASC`,
        [campus]
      );
      records = rows.map((r) => ({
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
        port_count: Number(r.port_count),
        longitude: Number(r.longitude),
        latitude: Number(r.latitude),
        map_x: Number(r.map_x),
        map_y: Number(r.map_y),
        model_code: String(r.model_code),
        org_name: String(r.org_name),
      }));
    } else {
      records = this.seedRecords
        .filter((r) => r.campus_code === campus)
        .slice()
        .sort((a, b) => a.pinyin_sort_key.localeCompare(b.pinyin_sort_key));
    }

    const hasGeo =
      typeof userLat === 'number' &&
      typeof userLng === 'number' &&
      Number.isFinite(userLat) &&
      Number.isFinite(userLng);

    if (!hasGeo) {
      return records.map((r, idx) => ({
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
      }));
    }

    // 计算每一组充电桩的几何中心及该组中心到用户的距离
    const groupAccum = new Map<string, { sumLat: number; sumLng: number; count: number }>();
    for (const r of records) {
      const gk = derivePileGroupKey(r);
      const acc = groupAccum.get(gk);
      if (acc) {
        acc.sumLat += r.latitude;
        acc.sumLng += r.longitude;
        acc.count += 1;
      } else {
        groupAccum.set(gk, { sumLat: r.latitude, sumLng: r.longitude, count: 1 });
      }
    }

    const groupCenterDistanceMap = new Map<string, number>();
    for (const [gk, acc] of groupAccum.entries()) {
      const centerLat = acc.sumLat / acc.count;
      const centerLng = acc.sumLng / acc.count;
      groupCenterDistanceMap.set(gk, haversineMetersExact(userLat!, userLng!, centerLat, centerLng));
    }

    const enriched = records.map((r, idx) => {
      const groupKey = derivePileGroupKey(r);
      const exactDist = haversineMetersExact(userLat!, userLng!, r.latitude, r.longitude);
      const item: ChargingPileListItem = {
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
        distanceMeters: Math.round(exactDist),
      };
      return {
        item,
        groupKey,
        groupCenterDist: groupCenterDistanceMap.get(groupKey) ?? exactDist,
        exactDist,
        pinyinKey: r.pinyin_sort_key,
      };
    });

    // 组间按组中心距离排序（保证同组桩连续不穿插），组内按单桩实际距离从近到远排序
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

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}

export const pileRepository = new PileRepository();
