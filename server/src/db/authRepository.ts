import crypto from 'crypto';
import { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { config } from '../config';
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

export interface UserRecord {
  id: number;
  email: string;
  passwordHash: string;
  status: number;
}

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
  // 验证码连续输错防爆破计数器（按邮箱统计，10 分钟窗口）
  private verifyFailMap = new Map<string, { count: number; windowStart: number }>();

  // 本地无 MySQL 开发环境下的内存降级存储
  private memUsers: UserRecord[] = [];
  private memCodes: MemoryCodeEntry[] = [];
  private memPins = new Map<number, string[]>();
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
      'SELECT id, email, password_hash, status FROM users WHERE email = ? LIMIT 1',
      [email]
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: Number(r.id),
      email: String(r.email),
      passwordHash: String(r.password_hash),
      status: Number(r.status),
    };
  }

  async findUserById(userId: number): Promise<UserRecord | null> {
    const pool = pileRepository.getPool();
    if (!pool) {
      return this.memUsers.find((u) => u.id === userId && u.status === 1) || null;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id, email, password_hash, status FROM users WHERE id = ? AND status = 1 LIMIT 1',
      [userId]
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: Number(r.id),
      email: String(r.email),
      passwordHash: String(r.password_hash),
      status: Number(r.status),
    };
  }

  /**
   * 四级发送频率限制校验并落库新验证码（若后续 SMTP 发送失败可调用 deleteVerificationCode 回滚）
   */
  async checkRateLimitAndCreateCode(email: string, ip: string, code: string): Promise<number> {
    const rl = config.auth.rateLimit;
    const existingUser = await this.findUserByEmail(email);
    if (existingUser) {
      throw new AppHttpError(409, '该邮箱已注册，请直接登录');
    }

    const pool = pileRepository.getPool();
    if (!pool) {
      const now = Date.now();
      const latestForEmail = [...this.memCodes]
        .reverse()
        .find((c) => c.email === email);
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

    // 1. 单邮箱 60 秒冷却校验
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

    // 2. 单邮箱 24 小时上限校验
    const [emailDayRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt
       FROM email_verification_codes
       WHERE email = ? AND created_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)`,
      [email]
    );
    if (Number(emailDayRows[0]?.cnt ?? 0) >= rl.maxPerEmailPerDay) {
      throw new AppHttpError(429, '该邮箱 24 小时内发送次数已达上限，请明日再试');
    }

    // 3. 单 IP 1 小时上限校验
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

    // 4. 全局 1 小时熔断保护（防止分布式盗刷发信额度）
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

  /**
   * 调整置顶上下顺序：在同一校区内与相邻的置顶充电桩交换位置，保证每次点击上下移动在当前校区立即可见。
   */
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
}

export const authRepository = new AuthRepository();
