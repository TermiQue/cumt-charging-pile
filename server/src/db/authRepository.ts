import crypto from 'crypto';
import { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { config } from '../config';
import { database } from './database';
import { AppHttpError } from './errors';
import { statsRepository } from './statsRepository';

export type StartPageMode = 'home' | 'map';
export type SortModePreference = 'distance' | 'alphabetical' | 'frequency';
export type CampusPreference = 'distance' | 'nh' | 'wc';
export type CodePurpose = 'register' | 'reset';

export interface UserSessionProfile {
  id: number;
  email: string;
  defaultPage: StartPageMode;
  defaultSort: SortModePreference;
  defaultCampus: CampusPreference;
}

export interface UserRecord extends UserSessionProfile {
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

function safeEqualText(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeSortPreference(raw: unknown): SortModePreference {
  return raw === 'alphabetical' || raw === 'frequency' ? raw : 'distance';
}

function normalizeCampusPreference(raw: unknown): CampusPreference {
  return raw === 'nh' || raw === 'wc' ? raw : 'distance';
}

/**
 * 账号身份与邮箱验证码仓储（高内聚：仅负责账号鉴权、密码、起始页偏好与验证码生命周期）
 */
class AuthRepository {
  private verifyFailMap = new Map<string, { count: number; windowStart: number }>();
  private sessionCache = new Map<
    number,
    { expiresAt: number; profile: UserSessionProfile }
  >();

  // 本地无 MySQL 环境内存降级态
  private memUsers: UserRecord[] = [];
  private memCodes: MemoryCodeEntry[] = [];
  private memNextId = 1;

  invalidateUserSessionCache(userId: number): void {
    this.sessionCache.delete(userId);
  }

  private cacheUserProfile(profile: UserSessionProfile): void {
    if (this.sessionCache.size > 2000) {
      const now = Date.now();
      for (const [k, v] of this.sessionCache.entries()) {
        if (v.expiresAt <= now) this.sessionCache.delete(k);
      }
    }
    this.sessionCache.set(profile.id, {
      expiresAt: Date.now() + config.auth.userSessionCacheMs,
      profile,
    });
  }

  private checkVerifyFailureGuard(email: string): void {
    const entry = this.verifyFailMap.get(email);
    if (!entry) return;
    const windowMs = config.auth.rateLimit.codeExpireMinutes * 60 * 1000;
    if (Date.now() - entry.windowStart > windowMs) {
      this.verifyFailMap.delete(email);
      return;
    }
    if (entry.count >= config.auth.rateLimit.maxVerifyFailuresPerWindow) {
      throw new AppHttpError(429, '验证码错误次数过多，请重新获取验证码');
    }
  }

  private recordVerifyFailure(email: string): void {
    const now = Date.now();
    const windowMs = config.auth.rateLimit.codeExpireMinutes * 60 * 1000;
    const entry = this.verifyFailMap.get(email);
    if (!entry || now - entry.windowStart > windowMs) {
      this.verifyFailMap.set(email, { count: 1, windowStart: now });
    } else {
      entry.count += 1;
    }
  }

  private clearVerifyFailures(email: string): void {
    this.verifyFailMap.delete(email);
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
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: Number(r.id),
      email: String(r.email),
      passwordHash: String(r.password_hash),
      status: Number(r.status),
      defaultPage: r.default_page === 'map' ? 'map' : 'home',
      defaultSort: normalizeSortPreference(r.default_sort),
      defaultCampus: normalizeCampusPreference(r.default_campus),
    };
  }

  /**
   * 轻量会话鉴权查询（带 15s 内存缓冲且不加载 password_hash，大幅降低多用户并发鉴权 DB 压力）
   */
  async findActiveSessionUser(userId: number): Promise<UserSessionProfile | null> {
    const cached = this.sessionCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.profile;
    }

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
    const r = rows[0];
    const profile: UserSessionProfile = {
      id: Number(r.id),
      email: String(r.email),
      defaultPage: r.default_page === 'map' ? 'map' : 'home',
      defaultSort: normalizeSortPreference(r.default_sort),
      defaultCampus: normalizeCampusPreference(r.default_campus),
    };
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
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: Number(r.id),
      email: String(r.email),
      passwordHash: String(r.password_hash),
      status: Number(r.status),
      defaultPage: r.default_page === 'map' ? 'map' : 'home',
      defaultSort: normalizeSortPreference(r.default_sort),
      defaultCampus: normalizeCampusPreference(r.default_campus),
    };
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

  async updateUserPreferences(
    userId: number,
    patch: {
      defaultPage?: StartPageMode;
      defaultSort?: SortModePreference;
      defaultCampus?: CampusPreference;
    }
  ): Promise<{
    defaultPage: StartPageMode;
    defaultSort: SortModePreference;
    defaultCampus: CampusPreference;
  }> {
    const sets: string[] = [];
    const params: Array<string | number> = [];

    const nextPage: StartPageMode | undefined =
      patch.defaultPage === 'home' || patch.defaultPage === 'map'
        ? patch.defaultPage
        : undefined;
    const nextSort: SortModePreference | undefined =
      patch.defaultSort === 'distance' ||
      patch.defaultSort === 'alphabetical' ||
      patch.defaultSort === 'frequency'
        ? patch.defaultSort
        : undefined;
    const nextCampus: CampusPreference | undefined =
      patch.defaultCampus === 'distance' ||
      patch.defaultCampus === 'nh' ||
      patch.defaultCampus === 'wc'
        ? patch.defaultCampus
        : undefined;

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
      const latestForEmail = [...this.memCodes].reverse().find((c) => c.email === email);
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
      const globalHourCount = this.memCodes.filter(
        (c) => now - c.createdAt < 3600 * 1000
      ).length;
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

    const [recentRows] = await pool.query<RowDataPacket[]>(
      `SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) AS elapsed_sec
       FROM email_verification_codes
       WHERE email = ?
       ORDER BY id DESC
       LIMIT 1`,
      [email]
    );
    if (recentRows.length > 0) {
      const elapsedSec = Math.max(0, Number(recentRows[0].elapsed_sec ?? 0));
      if (elapsedSec < rl.cooldownSeconds) {
        const waitSec = rl.cooldownSeconds - elapsedSec;
        throw new AppHttpError(429, `发送过于频繁，请在 ${waitSec} 秒后重试`, {
          cooldownSeconds: waitSec,
        });
      }
    }

    // 并行执行邮箱日限额、IP 小时限额与全局小时限额三次覆盖索引计数
    const [emailDayRes, ipHourRes, globalHourRes] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt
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

    if (Number(emailDayRes[0][0]?.cnt ?? 0) >= rl.maxPerEmailPerDay) {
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
      const latest = [...this.memCodes]
        .reverse()
        .find((c) => c.email === email && c.purpose === 'register' && c.usedAt === null);
      if (!latest || Date.now() > latest.expiresAt || !safeEqualText(latest.code, code)) {
        this.recordVerifyFailure(email);
        throw new AppHttpError(400, '验证码无效或已过期');
      }
      this.memCodes.forEach((c) => {
        if (c.email === email && c.purpose === 'register' && c.usedAt === null) {
          c.usedAt = Date.now();
        }
      });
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

      const [codeRows] = await conn.query<RowDataPacket[]>(
        `SELECT id, code, (expires_at > NOW()) AS is_valid
         FROM email_verification_codes
         WHERE email = ? AND purpose = 'register' AND used_at IS NULL
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`,
        [email]
      );

      if (codeRows.length === 0) {
        this.recordVerifyFailure(email);
        throw new AppHttpError(400, '请先获取邮箱验证码');
      }

      const latest = codeRows[0];
      if (!Number(latest.is_valid) || !safeEqualText(String(latest.code), code)) {
        this.recordVerifyFailure(email);
        throw new AppHttpError(400, '验证码错误或已过期');
      }

      await conn.query(
        "UPDATE email_verification_codes SET used_at = NOW() WHERE email = ? AND purpose = 'register' AND used_at IS NULL",
        [email]
      );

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
      const latest = [...this.memCodes]
        .reverse()
        .find((c) => c.email === email && c.purpose === 'reset' && c.usedAt === null);
      if (!latest || Date.now() > latest.expiresAt || !safeEqualText(latest.code, code)) {
        this.recordVerifyFailure(email);
        throw new AppHttpError(400, '验证码错误或已过期');
      }
      this.memCodes.forEach((c) => {
        if (c.email === email && c.purpose === 'reset' && c.usedAt === null) {
          c.usedAt = Date.now();
        }
      });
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

      const [codeRows] = await conn.query<RowDataPacket[]>(
        `SELECT id, code, (expires_at > NOW()) AS is_valid
         FROM email_verification_codes
         WHERE email = ? AND purpose = 'reset' AND used_at IS NULL
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`,
        [email]
      );

      if (codeRows.length === 0) {
        this.recordVerifyFailure(email);
        throw new AppHttpError(400, '请先获取邮箱验证码');
      }

      const latest = codeRows[0];
      if (!Number(latest.is_valid) || !safeEqualText(String(latest.code), code)) {
        this.recordVerifyFailure(email);
        throw new AppHttpError(400, '验证码错误或已过期');
      }

      await conn.query(
        "UPDATE email_verification_codes SET used_at = NOW() WHERE email = ? AND purpose = 'reset' AND used_at IS NULL",
        [email]
      );

      const userId = Number(userRows[0].id);
      await conn.query('UPDATE users SET password_hash = ? WHERE id = ?', [
        newPasswordHash,
        userId,
      ]);

      return {
        id: userId,
        email: String(userRows[0].email),
        defaultPage: userRows[0].default_page === 'map' ? 'map' : 'home',
        defaultSort: normalizeSortPreference(userRows[0].default_sort),
        defaultCampus: normalizeCampusPreference(userRows[0].default_campus),
      };
    });

    this.clearVerifyFailures(email);
    this.cacheUserProfile(profile);
    return profile;
  }
}

export const authRepository = new AuthRepository();
