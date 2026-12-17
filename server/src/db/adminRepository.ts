import { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { config } from '../config';
import { AppHttpError } from '../errors/AppHttpError';
import { CampusCode } from '../types';
import {
  escapeSqlLike,
  normalizeCampusPreference,
  normalizeSortPreference,
  normalizeStartPage,
} from '../utils/validation';
import { authRepository } from './authRepository';
import { database } from './database';
import { pileRepository } from './pileRepository';

function normalizeRawScalar(val: unknown): string | number | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'bigint') {
    return val <= BigInt(Number.MAX_SAFE_INTEGER) && val >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(val)
      : val.toString();
  }
  if (typeof val === 'number' || typeof val === 'string') return val;
  if (Buffer.isBuffer(val)) return val.toString('utf-8');
  return String(val);
}

/**
 * 管理后台高内聚数据访问仓储：
 * 集中承载看板聚合、分页优先用户检索、合并 ML 统计与批量 INFORMATION_SCHEMA 表结构自省。
 */
class AdminRepository {
  async getOverviewBreakdown(): Promise<{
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
  }> {
    const preferenceStats = {
      disabledUsers: 0,
      defaultPage: { home: 0, map: 0 },
      defaultSort: { distance: 0, alphabetical: 0, frequency: 0 },
      defaultCampus: { distance: 0, nh: 0, wc: 0 },
    };
    const hotPiles: Array<{
      suid: string;
      name: string;
      campusCode: CampusCode;
      pinCount: number;
      hitCount: number;
      activeUsers: number;
      miniprogramJumps: number;
    }> = [];

    const pool = database.getPool();
    if (!pool) {
      return { preferenceStats, hotPiles };
    }

    const [[userPrefRows], [hotRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT status, default_page, default_sort, default_campus, COUNT(*) AS cnt
         FROM users
         GROUP BY status, default_page, default_sort, default_campus`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT
           cp.suid,
           cp.display_name,
           cp.campus_code,
           COALESCE(pin_agg.pin_cnt, 0) AS pin_cnt,
           COALESCE(stat_agg.hit_cnt, 0) AS hit_cnt,
           COALESCE(stat_agg.user_cnt, 0) AS user_cnt,
           COALESCE(mp_agg.mp_cnt, 0) AS mp_cnt
         FROM charging_piles cp
         LEFT JOIN (
           SELECT pile_suid, COUNT(*) AS pin_cnt
           FROM (
             SELECT pile_suid FROM user_pinned_piles
             UNION ALL
             SELECT pile_suid FROM guest_pinned_piles
           ) all_pins
           GROUP BY pile_suid
         ) pin_agg ON pin_agg.pile_suid = cp.suid
         LEFT JOIN (
           SELECT pile_suid, SUM(hit_count) AS hit_cnt, COUNT(*) AS user_cnt
           FROM (
             SELECT pile_suid, hit_count FROM user_pile_stats
             UNION ALL
             SELECT pile_suid, hit_count FROM guest_pile_stats
           ) all_stats
           GROUP BY pile_suid
         ) stat_agg ON stat_agg.pile_suid = cp.suid
         LEFT JOIN (
           SELECT target_suid, COUNT(*) AS mp_cnt
           FROM ml_behavior_events
           WHERE event_type = 'launch_miniprogram' AND target_suid IS NOT NULL
           GROUP BY target_suid
         ) mp_agg ON mp_agg.target_suid = cp.suid
         WHERE COALESCE(pin_agg.pin_cnt, 0) > 0
            OR COALESCE(stat_agg.hit_cnt, 0) > 0
            OR COALESCE(mp_agg.mp_cnt, 0) > 0
         ORDER BY (COALESCE(mp_agg.mp_cnt, 0) * 5 + COALESCE(pin_agg.pin_cnt, 0) * 4 + COALESCE(stat_agg.hit_cnt, 0)) DESC
         LIMIT 12`
      ),
    ]);

    for (const r of userPrefRows) {
      const cnt = Number(r.cnt ?? 0);
      if (Number(r.status) !== 1) preferenceStats.disabledUsers += cnt;
      preferenceStats.defaultPage[normalizeStartPage(r.default_page)] += cnt;
      preferenceStats.defaultSort[normalizeSortPreference(r.default_sort)] += cnt;
      preferenceStats.defaultCampus[normalizeCampusPreference(r.default_campus)] += cnt;
    }

