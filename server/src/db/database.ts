import fs from 'fs';
import path from 'path';
import mysql, { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { config } from '../config';
import { createLogger } from '../logger';

const log = createLogger('Database');

type StorageMode = 'mysql' | 'seed_fallback';

class DatabaseManager {
  private pool: Pool | null = null;
  private storageMode: StorageMode = 'seed_fallback';
  private cleanupTimer: NodeJS.Timeout | null = null;
  private cachedSchemaSql: string | null = null;

  readSchemaSql(): string {
    if (this.cachedSchemaSql !== null) {
      return this.cachedSchemaSql;
    }
    const candidates = [
      path.resolve(__dirname, 'schema.sql'),
      path.resolve(__dirname, '../../src/db/schema.sql'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        this.cachedSchemaSql = fs.readFileSync(p, 'utf-8');
        return this.cachedSchemaSql;
      }
    }
    throw new Error('schema.sql not found');
  }

  /**
   * 幂等在线表结构与覆盖索引迁移（通过 2 次批量 INFORMATION_SCHEMA 查询代替 20+ 次串行 SHOW 语句）
   */
  private async runOnlineMigrations(pool: Pool): Promise<void> {
    const [[colRows], [idxRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col, CHARACTER_MAXIMUM_LENGTH AS max_len
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT DISTINCT TABLE_NAME AS tbl, INDEX_NAME AS idx
         FROM INFORMATION_SCHEMA.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE()`
      ),
    ]);

    const colSet = new Set<string>();
    const colMaxLen = new Map<string, number>();
    for (const r of colRows) {
      const key = `${String(r.tbl)}.${String(r.col)}`;
      colSet.add(key);
      if (r.max_len != null) {
        colMaxLen.set(key, Number(r.max_len));
      }
    }

    const idxSet = new Set<string>();
    for (const r of idxRows) {
      idxSet.add(`${String(r.tbl)}.${String(r.idx)}`);
    }

    const hasCol = (table: string, col: string) => colSet.has(`${table}.${col}`);
    const hasIdx = (table: string, idx: string) => idxSet.has(`${table}.${idx}`);

    // 1. users 偏好字段
    if (!hasCol('users', 'default_page')) {
      await pool.query(
        "ALTER TABLE users ADD COLUMN default_page ENUM('home', 'map') NOT NULL DEFAULT 'home' AFTER status"
      );
    }
    if (!hasCol('users', 'default_sort')) {
      await pool.query(
        "ALTER TABLE users ADD COLUMN default_sort ENUM('distance', 'alphabetical', 'frequency') NOT NULL DEFAULT 'distance' AFTER default_page"
      );
    }
    if (!hasCol('users', 'default_campus')) {
      await pool.query(
        "ALTER TABLE users ADD COLUMN default_campus ENUM('distance', 'nh', 'wc') NOT NULL DEFAULT 'distance' AFTER default_sort"
      );
    }

    // 2. charging_piles 组团键、损坏端口与索引
    if (!hasCol('charging_piles', 'group_key')) {
      await pool.query(
        "ALTER TABLE charging_piles ADD COLUMN group_key VARCHAR(64) NOT NULL DEFAULT '' AFTER region_name"
      );
    }
    if (!hasIdx('charging_piles', 'idx_campus_group')) {
      await pool.query(
        'ALTER TABLE charging_piles ADD INDEX idx_campus_group (campus_code, is_active, group_key)'
      );
    }
    if (!hasCol('charging_piles', 'broken_ports')) {
      await pool.query(
        "ALTER TABLE charging_piles ADD COLUMN broken_ports VARCHAR(64) NOT NULL DEFAULT '' AFTER port_count"
      );
    }

    // 3. email_verification_codes 字段与覆盖索引
    if (!hasCol('email_verification_codes', 'purpose')) {
      await pool.query(
        "ALTER TABLE email_verification_codes ADD COLUMN purpose ENUM('register', 'reset') NOT NULL DEFAULT 'register' AFTER email"
      );
    }
    if (!hasIdx('email_verification_codes', 'idx_email_id')) {
      await pool.query('ALTER TABLE email_verification_codes ADD INDEX idx_email_id (email, id)');
    }
    if (!hasIdx('email_verification_codes', 'idx_email_purpose_unused')) {
      await pool.query(
        'ALTER TABLE email_verification_codes ADD INDEX idx_email_purpose_unused (email, purpose, used_at, id)'
      );
    }
    if (!hasIdx('email_verification_codes', 'idx_created_at')) {
      await pool.query('ALTER TABLE email_verification_codes ADD INDEX idx_created_at (created_at)');
    }

    // 4. user_pinned_piles / guest_pinned_piles 覆盖与热度聚合索引
    if (!hasIdx('user_pinned_piles', 'idx_user_order_suid')) {
      await pool.query(
        'ALTER TABLE user_pinned_piles ADD INDEX idx_user_order_suid (user_id, pin_order, pile_suid)'
      );
    }
    if (hasIdx('user_pinned_piles', 'idx_user_order')) {
      await pool.query('ALTER TABLE user_pinned_piles DROP INDEX idx_user_order');
    }
    if (!hasIdx('user_pinned_piles', 'idx_pile_suid')) {
      await pool.query('ALTER TABLE user_pinned_piles ADD INDEX idx_pile_suid (pile_suid)');
    }
    if (!hasIdx('guest_pinned_piles', 'idx_guest_pile_suid')) {
      await pool.query('ALTER TABLE guest_pinned_piles ADD INDEX idx_guest_pile_suid (pile_suid)');
    }

    // 5. search_history 覆盖索引与排序索引（消除 filesort）
    if (!hasIdx('user_search_history', 'idx_user_campus_time_kw')) {
      await pool.query(
        'ALTER TABLE user_search_history ADD INDEX idx_user_campus_time_kw (user_id, campus_code, updated_at, keyword)'
      );
    }
    if (hasIdx('user_search_history', 'idx_user_campus_time')) {
      await pool.query('ALTER TABLE user_search_history DROP INDEX idx_user_campus_time');
    }
    if (!hasIdx('user_search_history', 'idx_user_updated')) {
      await pool.query(
        'ALTER TABLE user_search_history ADD INDEX idx_user_updated (user_id, updated_at)'
      );
    }
    if (!hasIdx('guest_search_history', 'idx_guest_updated')) {
      await pool.query(
        'ALTER TABLE guest_search_history ADD INDEX idx_guest_updated (anon_id, updated_at)'
      );
    }

    // 6. user_pile_stats 覆盖索引
    if (!hasIdx('user_pile_stats', 'idx_user_stats_cover')) {
      await pool.query(
        'ALTER TABLE user_pile_stats ADD INDEX idx_user_stats_cover (user_id, pile_suid, decay_score, last_interacted_at)'
      );
    }
    if (hasIdx('user_pile_stats', 'idx_user_score')) {
      await pool.query('ALTER TABLE user_pile_stats DROP INDEX idx_user_score');
    }

    // 7. ML 特征表索引优化及 req_id 宽度兼容（防止 36 字符 X-Request-Id 触发批量入库截断失败）
    const reqIdMaxLen = colMaxLen.get('ml_request_traces.req_id') ?? 40;
    if (reqIdMaxLen < 40) {
      await pool.query(
        'ALTER TABLE ml_request_traces MODIFY COLUMN req_id VARCHAR(40) NOT NULL'
      );
    }
    if (!hasIdx('ml_behavior_events', 'idx_ml_evt_type_suid')) {
      await pool.query(
        'ALTER TABLE ml_behavior_events ADD INDEX idx_ml_evt_type_suid (event_type, target_suid)'
      );
    }
    if (!hasIdx('ml_visit_sessions', 'idx_ml_sess_started')) {
      await pool.query('ALTER TABLE ml_visit_sessions ADD INDEX idx_ml_sess_started (started_at)');
    }
    if (!hasIdx('ml_pile_supply_snapshots', 'idx_ml_sup_sampled')) {
      await pool.query(
        'ALTER TABLE ml_pile_supply_snapshots ADD INDEX idx_ml_sup_sampled (sampled_at)'
      );
    }

    // 8. 初始化全站统计基线并清理超过 48 小时的过期验证码
    await Promise.all([
      pool.query(
        "INSERT IGNORE INTO site_statistics (metric_key, metric_value) VALUES ('total_visits', 0)"
      ),
      pool.query(
        `INSERT INTO site_statistics (metric_key, metric_value)
         SELECT 'cumulative_registered_users', COUNT(*) FROM users
         ON DUPLICATE KEY UPDATE
           metric_value = GREATEST(metric_value, VALUES(metric_value))`
      ),
      pool.query(
        'DELETE FROM email_verification_codes WHERE created_at < DATE_SUB(NOW(), INTERVAL 48 HOUR)'
      ),
    ]);
  }

  async init(): Promise<void> {
    let createdPool: Pool | null = null;
    try {
      // 仅在初始化连接开启 multipleStatements 执行 DDL，运行态连接池禁用多语句以降低注入面
      const bootstrapConn = await mysql.createConnection({
        host: config.db.host,
        port: config.db.port,
        user: config.db.user,
        password: config.db.password,
        connectTimeout: 4000,
        multipleStatements: true,
        allowPublicKeyRetrieval: true,
      });
      try {
        await bootstrapConn.query(
          `CREATE DATABASE IF NOT EXISTS \`${config.db.database}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
        );
        await bootstrapConn.changeUser({ database: config.db.database });
        await bootstrapConn.query(this.readSchemaSql());
      } finally {
        await bootstrapConn.end().catch(() => {});
      }

      createdPool = mysql.createPool({
        host: config.db.host,
        port: config.db.port,
        user: config.db.user,
        password: config.db.password,
        database: config.db.database,
        waitForConnections: true,
        connectionLimit: config.db.poolSize,
        maxIdle: Math.max(4, Math.floor(config.db.poolSize / 2)),
        idleTimeout: 60000,
        queueLimit: 200,
        enableKeepAlive: true,
        keepAliveInitialDelay: 10000,
        multipleStatements: false,
        allowPublicKeyRetrieval: true,
      });

      await this.runOnlineMigrations(createdPool);
      this.pool = createdPool;
      this.storageMode = 'mysql';

      // 每 6 小时低频清理历史过期验证码（unref 不阻塞进程退出）
      this.cleanupTimer = setInterval(() => {
        if (!this.pool) return;
        void this.pool
          .query(
            'DELETE FROM email_verification_codes WHERE created_at < DATE_SUB(NOW(), INTERVAL 48 HOUR)'
          )
          .catch(() => {});
      }, 6 * 3600 * 1000);
      this.cleanupTimer.unref();

      log.info('MySQL 连接池初始化与覆盖索引迁移完成', {
        database: config.db.database,
        poolSize: config.db.poolSize,
      });
    } catch (err) {
      if (createdPool) {
        await createdPool.end().catch(() => {});
      }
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

  getPool(): Pool | null {
    return this.pool;
  }

  getStorageMode(): StorageMode {
    return this.storageMode;
  }

  async withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
    if (!this.pool) {
      throw new Error('MySQL connection pool is not initialized');
    }
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async close(): Promise<void> {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}

export const database = new DatabaseManager();
