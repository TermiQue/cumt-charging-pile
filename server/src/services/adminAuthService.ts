import crypto from 'crypto';
import fs from 'fs';
import { NextFunction, Request, Response } from 'express';
import { config, resolveSecretsFilePath } from '../config';
import { AppHttpError } from '../db/errors';
import { createLogger } from '../logger';
import { hashPassword, verifyPassword } from './authToken';

const log = createLogger('AdminAuth');

interface StoredAdminSecrets {
  username: string;
  passwordHash: string;
  jwtSecret: string;
  tokenVersion: number;
  updatedAt: string;
}

export interface AdminTokenPayload {
  role: 'admin';
  username: string;
  ver: number;
  iat: number;
  exp: number;
}

export interface AdminAuthenticatedRequest extends Request {
  adminUser?: {
    username: string;
    updatedAt: string;
  };
}

function b64urlEncode(buf: Buffer): string {
  return buf.toString('base64url');
}

function b64urlDecode(str: string): Buffer {
  return Buffer.from(str, 'base64url');
}

function timingSafeEqualString(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB) && a.length === b.length;
}

class AdminAuthService {
  private cachedState: StoredAdminSecrets | null = null;
  private lastMtimeMs = -1;

  private loadOrSyncState(): StoredAdminSecrets | null {
    const filePath = resolveSecretsFilePath();
    try {
      if (!fs.existsSync(filePath)) {
        return this.cachedState;
      }
      const stat = fs.statSync(filePath);
      if (this.cachedState && stat.mtimeMs === this.lastMtimeMs) {
        return this.cachedState;
      }

      const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
      const adminBlock =
        raw.admin && typeof raw.admin === 'object'
          ? (raw.admin as Record<string, unknown>)
          : null;

      if (
        !adminBlock ||
        typeof adminBlock.username !== 'string' ||
        !adminBlock.username.trim() ||
        typeof adminBlock.passwordHash !== 'string' ||
        !adminBlock.passwordHash.startsWith('scrypt$')
      ) {
        return null;
      }

      const jwtSecret =
        typeof adminBlock.jwtSecret === 'string' && adminBlock.jwtSecret.length >= 32
          ? adminBlock.jwtSecret
          : crypto
              .createHash('sha256')
              .update(`${config.auth.jwtSecret}:admin_console_v1`)
              .digest('hex');

      const state: StoredAdminSecrets = {
        username: adminBlock.username.trim(),
        passwordHash: adminBlock.passwordHash.trim(),
        jwtSecret,
        tokenVersion:
          typeof adminBlock.tokenVersion === 'number' && Number.isFinite(adminBlock.tokenVersion)
            ? Math.max(1, Math.floor(adminBlock.tokenVersion))
            : 1,
        updatedAt:
          typeof adminBlock.updatedAt === 'string' && adminBlock.updatedAt
            ? adminBlock.updatedAt
            : new Date().toISOString(),
      };

      this.cachedState = state;
      this.lastMtimeMs = stat.mtimeMs;
      return state;
    } catch (err) {
      log.error('读取管理员密钥配置失败', {
        error: err instanceof Error ? err.message : String(err),
      });
      return this.cachedState;
    }
  }

  private persistAdminBlock(nextState: StoredAdminSecrets): void {
    const filePath = resolveSecretsFilePath();
    let rootObj: Record<string, unknown> = {};
    if (fs.existsSync(filePath)) {
      try {
        rootObj = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
      } catch {
        rootObj = {};
      }
    }

    // 彻底移除旧版 statsKey，仅保留独立管理员账号哈希与会话签名密钥
    rootObj.admin = {
      username: nextState.username,
      passwordHash: nextState.passwordHash,
      jwtSecret: nextState.jwtSecret,
      tokenVersion: nextState.tokenVersion,
      updatedAt: nextState.updatedAt,
    };

    const tmpPath = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(rootObj, null, 2) + '\n', {
      encoding: 'utf-8',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, filePath);

    const stat = fs.statSync(filePath);
    this.cachedState = nextState;
    this.lastMtimeMs = stat.mtimeMs;
  }

  isConfigured(): boolean {
    return this.loadOrSyncState() !== null;
  }

  getPublicProfile(): { username: string; updatedAt: string } | null {
    const st = this.loadOrSyncState();
    if (!st) return null;
    return { username: st.username, updatedAt: st.updatedAt };
  }

  /**
   * 仅供初始化或测试注入凭据
   */
  async bootstrapCredentials(username: string, plainPassword: string): Promise<void> {
    const cleanUser = username.trim();
    const passwordHash = await hashPassword(plainPassword);
    const existing = this.loadOrSyncState();
    const nextState: StoredAdminSecrets = {
      username: cleanUser,
      passwordHash,
      jwtSecret: existing?.jwtSecret || crypto.randomBytes(32).toString('hex'),
      tokenVersion: (existing?.tokenVersion ?? 0) + 1,
      updatedAt: new Date().toISOString(),
    };
    this.persistAdminBlock(nextState);
  }