    for (const r of hotRows) {
      hotPiles.push({
        suid: String(r.suid),
        name: String(r.display_name),
        campusCode: (r.campus_code === 'wc' ? 'wc' : 'nh') as CampusCode,
        pinCount: Number(r.pin_cnt ?? 0),
        hitCount: Number(r.hit_cnt ?? 0),
        activeUsers: Number(r.user_cnt ?? 0),
        miniprogramJumps: Number(r.mp_cnt ?? 0),
      });
    }

    return { preferenceStats, hotPiles };
  }

  async getPileActivityCounts(): Promise<{
    pinMap: Map<string, number>;
    hitMap: Map<string, number>;
  }> {
    const pinMap = new Map<string, number>();
    const hitMap = new Map<string, number>();
    const pool = database.getPool();
    if (!pool) return { pinMap, hitMap };

    const [[pinRows], [hitRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT pile_suid, COUNT(*) AS cnt
         FROM (
           SELECT pile_suid FROM user_pinned_piles
           UNION ALL
           SELECT pile_suid FROM guest_pinned_piles
         ) all_pins
         GROUP BY pile_suid`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT pile_suid, SUM(hit_count) AS cnt
         FROM (
           SELECT pile_suid, hit_count FROM user_pile_stats
           UNION ALL
           SELECT pile_suid, hit_count FROM guest_pile_stats
         ) all_stats
         GROUP BY pile_suid`
      ),
    ]);
    for (const r of pinRows) pinMap.set(String(r.pile_suid), Number(r.cnt ?? 0));
    for (const r of hitRows) hitMap.set(String(r.pile_suid), Number(r.cnt ?? 0));
    return { pinMap, hitMap };
  }

  /**
   * 分页优先用户列表查询：
   * 先对 users 表执行 LIMIT/OFFSET，再仅针对当页最多 100 位 user_id 做 IN (?) 精准索引聚合，
   * 彻底消除旧版全库 3 张子表无条件 GROUP BY 的严重性能瓶颈。
   */
  async listUsersPaginated(opts: {
    q: string;
    statusFilter: string;
    page: number;
    pageSize: number;
  }) {
    const pool = database.getPool();
    if (!pool) {
      return { total: 0, page: opts.page, pageSize: opts.pageSize, items: [] };
    }

    const whereParts: string[] = [];
    const whereParams: Array<string | number> = [];

    if (opts.statusFilter === '1' || opts.statusFilter === '0') {
      whereParts.push('status = ?');
      whereParams.push(Number(opts.statusFilter));
    }
    if (opts.q) {
      const escaped = `%${escapeSqlLike(opts.q)}%`;
      if (/^\d+$/.test(opts.q)) {
        whereParts.push('(id = ? OR email LIKE ?)');
        whereParams.push(Number(opts.q), escaped);
      } else {
        whereParts.push('email LIKE ?');
        whereParams.push(escaped);
      }
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
    const offset = (opts.page - 1) * opts.pageSize;

    const [[countRows], [userRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS cnt FROM users ${whereSql}`, whereParams),
      pool.query<RowDataPacket[]>(
        `SELECT
           id, email, status, default_page, default_sort, default_campus,
           DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at_str
         FROM users
         ${whereSql}
         ORDER BY id DESC
         LIMIT ? OFFSET ?`,
        [...whereParams, opts.pageSize, offset]
      ),
    ]);

    const userIds = userRows.map((r) => Number(r.id));
    const pinCountMap = new Map<number, number>();
    const statMap = new Map<
      number,
      { pileCnt: number; hitCnt: number; lastAct: string | null }
    >();

    if (userIds.length > 0) {
      const [[pinRows], [statRows]] = await Promise.all([
        pool.query<RowDataPacket[]>(
          `SELECT user_id, COUNT(*) AS pin_cnt
           FROM user_pinned_piles
           WHERE user_id IN (?)
           GROUP BY user_id`,
          [userIds]
        ),
        pool.query<RowDataPacket[]>(
          `SELECT user_id, COUNT(*) AS pile_cnt, SUM(hit_count) AS hit_cnt,
                  DATE_FORMAT(MAX(last_interacted_at), '%Y-%m-%d %H:%i:%s') AS last_act
           FROM user_pile_stats
           WHERE user_id IN (?)
           GROUP BY user_id`,
          [userIds]
        ),
      ]);

      for (const r of pinRows) {
        pinCountMap.set(Number(r.user_id), Number(r.pin_cnt ?? 0));
      }
      for (const r of statRows) {
        statMap.set(Number(r.user_id), {
          pileCnt: Number(r.pile_cnt ?? 0),
          hitCnt: Number(r.hit_cnt ?? 0),
          lastAct: r.last_act ? String(r.last_act) : null,
        });
      }
    }

    const items = userRows.map((r) => {
      const uid = Number(r.id);
      const st = statMap.get(uid);
      return {
        id: uid,
        email: String(r.email),
        status: Number(r.status) === 1 ? 1 : 0,
        defaultPage: normalizeStartPage(r.default_page),
        defaultSort: normalizeSortPreference(r.default_sort),
        defaultCampus: normalizeCampusPreference(r.default_campus),
        createdAt: String(r.created_at_str || ''),
        pinCount: pinCountMap.get(uid) ?? 0,
        interactedPiles: st?.pileCnt ?? 0,
        totalHits: st?.hitCnt ?? 0,
        lastActiveAt: st?.lastAct ?? null,
      };
    });

    return {
      total: Number(countRows[0]?.cnt ?? 0),
      page: opts.page,
      pageSize: opts.pageSize,
      items,
    };
  }

  async updateUserStatus(userId: number, nextStatus: 0 | 1): Promise<boolean> {
    const pool = database.getPool();
    if (!pool) {
      throw new AppHttpError(503, '当前处于无数据库降级模式，无法修改用户状态');
    }
    const [res] = await pool.query<ResultSetHeader>('UPDATE users SET status = ? WHERE id = ?', [
      nextStatus,
      userId,
    ]);
    if (res.affectedRows === 0) {
      return false;
    }
    authRepository.invalidateUserSessionCache(userId);
    return true;
  }

  /**
   * 合并 ML 看板聚合查询（将旧版 12 次扫描压缩为 7 次并行扫描，直接由 event_type / session / hourly 聚合推导总计）
   */
  async getMlSummaryAnalytics() {
    const pool = database.getPool();
    if (!pool) return null;

    const [
      [eventTypeRows],
      [sessionDimRows],
      [hourlyEventRows],
      [hourlyReqRows],
      [supCountRows],
      [recentEventRows],
    ] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT event_type, COUNT(*) AS cnt, ROUND(AVG(dwell_ms)) AS avg_dwell_ms, MAX(reward_weight) AS weight
         FROM ml_behavior_events
         GROUP BY event_type
         ORDER BY cnt DESC`
      ),
      // 单次扫描 ml_visit_sessions 同时得出总会话数、定位率、容器环境分布与操作系统分布
      pool.query<RowDataPacket[]>(
        `SELECT container_env, os_family, COUNT(*) AS cnt, SUM(CASE WHEN has_geo = 1 THEN 1 ELSE 0 END) AS geo_cnt
         FROM ml_visit_sessions
         GROUP BY container_env, os_family`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT hour_of_day AS hr, COUNT(*) AS cnt
         FROM ml_behavior_events
         GROUP BY hour_of_day`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT hour_of_day AS hr, COUNT(*) AS cnt
         FROM ml_request_traces
         GROUP BY hour_of_day`
      ),
      pool.query<RowDataPacket[]>('SELECT COUNT(*) AS cnt FROM ml_pile_supply_snapshots'),
      pool.query<RowDataPacket[]>(
        `SELECT
           id, event_type, reward_weight, campus_code, page_mode, sort_mode,
           target_suid, list_rank, distance_m, avail_ports, almost_full_ports,
           busy_ports, channel, search_keyword, dwell_ms, user_id,
           DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at_str
         FROM ml_behavior_events
         ORDER BY id DESC
         LIMIT 25`
      ),
    ]);

    let behaviorEventsTotal = 0;
    let miniprogramLaunches = 0;
    const eventBreakdown = eventTypeRows.map((r) => {
      const eventType = String(r.event_type);
      const count = Number(r.cnt ?? 0);
      behaviorEventsTotal += count;
      if (eventType === 'launch_miniprogram') {
        miniprogramLaunches = count;
      }
      return {
        eventType,
        count,
        avgDwellMs: r.avg_dwell_ms != null ? Number(r.avg_dwell_ms) : null,
        weight: Number(r.weight ?? 0),
      };
    });

    let totalSess = 0;
    let geoSess = 0;
    const clientEnvMap = new Map<string, number>();
    const osMap = new Map<string, number>();
    for (const r of sessionDimRows) {
      const cnt = Number(r.cnt ?? 0);
      totalSess += cnt;
      geoSess += Number(r.geo_cnt ?? 0);
      const env = String(r.container_env || 'browser');
      const os = String(r.os_family || 'other');
      clientEnvMap.set(env, (clientEnvMap.get(env) ?? 0) + cnt);
      osMap.set(os, (osMap.get(os) ?? 0) + cnt);
    }

    const clientEnv = Array.from(clientEnvMap.entries())
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count);
    const osFamily = Array.from(osMap.entries())
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count);
    const geoRatePct = totalSess > 0 ? Math.round((geoSess / totalSess) * 1000) / 10 : 0;

    let requestTracesTotal = 0;
    const hrEvtMap = new Map<number, number>();
    for (const r of hourlyEventRows) hrEvtMap.set(Number(r.hr), Number(r.cnt ?? 0));
    const hrReqMap = new Map<number, number>();
    for (const r of hourlyReqRows) {
      const cnt = Number(r.cnt ?? 0);
      hrReqMap.set(Number(r.hr), cnt);
      requestTracesTotal += cnt;
    }

    const hourlyDemand = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      events: hrEvtMap.get(hour) ?? 0,
      requests: hrReqMap.get(hour) ?? 0,
    }));

    const recentEvents = recentEventRows.map((r) => {
      const suid = r.target_suid ? String(r.target_suid) : null;
      const brief = suid ? pileRepository.getBriefBySuid(suid) : null;
      return {
        id: Number(r.id),
        eventType: String(r.event_type),
        rewardWeight: Number(r.reward_weight ?? 0),
        campusCode: String(r.campus_code),
        pageMode: String(r.page_mode),
        sortMode: String(r.sort_mode || ''),
        targetSuid: suid,
        pileName: brief?.name || null,
        listRank: r.list_rank != null ? Number(r.list_rank) : null,
        distanceM: r.distance_m != null ? Number(r.distance_m) : null,
        availPorts: r.avail_ports != null ? Number(r.avail_ports) : null,
        almostFullPorts: r.almost_full_ports != null ? Number(r.almost_full_ports) : null,
        busyPorts: r.busy_ports != null ? Number(r.busy_ports) : null,
        channel: String(r.channel || ''),
        searchKeyword: String(r.search_keyword || ''),
        dwellMs: r.dwell_ms != null ? Number(r.dwell_ms) : null,
        userId: r.user_id != null ? Number(r.user_id) : null,
        createdAt: String(r.created_at_str || ''),
      };
    });

    return {
      counts: {
        visitSessions: totalSess,
        requestTraces: requestTracesTotal,
        behaviorEvents: behaviorEventsTotal,
        miniprogramLaunches,
        supplySnapshots: Number(supCountRows[0]?.cnt ?? 0),
      },
      eventBreakdown,
      envBreakdown: {
        clientEnv,
        osFamily,
        geoRatePct,
      },
      hourlyDemand,
      recentEvents,
    };
  }

  /**
   * 批量数据库表结构自省：
   * 使用 INFORMATION_SCHEMA.COLUMNS 与 INFORMATION_SCHEMA.STATISTICS 全库批量查询替代 28 次逐表 SHOW COLUMNS / SHOW INDEX，
   * 并将基础元数据与 DDL 获取并行化，大幅降低 SQL 往返次数。
   */
  async getDatabaseSchema() {
    const pool = database.getPool();
    const storageMode = database.getStorageMode();

    if (!pool) {
      let fallbackSql = '';
      try {
        fallbackSql = database.readSchemaSql();
      } catch {
        fallbackSql = '';
      }
      return {
        storageMode,
        queriedAt: new Date().toISOString(),
        serverInfo: null,
        tables: [],
        fallbackSchemaSql: fallbackSql,
      };
    }

    const [[metaRows], [statusRows], [fkRows], [allColRows], [allIdxRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT
           DATABASE() AS databaseName,
           VERSION() AS mysqlVersion,
           @@character_set_database AS charset,
           @@collation_database AS collation,
           @@time_zone AS timeZone,
           @@system_time_zone AS systemTimeZone,
           @@sql_mode AS sqlMode`
      ),
      pool.query<RowDataPacket[]>('SHOW TABLE STATUS'),
      pool.query<RowDataPacket[]>(
        `SELECT
           kcu.TABLE_NAME AS tableName,
           kcu.CONSTRAINT_NAME AS constraintName,
           kcu.ORDINAL_POSITION AS ordinalPosition,
           kcu.COLUMN_NAME AS columnName,
           kcu.REFERENCED_TABLE_NAME AS referencedTableName,
           kcu.REFERENCED_COLUMN_NAME AS referencedColumnName,
           rc.UPDATE_RULE AS updateRule,
           rc.DELETE_RULE AS deleteRule
         FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
         JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS rc
           ON rc.CONSTRAINT_SCHEMA = kcu.TABLE_SCHEMA
          AND rc.TABLE_NAME = kcu.TABLE_NAME
          AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
         WHERE kcu.TABLE_SCHEMA = DATABASE()
           AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
         ORDER BY kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT
           TABLE_NAME AS tableName,
           COLUMN_NAME AS Field,
           COLUMN_TYPE AS Type,
           COLLATION_NAME AS Collation,
           IS_NULLABLE AS \`Null\`,
           COLUMN_KEY AS \`Key\`,
           COLUMN_DEFAULT AS \`Default\`,
           EXTRA AS Extra,
           PRIVILEGES AS Privileges,
           COLUMN_COMMENT AS Comment
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
         ORDER BY TABLE_NAME, ORDINAL_POSITION`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT
           TABLE_NAME AS \`Table\`,
           NON_UNIQUE AS Non_unique,
           INDEX_NAME AS Key_name,
           SEQ_IN_INDEX AS Seq_in_index,
           COLUMN_NAME AS Column_name,
           COLLATION AS Collation,
           CARDINALITY AS Cardinality,
           SUB_PART AS Sub_part,
           PACKED AS Packed,
           NULLABLE AS \`Null\`,
           INDEX_TYPE AS Index_type,
           COMMENT AS Comment,
           INDEX_COMMENT AS Index_comment,
           IS_VISIBLE AS Visible,
           EXPRESSION AS Expression
         FROM INFORMATION_SCHEMA.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE()
         ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`
      ),
    ]);

    const metaRow = metaRows[0];
    const fkByTable = new Map<string, Array<Record<string, unknown>>>();
    for (const r of fkRows) {
      const tName = String(r.tableName || '');
      if (!tName) continue;
      const list = fkByTable.get(tName) || [];
      list.push({
        constraintName: String(r.constraintName || ''),
        ordinalPosition: Number(r.ordinalPosition ?? 1),
        columnName: String(r.columnName || ''),
        referencedTableName: String(r.referencedTableName || ''),
        referencedColumnName: String(r.referencedColumnName || ''),
        updateRule: String(r.updateRule || ''),
        deleteRule: String(r.deleteRule || ''),
      });
      fkByTable.set(tName, list);
    }

    const colsByTable = new Map<string, Array<Record<string, unknown>>>();
    for (const c of allColRows) {
      const tName = String(c.tableName || '');
      if (!tName) continue;
      const list = colsByTable.get(tName) || [];
      list.push({
        Field: String(c.Field ?? ''),
        Type: String(c.Type ?? ''),
        Collation: c.Collation == null ? null : String(c.Collation),
        Null: String(c.Null ?? ''),
        Key: String(c.Key ?? ''),
        Default: normalizeRawScalar(c.Default),
        Extra: String(c.Extra ?? ''),
        Privileges: String(c.Privileges ?? ''),
        Comment: String(c.Comment ?? ''),
      });
      colsByTable.set(tName, list);
    }

    const idxByTable = new Map<string, Array<Record<string, unknown>>>();
    for (const idx of allIdxRows) {
      const tName = String(idx.Table || '');
      if (!tName) continue;
      const list = idxByTable.get(tName) || [];
      list.push({
        Table: tName,
        Non_unique: Number(idx.Non_unique ?? 0),
        Key_name: String(idx.Key_name ?? ''),
        Seq_in_index: Number(idx.Seq_in_index ?? 1),
        Column_name: idx.Column_name == null ? null : String(idx.Column_name),
        Collation: idx.Collation == null ? null : String(idx.Collation),
        Cardinality: idx.Cardinality == null ? null : Number(idx.Cardinality),
        Sub_part: idx.Sub_part == null ? null : Number(idx.Sub_part),
        Packed: idx.Packed == null ? null : String(idx.Packed),
        Null: String(idx.Null ?? ''),
        Index_type: String(idx.Index_type ?? ''),
        Comment: String(idx.Comment ?? ''),
        Index_comment: String(idx.Index_comment ?? ''),
        Visible: idx.Visible === undefined ? 'YES' : String(idx.Visible ?? ''),
        Expression: idx.Expression == null ? null : String(idx.Expression),
      });
      idxByTable.set(tName, list);
    }

    const validStatusRows = statusRows.filter(
      (r) => typeof r.Name === 'string' && /^[A-Za-z0-9_]+$/.test(r.Name)
    );

    // 仅并行拉取 SHOW CREATE TABLE DDL（表结构与索引已通过上方 2 次批量查询全量获取）
    const ddlMap = new Map<string, string>();
    await Promise.all(
      validStatusRows.map(async (stRow) => {
        const tableName = String(stRow.Name);
        try {
          const [createRows] = await pool.query<RowDataPacket[]>(
            `SHOW CREATE TABLE \`${tableName}\``
          );
          const createRow = createRows[0] || {};
          ddlMap.set(
            tableName,
            String(createRow['Create Table'] ?? createRow['Create View'] ?? '')
          );
        } catch {
          ddlMap.set(tableName, '');
        }
      })
    );

    const tables = validStatusRows.map((stRow) => {
      const tableName = String(stRow.Name);
      const rawStatus: Record<string, string | number | null> = {};
      for (const [k, v] of Object.entries(stRow)) {
        rawStatus[k] = normalizeRawScalar(v);
      }

      return {
        name: tableName,
        engine: stRow.Engine ? String(stRow.Engine) : null,
        rowFormat: stRow.Row_format ? String(stRow.Row_format) : null,
        tableRows: Number(stRow.Rows ?? 0),
        avgRowLength: Number(stRow.Avg_row_length ?? 0),
        dataLength: Number(stRow.Data_length ?? 0),
        indexLength: Number(stRow.Index_length ?? 0),
        dataFree: Number(stRow.Data_free ?? 0),
        autoIncrement: stRow.Auto_increment == null ? null : Number(stRow.Auto_increment),
        createTime: normalizeRawScalar(stRow.Create_time),
        updateTime: normalizeRawScalar(stRow.Update_time),
        collation: stRow.Collation ? String(stRow.Collation) : null,
        comment: stRow.Comment ? String(stRow.Comment) : '',
        createDdl: ddlMap.get(tableName) ?? '',
        columns: colsByTable.get(tableName) || [],
        indexes: idxByTable.get(tableName) || [],
        foreignKeys: fkByTable.get(tableName) || [],
        rawStatus,
      };
    });

    return {
      storageMode,
      queriedAt: new Date().toISOString(),
      serverInfo: {
        databaseName: String(metaRow?.databaseName ?? config.db.database),
        mysqlVersion: String(metaRow?.mysqlVersion ?? ''),
        charset: String(metaRow?.charset ?? ''),
        collation: String(metaRow?.collation ?? ''),
        timeZone: String(metaRow?.timeZone ?? ''),
        systemTimeZone: String(metaRow?.systemTimeZone ?? ''),
        sqlMode: String(metaRow?.sqlMode ?? ''),
      },
      tables,
      fallbackSchemaSql: null,
    };
  }

  async getTableRowsPaginated(opts: {
    tableName: string;
    requestedPage: number;
    pageSize: number;
    requestedSortBy: string;
    rawOrder: string;
    keyword: string;
  }) {
    const pool = database.getPool();
    const storageMode = database.getStorageMode();

    if (!pool) {
      return {
        storageMode,
        tableName: opts.tableName,
        total: 0,
        page: 1,
        pageSize: 50,
        sortBy: null,
        sortOrder: 'DESC' as const,
        executedSql: '-- 当前处于本地种子降级模式 (seed_fallback)，无活跃 MySQL 实例',
        columns: [],
        rows: [],
      };
    }

    // 单次查询同时校验表存在并获取列元数据（替代 SHOW TABLES + SHOW COLUMNS 两次串行查询）
    const [colRows] = await pool.query<RowDataPacket[]>(
      `SELECT COLUMN_NAME AS field, COLUMN_TYPE AS type, COLUMN_KEY AS col_key
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [opts.tableName]
    );
    if (colRows.length === 0) {
      throw new AppHttpError(404, `数据表 \`${opts.tableName}\` 不存在`);
    }

    const validCols = colRows
      .map((c) => ({
        field: String(c.field ?? ''),
        type: String(c.type ?? ''),
        key: String(c.col_key ?? ''),
      }))
      .filter((c) => /^[A-Za-z0-9_]+$/.test(c.field));

    if (validCols.length === 0) {
      throw new AppHttpError(500, '未能解析数据表字段定义');
    }

    const escapedTable = `\`${opts.tableName}\``;
    const matchedSortCol = validCols.find((c) => c.field === opts.requestedSortBy);
    const defaultSortCol =
      validCols.find((c) => c.field === 'id') ||
      validCols.find((c) => c.key === 'PRI') ||
      validCols[0];
    const sortBy = (matchedSortCol || defaultSortCol).field;

    const sortOrder: 'ASC' | 'DESC' =
      opts.rawOrder === 'ASC' || opts.rawOrder === 'DESC'
        ? opts.rawOrder
        : sortBy === 'metric_key'
        ? 'ASC'
        : 'DESC';

    let whereSql = '';
    const whereParams: string[] = [];

    if (opts.keyword) {
      const escapedLike = `%${escapeSqlLike(opts.keyword)}%`;
      const predicates = validCols.map(
        (c) => `CAST(\`${c.field}\` AS CHAR CHARACTER SET utf8mb4) LIKE ?`
      );
      whereSql = ` WHERE (${predicates.join(' OR ')})`;
      for (let i = 0; i < validCols.length; i += 1) {
        whereParams.push(escapedLike);
      }
    }

    const requestedOffset = (opts.requestedPage - 1) * opts.pageSize;
    const selectSql = `SELECT * FROM ${escapedTable}${whereSql} ORDER BY \`${sortBy}\` ${sortOrder} LIMIT ? OFFSET ?`;

    // 并行拉取总行数与当页数据；仅在请求页码越界时再回退末页
    const [[[countRow]], [initialRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM ${escapedTable}${whereSql}`, whereParams),
      pool.query<RowDataPacket[]>(
        { sql: selectSql, dateStrings: true },
        [...whereParams, opts.pageSize, requestedOffset]
      ),
    ]);

    const total = Number(countRow?.total ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / opts.pageSize));
    const page = Math.min(opts.requestedPage, totalPages);
    const offset = (page - 1) * opts.pageSize;

    let rawRows = initialRows;
    if (page !== opts.requestedPage) {
      const [clampedRows] = await pool.query<RowDataPacket[]>(
        { sql: selectSql, dateStrings: true },
        [...whereParams, opts.pageSize, offset]
      );
      rawRows = clampedRows;
    }

    const rows = rawRows.map((row) => {
      const cleanRow: Record<string, unknown> = {};
      for (const col of validCols) {
        const val = row[col.field];
        if (val === null || val === undefined) {
          cleanRow[col.field] = null;
        } else if (typeof val === 'bigint') {
          cleanRow[col.field] = val.toString();
        } else if (Buffer.isBuffer(val)) {
          cleanRow[col.field] = val.toString('utf-8');
        } else {
          cleanRow[col.field] = val;
        }
      }
      return cleanRow;
    });

    const displayWhere = opts.keyword
      ? ` WHERE /* 全字段匹配 '${opts.keyword.replace(/'/g, "\\'")}' */`
      : '';
    const executedSql = `SELECT * FROM ${escapedTable}${displayWhere} ORDER BY \`${sortBy}\` ${sortOrder} LIMIT ${opts.pageSize} OFFSET ${offset};`;

    return {
      storageMode,
      tableName: opts.tableName,
      total,
      page,
      pageSize: opts.pageSize,
      sortBy,
      sortOrder,
      executedSql,
      columns: validCols,
      rows,
    };
  }
}

export const adminRepository = new AdminRepository();
