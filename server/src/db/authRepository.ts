import { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { config } from '../config';
import { AppHttpError } from '../errors/AppHttpError';
import {
  UserPreferences,
  UserPreferencesPatch,
} from '../types';
import { BoundedTtlMap } from '../utils/lruCache';
import {
  normalizeCampusPreference,
  normalizeSortPreference,
  normalizeStartPage,
  parseCampusPreference,
  parseSortPreference,
  parseStartPage,
  timingSafeEqualText,
} from '../utils/validation';
import { database } from './database';
import { statsRepository } from './statsRepository';

type CodePurpose = 'register' | 'reset';

export interface UserSessionProfile extends UserPreferences {
  id: number;
  email: string;
}

interface UserRecord extends UserSessionProfile {
  passwordHash: string;
  status: number;
}

interface MemoryCodeEntry {
  id: number;
  email: string;
  purpose: CodePurpose;
  code: string;
  ip: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
}

function rowToUserProfile(r: RowDataPacket): UserSessionProfile {
  return {
    id: Number(r.id),
    email: String(r.email),
    defaultPage: normalizeStartPage(r.default_page),
    defaultSort: normalizeSortPreference(r.default_sort),
    defaultCampus: normalizeCampusPreference(r.default_campus),
  };
}

function rowToUserRecord(r: RowDataPacket): UserRecord {
  return {
    ...rowToUserProfile(r),
    passwordHash: String(r.password_hash),
    status: Number(r.status),
  };
}

/**
 * 账号身份与邮箱验证码仓储（高内聚 + 有界缓存防泄漏 + 公共验证码核验收敛）
 */
class AuthRepository {
  private readonly verifyFailMap = new BoundedTtlMap<string, { count: number; windowStart: number }>(
    2000
  );
  private readonly sessionCache = new BoundedTtlMap<number, UserSessionProfile>(2000);

  // 本地无 MySQL 环境内存降级态
  private memUsers: UserRecord[] = [];
  private memCodes: MemoryCodeEntry[] = [];
  private memNextId = 1;

  invalidateUserSessionCache(userId: number): void {
    this.sessionCache.delete(userId);
  }

  private cacheUserProfile(profile: UserSessionProfile): void {
    this.sessionCache.set(profile.id, profile, config.auth.userSessionCacheMs);
  }

  private checkVerifyFailureGuard(email: string): void {
    const entry = this.verifyFailMap.get(email);
    if (!entry) return;
    if (entry.count >= config.auth.rateLimit.maxVerifyFailuresPerWindow) {
      throw new AppHttpError(429, '验证码错误次数过多，请重新获取验证码');
    }
  }

  private recordVerifyFailure(email: string): void {
    const now = Date.now();
    const windowMs = config.auth.rateLimit.codeExpireMinutes * 60 * 1000;
    const entry = this.verifyFailMap.get(email, now);
    if (!entry) {
      this.verifyFailMap.set(email, { count: 1, windowStart: now }, windowMs, now);
    } else {
      const remainingMs = Math.max(1000, windowMs - (now - entry.windowStart));
      this.verifyFailMap.set(
        email,
        { count: entry.count + 1, windowStart: entry.windowStart },
        remainingMs,
        now
      );
    }
  }

  private clearVerifyFailures(email: string): void {
    this.verifyFailMap.delete(email);
  }

  private pruneMemCodes(now: number): void {
    if (this.memCodes.length <= 200) return;
    const cutoff = now - 24 * 3600 * 1000;
    this.memCodes = this.memCodes.filter((c) => c.createdAt >= cutoff);
  }

  private verifyAndConsumeMemCode(email: string, purpose: CodePurpose, code: string): void {
    let latest: MemoryCodeEntry | undefined;
    for (let i = this.memCodes.length - 1; i >= 0; i--) {
      const c = this.memCodes[i];
      if (c.email === email && c.purpose === purpose && c.usedAt === null) {
        latest = c;
        break;
      }
    }
    if (!latest || Date.now() > latest.expiresAt || !timingSafeEqualText(latest.code, code)) {
      this.recordVerifyFailure(email);
      throw new AppHttpError(400, '验证码错误或已过期');
    }
    const now = Date.now();
    for (const c of this.memCodes) {
      if (c.email === email && c.purpose === purpose && c.usedAt === null) {
        c.usedAt = now;
      }
    }
  }

  private async verifyAndConsumeDbCode(
    conn: PoolConnection,
    email: string,
    purpose: CodePurpose,
    code: string
  ): Promise<void> {
    const [codeRows] = await conn.query<RowDataPacket[]>(
      `SELECT id, code, (expires_at > NOW()) AS is_valid
       FROM email_verification_codes
       WHERE email = ? AND purpose = ? AND used_at IS NULL
       ORDER BY id DESC
       LIMIT 1
       FOR UPDATE`,
      [email, purpose]
    );

    if (codeRows.length === 0) {
      this.recordVerifyFailure(email);
      throw new AppHttpError(400, '请先获取邮箱验证码');
    }

    const latest = codeRows[0];
    if (!Number(latest.is_valid) || !timingSafeEqualText(String(latest.code), code)) {
      this.recordVerifyFailure(email);
      throw new AppHttpError(400, '验证码错误或已过期');
    }

    await conn.query(
      'UPDATE email_verification_codes SET used_at = NOW() WHERE email = ? AND purpose = ? AND used_at IS NULL',
      [email, purpose]
    );
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const pool = database.getPool();
    if (!pool) {
      return this.memUsers.find((u) => u.email === email) || null;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id, email, password_hash, status, default_page, default_sort, default_campus FROM users WHERE email = ? LIMIT 1',
      [email]
    );
    return rows.length > 0 ? rowToUserRecord(rows[0]) : null;
  }

  async findActiveSessionUser(userId: number): Promise<UserSessionProfile | null> {
    const cached = this.sessionCache.get(userId);
    if (cached) return cached;

    const pool = database.getPool();
    if (!pool) {
      const mem = this.memUsers.find((u) => u.id === userId && u.status === 1);
      if (!mem) return null;
      const profile: UserSessionProfile = {
        id: mem.id,
        email: mem.email,
        defaultPage: mem.defaultPage,
        defaultSort: mem.defaultSort,
        defaultCampus: mem.defaultCampus,
      };
      this.cacheUserProfile(profile);
      return profile;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id, email, default_page, default_sort, default_campus FROM users WHERE id = ? AND status = 1 LIMIT 1',
      [userId]
    );
    if (rows.length === 0) {
      this.sessionCache.delete(userId);
      return null;
    }
    const profile = rowToUserProfile(rows[0]);
    this.cacheUserProfile(profile);
    return profile;
  }

  async findUserByIdWithHash(userId: number): Promise<UserRecord | null> {
    const pool = database.getPool();
    if (!pool) {
      return this.memUsers.find((u) => u.id === userId && u.status === 1) || null;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id, email, password_hash, status, default_page, default_sort, default_campus FROM users WHERE id = ? AND status = 1 LIMIT 1',
      [userId]
    );
    return rows.length > 0 ? rowToUserRecord(rows[0]) : null;
  }

  async updateUserPassword(userId: number, newPasswordHash: string): Promise<void> {
    this.invalidateUserSessionCache(userId);
    const pool = database.getPool();
    if (!pool) {
      const found = this.memUsers.find((u) => u.id === userId);
      if (found) found.passwordHash = newPasswordHash;
      return;
    }
    await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [
      newPasswordHash,
      userId,
    ]);
  }

  async updateUserPreferencesInTx(
    conn: PoolConnection,
    userId: number,
    patch: UserPreferencesPatch
  ): Promise<UserPreferences> {
    const nextPage = parseStartPage(patch.defaultPage);
    const nextSort = parseSortPreference(patch.defaultSort);
    const nextCampus = parseCampusPreference(patch.defaultCampus);

    const sets: string[] = [];
    const params: Array<string | number> = [];
    if (nextPage !== undefined) {
      sets.push('default_page = ?');
      params.push(nextPage);
    }
    if (nextSort !== undefined) {
      sets.push('default_sort = ?');
      params.push(nextSort);
    }
    if (nextCampus !== undefined) {
      sets.push('default_campus = ?');
      params.push(nextCampus);
    }

    if (sets.length > 0) {
      params.push(userId);
      await conn.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
    }

    const [rows] = await conn.query<RowDataPacket[]>(
      'SELECT default_page, default_sort, default_campus FROM users WHERE id = ? LIMIT 1',
      [userId]
    );
    const r = rows[0];
    return {
      defaultPage: normalizeStartPage(r?.default_page ?? nextPage),
      defaultSort: normalizeSortPreference(r?.default_sort ?? nextSort),
      defaultCampus: normalizeCampusPreference(r?.default_campus ?? nextCampus),
    };
  }

  async updateUserPreferences(
    userId: number,
    patch: UserPreferencesPatch
  ): Promise<UserPreferences> {
    const nextPage = parseStartPage(patch.defaultPage);
    const nextSort = parseSortPreference(patch.defaultSort);
    const nextCampus = parseCampusPreference(patch.defaultCampus);

    this.invalidateUserSessionCache(userId);
    const pool = database.getPool();
    if (!pool) {
      const found = this.memUsers.find((u) => u.id === userId);
      if (found) {
        if (nextPage !== undefined) found.defaultPage = nextPage;
        if (nextSort !== undefined) found.defaultSort = nextSort;
        if (nextCampus !== undefined) found.defaultCampus = nextCampus;
        return {
          defaultPage: found.defaultPage,
          defaultSort: found.defaultSort,
          defaultCampus: found.defaultCampus,
        };
      }
      return {
        defaultPage: nextPage ?? 'home',
        defaultSort: nextSort ?? 'distance',
        defaultCampus: nextCampus ?? 'distance',
      };
    }

    const sets: string[] = [];
    const params: Array<string | number> = [];
    if (nextPage !== undefined) {
      sets.push('default_page = ?');
      params.push(nextPage);
    }
    if (nextSort !== undefined) {
      sets.push('default_sort = ?');
      params.push(nextSort);
    }
    if (nextCampus !== undefined) {
      sets.push('default_campus = ?');
      params.push(nextCampus);
    }

    if (sets.length > 0) {
      params.push(userId);
      await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
    }

    const updated = await this.findActiveSessionUser(userId);
    return {
      defaultPage: updated?.defaultPage ?? nextPage ?? 'home',
      defaultSort: updated?.defaultSort ?? nextSort ?? 'distance',
      defaultCampus: updated?.defaultCampus ?? nextCampus ?? 'distance',
    };
  }

  async checkRateLimitAndCreateCode(
    email: string,
    ip: string,
    code: string,
    purpose: CodePurpose = 'register'
  ): Promise<number> {
    const rl = config.auth.rateLimit;
    const existingUser = await this.findUserByEmail(email);
    if (purpose === 'register' && existingUser) {
      throw new AppHttpError(409, '该邮箱已注册，请直接登录');
    }
    if (purpose === 'reset' && (!existingUser || existingUser.status !== 1)) {
      throw new AppHttpError(404, '该邮箱尚未注册账号');
    }

    const pool = database.getPool();
    if (!pool) {
      const now = Date.now();
      this.pruneMemCodes(now);
      let latestForEmail: MemoryCodeEntry | undefined;
      for (let i = this.memCodes.length - 1; i >= 0; i--) {
        if (this.memCodes[i].email === email) {
          latestForEmail = this.memCodes[i];
          break;
        }
      }
      if (latestForEmail) {
        const elapsedSec = Math.floor((now - latestForEmail.createdAt) / 1000);
        if (elapsedSec < rl.cooldownSeconds) {
          const waitSec = rl.cooldownSeconds - elapsedSec;
          throw new AppHttpError(429, `发送过于频繁，请在 ${waitSec} 秒后重试`, {
            cooldownSeconds: waitSec,
          });
        }
      }
      const emailDayCount = this.memCodes.filter(
        (c) => c.email === email && now - c.createdAt < 86400 * 1000
      ).length;
      if (emailDayCount >= rl.maxPerEmailPerDay) {
        throw new AppHttpError(429, '该邮箱今日验证码发送次数已达上限');
      }
      if (ip) {
        const ipHourCount = this.memCodes.filter(
          (c) => c.ip === ip && now - c.createdAt < 3600 * 1000
        ).length;
        if (ipHourCount >= rl.maxPerIpPerHour) {
          throw new AppHttpError(429, '当前网络请求过于频繁，请稍后再试');
        }
      }
      const globalHourCount = this.memCodes.filter((c) => now - c.createdAt < 3600 * 1000).length;
      if (globalHourCount >= rl.maxGlobalPerHour) {
        throw new AppHttpError(429, '邮件验证码服务繁忙，请稍后再试');
      }

      const id = this.memNextId++;
      this.memCodes.push({
        id,
        email,
        purpose,
        code,
        ip,
        createdAt: now,
        expiresAt: now + rl.codeExpireMinutes * 60 * 1000,
        usedAt: null,
      });
      this.clearVerifyFailures(email);
      return id;
    }

    // 合并单邮箱冷却检查与 24h 限额计数，并与 IP / 全局小时限额一次并行执行
    const [emailStatRes, ipHourRes, globalHourRes] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS day_cnt,
                TIMESTAMPDIFF(SECOND, MAX(created_at), NOW()) AS elapsed_sec
         FROM email_verification_codes
         WHERE email = ? AND created_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)`,
        [email]
      ),
      ip
        ? pool.query<RowDataPacket[]>(
            `SELECT COUNT(*) AS cnt
             FROM email_verification_codes
             WHERE ip_address = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
            [ip]
          )
        : Promise.resolve([[] as RowDataPacket[], []] as unknown as [RowDataPacket[], unknown]),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt
         FROM email_verification_codes
         WHERE created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)`
      ),
    ]);

    const emailDayCnt = Number(emailStatRes[0][0]?.day_cnt ?? 0);
    const rawElapsed = emailStatRes[0][0]?.elapsed_sec;
    if (emailDayCnt > 0 && rawElapsed !== null && rawElapsed !== undefined) {
      const elapsedSec = Math.max(0, Number(rawElapsed));
      if (elapsedSec < rl.cooldownSeconds) {
        const waitSec = rl.cooldownSeconds - elapsedSec;
        throw new AppHttpError(429, `发送过于频繁，请在 ${waitSec} 秒后重试`, {
          cooldownSeconds: waitSec,
        });
      }
    }

    if (emailDayCnt >= rl.maxPerEmailPerDay) {
      throw new AppHttpError(429, '该邮箱今日验证码发送次数已达上限');
    }
    if (ip && Number(ipHourRes[0][0]?.cnt ?? 0) >= rl.maxPerIpPerHour) {
      throw new AppHttpError(429, '当前网络请求过于频繁，请稍后再试');
    }
    if (Number(globalHourRes[0][0]?.cnt ?? 0) >= rl.maxGlobalPerHour) {
      throw new AppHttpError(429, '邮件验证码服务繁忙，请稍后再试');
    }

    const [ins] = await pool.query<ResultSetHeader>(
      `INSERT INTO email_verification_codes (email, purpose, code, ip_address, expires_at)
       VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))`,
      [email, purpose, code, ip || null, rl.codeExpireMinutes]
    );

    this.clearVerifyFailures(email);
    return Number(ins.insertId);
  }

  async deleteVerificationCode(codeId: number): Promise<void> {
    const pool = database.getPool();
    if (!pool) {
      this.memCodes = this.memCodes.filter((c) => c.id !== codeId);
      return;
    }
    await pool.query('DELETE FROM email_verification_codes WHERE id = ?', [codeId]);
  }

  async registerWithVerificationCode(
    email: string,
    code: string,
    passwordHash: string
  ): Promise<UserSessionProfile> {
    this.checkVerifyFailureGuard(email);

    if (!database.getPool()) {
      if (this.memUsers.some((u) => u.email === email)) {
        throw new AppHttpError(409, '该邮箱已注册，请直接登录');
      }
      this.verifyAndConsumeMemCode(email, 'register', code);
      const user: UserRecord = {
        id: this.memNextId++,
        email,
        passwordHash,
        status: 1,
        defaultPage: 'home',
        defaultSort: 'distance',
        defaultCampus: 'distance',
      };
      this.memUsers.push(user);
      await statsRepository.recordNewUserRegistration();
      this.clearVerifyFailures(email);
      return {
        id: user.id,
        email: user.email,
        defaultPage: 'home',
        defaultSort: 'distance',
        defaultCampus: 'distance',
      };
    }

    const profile = await database.withTransaction<UserSessionProfile>(async (conn) => {
      const [existUsers] = await conn.query<RowDataPacket[]>(
        'SELECT id FROM users WHERE email = ? LIMIT 1 FOR UPDATE',
        [email]
      );
      if (existUsers.length > 0) {
        throw new AppHttpError(409, '该邮箱已注册，请直接登录');
      }

      await this.verifyAndConsumeDbCode(conn, email, 'register', code);

      const [insUser] = await conn.query<ResultSetHeader>(
        "INSERT INTO users (email, password_hash, status, default_page, default_sort, default_campus) VALUES (?, ?, 1, 'home', 'distance', 'distance')",
        [email, passwordHash]
      );
      await statsRepository.recordNewUserRegistration(conn);

      return {
        id: Number(insUser.insertId),
        email,
        defaultPage: 'home',
        defaultSort: 'distance',
        defaultCampus: 'distance',
      };
    });

    this.clearVerifyFailures(email);
    this.cacheUserProfile(profile);
    return profile;
  }

  async resetPasswordWithVerificationCode(
    email: string,
    code: string,
    newPasswordHash: string
  ): Promise<UserSessionProfile> {
    this.checkVerifyFailureGuard(email);

    if (!database.getPool()) {
      const user = this.memUsers.find((u) => u.email === email && u.status === 1);
      if (!user) {
        throw new AppHttpError(404, '该邮箱尚未注册账号');
      }
      this.verifyAndConsumeMemCode(email, 'reset', code);
      user.passwordHash = newPasswordHash;
      this.clearVerifyFailures(email);
      return {
        id: user.id,
        email: user.email,
        defaultPage: user.defaultPage,
        defaultSort: user.defaultSort,
        defaultCampus: user.defaultCampus,
      };
    }

    const profile = await database.withTransaction<UserSessionProfile>(async (conn) => {
      const [userRows] = await conn.query<RowDataPacket[]>(
        'SELECT id, email, default_page, default_sort, default_campus FROM users WHERE email = ? AND status = 1 LIMIT 1 FOR UPDATE',
        [email]
      );
      if (userRows.length === 0) {
        throw new AppHttpError(404, '该邮箱尚未注册账号');
      }

      await this.verifyAndConsumeDbCode(conn, email, 'reset', code);

      const userId = Number(userRows[0].id);
      await conn.query('UPDATE users SET password_hash = ? WHERE id = ?', [
        newPasswordHash,
        userId,
      ]);

      return rowToUserProfile(userRows[0]);
    });

    this.clearVerifyFailures(email);
    this.cacheUserProfile(profile);
    return profile;
  }
}

export const authRepository = new AuthRepository();