  private signToken(state: StoredAdminSecrets): { token: string; expiresAt: number } {
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + config.admin.sessionExpiresHours * 3600;
    const headerB64 = b64urlEncode(
      Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'ADMIN_JWT' }))
    );
    const payload: AdminTokenPayload = {
      role: 'admin',
      username: state.username,
      ver: state.tokenVersion,
      iat: nowSec,
      exp: expSec,
    };
    const payloadB64 = b64urlEncode(Buffer.from(JSON.stringify(payload)));
    const signingInput = `${headerB64}.${payloadB64}`;
    const sig = crypto
      .createHmac('sha256', state.jwtSecret)
      .update(signingInput)
      .digest('base64url');
    return {
      token: `${signingInput}.${sig}`,
      expiresAt: expSec * 1000,
    };
  }

  verifyToken(token: string): { username: string; updatedAt: string } | null {
    const state = this.loadOrSyncState();
    if (!state || !token) return null;

    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, sigB64] = parts;
    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = crypto
      .createHmac('sha256', state.jwtSecret)
      .update(signingInput)
      .digest();

    let actualSig: Buffer;
    try {
      actualSig = b64urlDecode(sigB64);
    } catch {
      return null;
    }

    if (
      actualSig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(actualSig, expectedSig)
    ) {
      return null;
    }

    try {
      const payload = JSON.parse(
        b64urlDecode(payloadB64).toString('utf-8')
      ) as Partial<AdminTokenPayload>;
      const nowSec = Math.floor(Date.now() / 1000);
      if (
        payload.role !== 'admin' ||
        payload.username !== state.username ||
        payload.ver !== state.tokenVersion ||
        typeof payload.exp !== 'number' ||
        payload.exp <= nowSec
      ) {
        return null;
      }
      return {
        username: state.username,
        updatedAt: state.updatedAt,
      };
    } catch {
      return null;
    }
  }

  async login(
    rawUsername: string,
    rawPassword: string
  ): Promise<{
    token: string;
    expiresAt: number;
    admin: { username: string; updatedAt: string };
  }> {
    const state = this.loadOrSyncState();
    if (!state) {
      throw new AppHttpError(503, '服务端尚未初始化管理员账号配置');
    }

    const username = rawUsername.trim();
    const userMatch = timingSafeEqualString(username, state.username);
    const pwMatch = await verifyPassword(rawPassword, state.passwordHash);

    if (!userMatch || !pwMatch) {
      log.warn('管理员登录失败：账号或密码不匹配', { attemptedUsername: username });
      throw new AppHttpError(401, '管理员账号或密码错误');
    }

    const signed = this.signToken(state);
    log.info('管理员登录成功', { username: state.username });
    return {
      ...signed,
      admin: {
        username: state.username,
        updatedAt: state.updatedAt,
      },
    };
  }

  async updateCredentials(input: {
    currentPassword: string;
    newUsername?: string;
    newPassword?: string;
  }): Promise<{
    token: string;
    expiresAt: number;
    admin: { username: string; updatedAt: string };
  }> {
    const state = this.loadOrSyncState();
    if (!state) {
      throw new AppHttpError(503, '服务端尚未初始化管理员账号配置');
    }

    const pwOk = await verifyPassword(input.currentPassword, state.passwordHash);
    if (!pwOk) {
      log.warn('管理员修改凭据失败：当前密码校验未通过', { username: state.username });
      throw new AppHttpError(400, '当前管理员密码不正确');
    }

    const nextUsername =
      typeof input.newUsername === 'string' && input.newUsername.trim()
        ? input.newUsername.trim()
        : state.username;

    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(nextUsername)) {
      throw new AppHttpError(400, '管理员账号需为 3～32 位字母、数字或 _ . -');
    }

    let nextPasswordHash = state.passwordHash;
    if (typeof input.newPassword === 'string' && input.newPassword.length > 0) {
      if (input.newPassword.length < 8 || input.newPassword.length > 72) {
        throw new AppHttpError(400, '新密码长度需在 8 到 72 位之间');
      }
      nextPasswordHash = await hashPassword(input.newPassword);
    }

    if (nextUsername === state.username && nextPasswordHash === state.passwordHash) {
      throw new AppHttpError(400, '未检测到账号或密码变更');
    }

    const nextState: StoredAdminSecrets = {
      username: nextUsername,
      passwordHash: nextPasswordHash,
      jwtSecret: state.jwtSecret,
      tokenVersion: state.tokenVersion + 1,
      updatedAt: new Date().toISOString(),
    };

    this.persistAdminBlock(nextState);
    const signed = this.signToken(nextState);
    log.info('管理员账号凭据已更新并轮换会话版本号', {
      prevUsername: state.username,
      nextUsername: nextState.username,
      tokenVersion: nextState.tokenVersion,
    });

    return {
      ...signed,
      admin: {
        username: nextState.username,
        updatedAt: nextState.updatedAt,
      },
    };
  }
}

export const adminAuthService = new AdminAuthService();

export function requireAdminAuth(
  req: AdminAuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  const admin = adminAuthService.verifyToken(token);
  if (!admin) {
    res.status(401).json({ error: '管理员会话未登录或已过期，请重新登录' });
    return;
  }

  req.adminUser = admin;
  next();
}
