import crypto from 'crypto';
import { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { config } from '../config';
import { CampusCode } from '../types';
import { pileRepository } from './pileRepository';

export class AppHttpError extends Error {
  readonly statusCode: number;
  readonly extra?: Record<string, unknown>;

  constructor(statusCode: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.statusCode = statusCode;
    this.extra = extra;
  }
}

export type StartPageMode = 'home' | 'map';

export interface UserRecord {
  id: number;
  email: string;
  passwordHash: string;
  status: number;
  defaultPage: StartPageMode;
}

export interface CampusSearchHistory {
  nh: string[];
  wc: string[];
}

export type UsageActionType =
  | 'expand'
  | 'inspect_port'
  | 'search_hit'
  | 'refresh_focus'
  | 'map_group';

const ACTION_WEIGHTS: Record<UsageActionType, number> = {
  expand: 3.0,
  refresh_focus: 2.0,
  inspect_port: 1.5,
  map_group: 1.5,
  search_hit: 1.0,
};

// 14 天指数半衰期常数：ln(2) / (14 * 86400) ≈ 5.73038e-7 s^-1
const HALF_LIFE_LAMBDA = Math.LN2 / (14 * 86400);
const MAX_HISTORY_PER_CAMPUS = 5;

interface MemoryCodeEntry {
  id: number;
  email: string;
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

class AuthRepository {
  private verifyFailMap = new Map<string, { count: number; windowStart: number }>();

  // 本地无 MySQL 开发环境降级内存态
  private memUsers: UserRecord[] = [];
  private memCodes: MemoryCodeEntry[] = [];
  private memPins = new Map<number, string[]>();
  private memSearchHistory = new Map<number, CampusSearchHistory>();
  private memPileStats = new Map<number, Map<string, { score: number; lastTs: number }>>();
  private memNextId = 1;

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
    const pool = pileRepository.getPool();
    if (!pool) {
      return this.memUsers.find((u) => u.email === email) || null;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id, email, password_hash, status, default_page FROM users WHERE email = ? LIMIT 1',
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
    };
  }

  async findUserById(userId: number): Promise<UserRecord | null> {
    const pool = pileRepository.getPool();
    if (!pool) {
      return this.memUsers.find((u) => u.id === userId && u.status === 1) || null;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id, email, password_hash, status, default_page FROM users WHERE id = ? AND status = 1 LIMIT 1',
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
    };
  }

  async updateUserDefaultPage(userId: number, defaultPage: StartPageMode): Promise<StartPageMode> {
    const clean: StartPageMode = defaultPage === 'map' ? 'map' : 'home';
    const pool = pileRepository.getPool();
    if (!pool) {
      const found = this.memUsers.find((u) => u.id === userId);
      if (found) found.defaultPage = clean;
      return clean;
    }
    await pool.query('UPDATE users SET default_page = ? WHERE id = ?', [clean, userId]);
    return clean;
  }

  async updateUserPassword(userId: number, newPasswordHash: string): Promise<void> {
    const pool = pileRepository.getPool();
    if (!pool) {
      const found = this.memUsers.find((u) => u.id === userId);
      if (found) found.passwordHash = newPasswordHash;
      return;
    }
    await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [newPasswordHash, userId]);
  }

  async checkRateLimitAndCreateCode(
    email: string,
    ip: string,
    code: string,
    purpose: 'register' | 'reset' = 'register'
  ): Promise<number> {
    const rl = config.auth.rateLimit;
    const existingUser = await this.findUserByEmail(email);
    if (purpose === 'register' && existingUser) {
      throw new AppHttpError(409, '该邮箱已注册，请直接登录');
    }
    if (purpose === 'reset' && (!existingUser || existingUser.status !== 1)) {
      throw new AppHttpError(404, '该邮箱尚未注册账号');
    }

    const pool = pileRepository.getPool();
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
        throw new AppHttpError(429, '该邮箱 24 小时内发送次数已达上限，请明日再试');
      }
      const ipHourCount = this.memCodes.filter(
        (c) => c.ip === ip && now - c.createdAt < 3600 * 1000
      ).length;
      if (ipHourCount >= rl.maxPerIpPerHour) {
        throw new AppHttpError(429, '当前网络请求过于频繁，请稍后再试');
      }

      const id = this.memNextId++;
      this.memCodes.push({
        id,
        email,
        code,
        ip,
        createdAt: now,
        expiresAt: now + rl.codeExpireMinutes * 60 * 1000,
        usedAt: null,
      });
      this.clearVerifyFailures(email);
      return id;
    }

    const [lastRows] = await pool.query<RowDataPacket[]>(
      `SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) AS elapsed_sec
       FROM email_verification_codes
       WHERE email = ?
       ORDER BY id DESC
       LIMIT 1`,
      [email]
    );
    if (lastRows.length > 0) {
      const elapsedSec = Math.max(0, Number(lastRows[0].elapsed_sec ?? 0));
      if (elapsedSec < rl.cooldownSeconds) {
        const waitSec = rl.cooldownSeconds - elapsedSec;
        throw new AppHttpError(429, `发送过于频繁，请在 ${waitSec} 秒后重试`, {
          cooldownSeconds: waitSec,
        });
      }
    }

    const [emailDayRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt
       FROM email_verification_codes
       WHERE email = ? AND created_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)`,
      [email]
    );
    if (Number(emailDayRows[0]?.cnt ?? 0) >= rl.maxPerEmailPerDay) {
      throw new AppHttpError(429, '该邮箱 24 小时内发送次数已达上限，请明日再试');
    }

    if (ip) {
      const [ipHourRows] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt
         FROM email_verification_codes
         WHERE ip_address = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
        [ip]
      );
      if (Number(ipHourRows[0]?.cnt ?? 0) >= rl.maxPerIpPerHour) {
        throw new AppHttpError(429, '当前网络请求过于频繁，请稍后再试');
      }
    }

    const [globalRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt
       FROM email_verification_codes
       WHERE created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)`
    );
    if (Number(globalRows[0]?.cnt ?? 0) >= rl.maxGlobalPerHour) {
      throw new AppHttpError(429, '邮件验证码服务繁忙，请稍后再试');
    }

    const [ins] = await pool.query<ResultSetHeader>(
      `INSERT INTO email_verification_codes (email, code, ip_address, expires_at)
       VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))`,
      [email, code, ip || null, rl.codeExpireMinutes]
    );

    this.clearVerifyFailures(email);
    return Number(ins.insertId);
  }

  async deleteVerificationCode(codeId: number): Promise<void> {
    const pool = pileRepository.getPool();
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
  ): Promise<{ id: number; email: string }> {
    this.checkVerifyFailureGuard(email);

    const pool = pileRepository.getPool();
    if (!pool) {
      if (this.memUsers.some((u) => u.email === email)) {
        throw new AppHttpError(409, '该邮箱已注册，请直接登录');
      }
      const latest = [...this.memCodes]
        .reverse()
        .find((c) => c.email === email && c.usedAt === null);
      if (!latest || Date.now() > latest.expiresAt || !safeEqualText(latest.code, code)) {
        this.recordVerifyFailure(email);
        throw new AppHttpError(400, '验证码无效或已过期');
      }
      this.memCodes.forEach((c) => {
        if (c.email === email && c.usedAt === null) {
          c.usedAt = Date.now();
        }
      });
      const user: UserRecord = {
        id: this.memNextId++,
        email,
        passwordHash,
        status: 1,
        defaultPage: 'home',
      };
      this.memUsers.push(user);
      this.clearVerifyFailures(email);
      return { id: user.id, email: user.email };
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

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
         WHERE email = ? AND used_at IS NULL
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
        'UPDATE email_verification_codes SET used_at = NOW() WHERE email = ? AND used_at IS NULL',
        [email]
      );

      const [insUser] = await conn.query<ResultSetHeader>(
        'INSERT INTO users (email, password_hash, status) VALUES (?, ?, 1)',
        [email, passwordHash]
      );

      await conn.commit();
      this.clearVerifyFailures(email);
      return { id: Number(insUser.insertId), email };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async resetPasswordWithVerificationCode(
    email: string,
    code: string,
    newPasswordHash: string
  ): Promise<{ id: number; email: string; defaultPage: StartPageMode }> {
    this.checkVerifyFailureGuard(email);

    const pool = pileRepository.getPool();
    if (!pool) {
      const user = this.memUsers.find((u) => u.email === email && u.status === 1);
      if (!user) {
        throw new AppHttpError(404, '该邮箱尚未注册账号');
      }
      const latest = [...this.memCodes]
        .reverse()
        .find((c) => c.email === email && c.usedAt === null);
      if (!latest || Date.now() > latest.expiresAt || !safeEqualText(latest.code, code)) {
        this.recordVerifyFailure(email);
        throw new AppHttpError(400, '验证码错误或已过期');
      }
      this.memCodes.forEach((c) => {
        if (c.email === email && c.usedAt === null) c.usedAt = Date.now();
      });
      user.passwordHash = newPasswordHash;
      this.clearVerifyFailures(email);
      return { id: user.id, email: user.email, defaultPage: user.defaultPage };
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      const [userRows] = await conn.query<RowDataPacket[]>(
        'SELECT id, email, default_page FROM users WHERE email = ? AND status = 1 LIMIT 1 FOR UPDATE',
        [email]
      );
      if (userRows.length === 0) {
        throw new AppHttpError(404, '该邮箱尚未注册账号');
      }

      const [codeRows] = await conn.query<RowDataPacket[]>(
        `SELECT id, code, (expires_at > NOW()) AS is_valid
         FROM email_verification_codes
         WHERE email = ? AND used_at IS NULL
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
        'UPDATE email_verification_codes SET used_at = NOW() WHERE email = ? AND used_at IS NULL',
        [email]
      );

      const userId = Number(userRows[0].id);
      await conn.query('UPDATE users SET password_hash = ? WHERE id = ?', [
        newPasswordHash,
        userId,
      ]);

      await conn.commit();
      this.clearVerifyFailures(email);
      return {
        id: userId,
        email: String(userRows[0].email),
        defaultPage: userRows[0].default_page === 'map' ? 'map' : 'home',
      };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async listPinnedSuids(userId: number): Promise<string[]> {
    const pool = pileRepository.getPool();
    if (!pool) {
      return (this.memPins.get(userId) || []).slice();
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT pile_suid
       FROM user_pinned_piles
       WHERE user_id = ?
       ORDER BY pin_order ASC, id ASC`,
      [userId]
    );
    return rows.map((r) => String(r.pile_suid)).filter((s) => pileRepository.isValidSuid(s));
  }

  async pinPile(userId: number, suid: string): Promise<string[]> {
    if (!pileRepository.isValidSuid(suid)) {
      throw new AppHttpError(400, '无效的充电桩编号');
    }

    const pool = pileRepository.getPool();
    if (!pool) {
      const list = (this.memPins.get(userId) || []).slice();
      if (!list.includes(suid)) {
        list.push(suid);
        this.memPins.set(userId, list);
      }
      return list;
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT pile_suid FROM user_pinned_piles WHERE user_id = ? ORDER BY pin_order ASC, id ASC FOR UPDATE`,
        [userId]
      );
      const current = rows.map((r) => String(r.pile_suid));
      if (!current.includes(suid)) {
        await conn.query(
          'INSERT INTO user_pinned_piles (user_id, pile_suid, pin_order) VALUES (?, ?, ?)',
          [userId, suid, current.length]
        );
        current.push(suid);
      }
      await conn.commit();
      return current.filter((s) => pileRepository.isValidSuid(s));
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async unpinPile(userId: number, suid: string): Promise<string[]> {
    const pool = pileRepository.getPool();
    if (!pool) {
      const list = (this.memPins.get(userId) || []).filter((s) => s !== suid);
      this.memPins.set(userId, list);
      return list;
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query(
        'DELETE FROM user_pinned_piles WHERE user_id = ? AND pile_suid = ?',
        [userId, suid]
      );
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT id, pile_suid FROM user_pinned_piles WHERE user_id = ? ORDER BY pin_order ASC, id ASC FOR UPDATE`,
        [userId]
      );
      for (let i = 0; i < rows.length; i++) {
        await conn.query('UPDATE user_pinned_piles SET pin_order = ? WHERE id = ?', [
          i,
          Number(rows[i].id),
        ]);
      }
      await conn.commit();
      return rows.map((r) => String(r.pile_suid)).filter((s) => pileRepository.isValidSuid(s));
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async movePinnedPile(
    userId: number,
    suid: string,
    direction: 'up' | 'down'
  ): Promise<string[]> {
    const targetCampus = pileRepository.getCampusBySuid(suid);
    if (!targetCampus) {
      throw new AppHttpError(400, '无效的充电桩编号');
    }

    const swapInSameCampus = (list: string[]): string[] => {
      const next = list.slice();
      const sameCampusIndices: number[] = [];
      next.forEach((itemSuid, index) => {
        if (pileRepository.getCampusBySuid(itemSuid) === targetCampus) {
          sameCampusIndices.push(index);
        }
      });

      const posInCampus = sameCampusIndices.findIndex((idx) => next[idx] === suid);
      if (posInCampus === -1) return next;

      const swapPos = direction === 'up' ? posInCampus - 1 : posInCampus + 1;
      if (swapPos < 0 || swapPos >= sameCampusIndices.length) {
        return next;
      }

      const idxA = sameCampusIndices[posInCampus];
      const idxB = sameCampusIndices[swapPos];
      const tmp = next[idxA];
      next[idxA] = next[idxB];
      next[idxB] = tmp;
      return next;
    };

    const pool = pileRepository.getPool();
    if (!pool) {
      const updated = swapInSameCampus(this.memPins.get(userId) || []);
      this.memPins.set(userId, updated);
      return updated;
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT pile_suid FROM user_pinned_piles WHERE user_id = ? ORDER BY pin_order ASC, id ASC FOR UPDATE`,
        [userId]
      );
      const current = rows
        .map((r) => String(r.pile_suid))
        .filter((s) => pileRepository.isValidSuid(s));

      const updated = swapInSameCampus(current);
      for (let i = 0; i < updated.length; i++) {
        await conn.query(
          'UPDATE user_pinned_piles SET pin_order = ? WHERE user_id = ? AND pile_suid = ?',
          [i, userId, updated[i]]
        );
      }

      await conn.commit();
      return updated;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  /**
   * 获取双校区（南湖/文昌）各最多 5 条搜索记录
   */
  async getSearchHistory(userId: number): Promise<CampusSearchHistory> {
    const pool = pileRepository.getPool();
    if (!pool) {
      const cur = this.memSearchHistory.get(userId);
      return {
        nh: cur ? cur.nh.slice(0, MAX_HISTORY_PER_CAMPUS) : [],
        wc: cur ? cur.wc.slice(0, MAX_HISTORY_PER_CAMPUS) : [],
      };
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campus_code, keyword
       FROM user_search_history
       WHERE user_id = ?
       ORDER BY updated_at DESC, id DESC`,
      [userId]
    );

    const nh: string[] = [];
    const wc: string[] = [];
    for (const r of rows) {
      const code = String(r.campus_code) as CampusCode;
      const kw = String(r.keyword);
      if (code === 'nh' && nh.length < MAX_HISTORY_PER_CAMPUS) nh.push(kw);
      else if (code === 'wc' && wc.length < MAX_HISTORY_PER_CAMPUS) wc.push(kw);
    }
    return { nh, wc };
  }

  async addSearchHistory(
    userId: number,
    campus: CampusCode,
    rawKeyword: string
  ): Promise<CampusSearchHistory> {
    const keyword = rawKeyword.trim().slice(0, 32);
    if (!keyword) {
      return this.getSearchHistory(userId);
    }

    const pool = pileRepository.getPool();
    if (!pool) {
      const cur = this.memSearchHistory.get(userId) || { nh: [], wc: [] };
      const list = cur[campus].filter(
        (k) => k !== keyword && !keyword.startsWith(k)
      );
      list.unshift(keyword);
      cur[campus] = list.slice(0, MAX_HISTORY_PER_CAMPUS);
      this.memSearchHistory.set(userId, cur);
      return { nh: cur.nh.slice(), wc: cur.wc.slice() };
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      // 若几秒内刚保存了当前词的前缀（连续输入渐进词），自动合并替换为完整词
      await conn.query(
        `DELETE FROM user_search_history
         WHERE user_id = ? AND campus_code = ? AND updated_at > DATE_SUB(NOW(), INTERVAL 12 SECOND)
           AND ? LIKE CONCAT(keyword, '%') AND keyword <> ?`,
        [userId, campus, keyword, keyword]
      );

      await conn.query(
        `INSERT INTO user_search_history (user_id, campus_code, keyword, updated_at)
         VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE updated_at = NOW()`,
        [userId, campus, keyword]
      );

      // 保持单校区最多 5 条记录
      const [keepRows] = await conn.query<RowDataPacket[]>(
        `SELECT id FROM user_search_history
         WHERE user_id = ? AND campus_code = ?
         ORDER BY updated_at DESC, id DESC
         LIMIT ?`,
        [userId, campus, MAX_HISTORY_PER_CAMPUS]
      );
      const keepIds = keepRows.map((r) => Number(r.id));
      if (keepIds.length > 0) {
        await conn.query(
          `DELETE FROM user_search_history
           WHERE user_id = ? AND campus_code = ? AND id NOT IN (?)`,
          [userId, campus, keepIds]
        );
      }

      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    return this.getSearchHistory(userId);
  }

  async removeSearchHistoryItem(
    userId: number,
    campus: CampusCode,
    keyword: string
  ): Promise<CampusSearchHistory> {
    const clean = keyword.trim();
    const pool = pileRepository.getPool();
    if (!pool) {
      const cur = this.memSearchHistory.get(userId) || { nh: [], wc: [] };
      cur[campus] = cur[campus].filter((k) => k !== clean);
      this.memSearchHistory.set(userId, cur);
      return { nh: cur.nh.slice(), wc: cur.wc.slice() };
    }

    await pool.query(
      'DELETE FROM user_search_history WHERE user_id = ? AND campus_code = ? AND keyword = ?',
      [userId, campus, clean]
    );
    return this.getSearchHistory(userId);
  }

  /**
   * 获取用户所有曾交互充电桩的实时时间衰减频率分值（Frecency Score）
   */
  async getFrequencyScores(userId: number): Promise<Record<string, number>> {
    const pool = pileRepository.getPool();
    if (!pool) {
      const map = this.memPileStats.get(userId);
      if (!map) return {};
      const now = Date.now();
      const out: Record<string, number> = {};
      for (const [suid, entry] of map.entries()) {
        const dtSec = Math.max(0, (now - entry.lastTs) / 1000);
        const decayed = entry.score * Math.exp(-HALF_LIFE_LAMBDA * dtSec);
        if (decayed >= 0.01) {
          out[suid] = Math.round(decayed * 10000) / 10000;
        }
      }
      return out;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT pile_suid,
              (decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW())))) AS effective_score
       FROM user_pile_stats
       WHERE user_id = ?`,
      [HALF_LIFE_LAMBDA, userId]
    );

    const out: Record<string, number> = {};
    for (const r of rows) {
      const suid = String(r.pile_suid);
      const val = Number(r.effective_score ?? 0);
      if (pileRepository.isValidSuid(suid) && Number.isFinite(val) && val >= 0.01) {
        out[suid] = Math.round(val * 10000) / 10000;
      }
    }
    return out;
  }

  /**
   * 记录用户主动查询充电桩行为（按动作意图权重累加 14 天指数时间衰减分值）
   */
  async recordPileUsage(
    userId: number,
    suids: string[],
    action: UsageActionType
  ): Promise<Record<string, number>> {
    const weight = ACTION_WEIGHTS[action] ?? 1.0;
    const validSuids = Array.from(
      new Set(suids.map((s) => s.trim()).filter((s) => pileRepository.isValidSuid(s)))
    ).slice(0, 14);

    if (validSuids.length === 0) {
      return this.getFrequencyScores(userId);
    }

    const pool = pileRepository.getPool();
    if (!pool) {
      const now = Date.now();
      let map = this.memPileStats.get(userId);
      if (!map) {
        map = new Map();
        this.memPileStats.set(userId, map);
      }
      for (const suid of validSuids) {
        const prev = map.get(suid);
        if (!prev) {
          map.set(suid, { score: weight, lastTs: now });
        } else {
          const dtSec = Math.max(0, (now - prev.lastTs) / 1000);
          const nextScore = prev.score * Math.exp(-HALF_LIFE_LAMBDA * dtSec) + weight;
          map.set(suid, { score: nextScore, lastTs: now });
        }
      }
      return this.getFrequencyScores(userId);
    }

    for (const suid of validSuids) {
      await pool.query(
        `INSERT INTO user_pile_stats (user_id, pile_suid, hit_count, decay_score, last_interacted_at)
         VALUES (?, ?, 1, ?, NOW())
         ON DUPLICATE KEY UPDATE
           decay_score = decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW()))) + VALUES(decay_score),
           hit_count = hit_count + 1,
           last_interacted_at = NOW()`,
        [userId, suid, weight, HALF_LIFE_LAMBDA]
      );
    }

    return this.getFrequencyScores(userId);
  }

  /**
   * 仅清空双校区搜索历史记录
   */
  async clearSearchHistoryOnly(userId: number): Promise<void> {
    const pool = pileRepository.getPool();
    if (!pool) {
      this.memSearchHistory.delete(userId);
      return;
    }
    await pool.query('DELETE FROM user_search_history WHERE user_id = ?', [userId]);
  }

  /**
   * 仅清空查询频率统计记录
   */
  async clearFrequencyStatsOnly(userId: number): Promise<void> {
    const pool = pileRepository.getPool();
    if (!pool) {
      this.memPileStats.delete(userId);
      return;
    }
    await pool.query('DELETE FROM user_pile_stats WHERE user_id = ?', [userId]);
  }

  /**
   * 清空账号全部历史数据（搜索记录 + 查询频率统计）
   */
  async clearUserHistory(userId: number): Promise<void> {
    const pool = pileRepository.getPool();
    if (!pool) {
      this.memSearchHistory.delete(userId);
      this.memPileStats.delete(userId);
      return;
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query('DELETE FROM user_search_history WHERE user_id = ?', [userId]);
      await conn.query('DELETE FROM user_pile_stats WHERE user_id = ?', [userId]);
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }
}

export const authRepository = new AuthRepository();
