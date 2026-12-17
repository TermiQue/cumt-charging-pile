import fs from 'fs';
import path from 'path';
import mysql, { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { config } from '../config';
import { createLogger } from '../logger';

const log = createLogger('Database');

export type StorageMode = 'mysql' | 'seed_fallback';

class DatabaseManager {
  private pool: Pool | null = null;
  private storageMode: StorageMode = 'seed_fallback';
  private cleanupTimer: NodeJS.Timeout | null = null;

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

  private async hasColumn(pool: Pool, table: string, column: string): Promise<boolean> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SHOW COLUMNS FROM \`${table}\` LIKE ?`,
      [column]
    );
    return rows.length > 0;
  }

  private async hasIndex(pool: Pool, table: string, indexName: string): Promise<boolean> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SHOW INDEX FROM \`${table}\` WHERE Key_name = ?`,
      [indexName]
    );
    return rows.length > 0;
  }

  /**
   * 幂等在线表结构与覆盖索引迁移（保留全部线上已有用户数据）
   */
  private async runOnlineMigrations(pool: Pool): Promise<void> {
    // 1. users.default_page、users.default_sort 与 users.default_campus
    if (!(await this.hasColumn(pool, 'users', 'default_page'))) {
      await pool.query(
        "ALTER TABLE users ADD COLUMN default_page ENUM('home', 'map') NOT NULL DEFAULT 'home' AFTER status"
      );
    }
    if (!(await this.hasColumn(pool, 'users', 'default_sort'))) {
      await pool.query(
        "ALTER TABLE users ADD COLUMN default_sort ENUM('distance', 'alphabetical', 'frequency') NOT NULL DEFAULT 'distance' AFTER default_page"
      );
    }
    if (!(await this.hasColumn(pool, 'users', 'default_campus'))) {
      await pool.query(
        "ALTER TABLE users ADD COLUMN default_campus ENUM('distance', 'nh', 'wc') NOT NULL DEFAULT 'distance' AFTER default_sort"
       );
    }

    // 2. charging_piles.group_key 与组团复合索引
    if (!(await this.hasColumn(pool, 'charging_piles', 'group_key'))) {
      await pool.query(
        "ALTER TABLE charging_piles ADD COLUMN group_key VARCHAR(64) NOT NULL DEFAULT '' AFTER region_name"
      );
    }
    if (!(await this.hasIndex(pool, 'charging_piles', 'idx_campus_group'))) {
      await pool.query(
        'ALTER TABLE charging_piles ADD INDEX idx_campus_group (campus_code, is_active, group_key)'
      );
    }
    if (!(await this.hasColumn(pool, 'charging_piles', 'broken_ports'))) {
      await pool.query(
        "ALTER TABLE charging_piles ADD COLUMN broken_ports VARCHAR(64) NOT NULL DEFAULT '' AFTER port_count"
      );
    }

    // 3. email_verification_codes.purpose 与限流/校验覆盖索引
    if (!(await this.hasColumn(pool, 'email_verification_codes', 'purpose'))) {
      await pool.query(
        "ALTER TABLE email_verification_codes ADD COLUMN purpose ENUM('register', 'reset') NOT NULL DEFAULT 'register' AFTER email"
      );
    }
    if (!(await this.hasIndex(pool, 'email_verification_codes', 'idx_email_purpose_unused'))) {
      await pool.query(
        'ALTER TABLE email_verification_codes ADD INDEX idx_email_purpose_unused (email, purpose, used_at, id)'
      );
    }
    if (!(await this.hasIndex(pool, 'email_verification_codes', 'idx_created_at'))) {
      await pool.query(
        'ALTER TABLE email_verification_codes ADD INDEX idx_created_at (created_at)'
      );
    }

    // 4. user_pinned_piles 覆盖索引替换旧非覆盖索引
    if (!(await this.hasIndex(pool, 'user_pinned_piles', 'idx_user_order_suid'))) {
      await pool.query(
        'ALTER TABLE user_pinned_piles ADD INDEX idx_user_order_suid (user_id, pin_order, pile_suid)'
      );
    }
    if (await this.hasIndex(pool, 'user_pinned_piles', 'idx_user_order')) {
      await pool.query('ALTER TABLE user_pinned_piles DROP INDEX idx_user_order');
    }

    // 5. user_search_history 覆盖索引替换旧非覆盖索引
    if (!(await this.hasIndex(pool, 'user_search_history', 'idx_user_campus_time_kw'))) {
      await pool.query(
        'ALTER TABLE user_search_history ADD INDEX idx_user_campus_time_kw (user_id, campus_code, updated_at, keyword)'
      );
    }
    if (await this.hasIndex(pool, 'user_search_history', 'idx_user_campus_time')) {
      await pool.query('ALTER TABLE user_search_history DROP INDEX idx_user_campus_time');
    }

    // 6. user_pile_stats 覆盖索引替换无用的静态分值索引（降低每次上报的 B-Tree 写放大并实现 Using index 扫描）
    if (!(await this.hasIndex(pool, 'user_pile_stats', 'idx_user_stats_cover'))) {
      await pool.query(
        'ALTER TABLE user_pile_stats ADD INDEX idx_user_stats_cover (user_id, pile_suid, decay_score, last_interacted_at)'
      );
    }
    if (await this.hasIndex(pool, 'user_pile_stats', 'idx_user_score')) {
      await pool.query('ALTER TABLE user_pile_stats DROP INDEX idx_user_score');
    }

    // 7. 初始化全站累计使用人次与累计注册用户计数基线（确保已存在的真实注册用户完整计入）
    await pool.query(
      "INSERT IGNORE INTO site_statistics (metric_key, metric_value) VALUES ('total_visits', 0)"
    );
    await pool.query(
      `INSERT INTO site_statistics (metric_key, metric_value)
       SELECT 'cumulative_registered_users', COUNT(*) FROM users
       ON DUPLICATE KEY UPDATE
         metric_value = GREATEST(metric_value, VALUES(metric_value))`
    );

    // 8. 清理超过 48 小时的历史过期验证码记录，保持验证码表轻量紧凑
    await pool.query(
      'DELETE FROM email_verification_codes WHERE created_at < DATE_SUB(NOW(), INTERVAL 48 HOUR)'
    );
  }

  async init(): Promise<void> {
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
        connectionLimit: config.db.poolSize,
        maxIdle: Math.max(4, Math.floor(config.db.poolSize / 2)),
        idleTimeout: 60000,
        queueLimit: 200,
        enableKeepAlive: true,
        keepAliveInitialDelay: 10000,
        multipleStatements: true,
        allowPublicKeyRetrieval: true,
      });

      const ddl = this.readSchemaSql();
      await this.pool.query(ddl);
      await this.runOnlineMigrations(this.pool);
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
